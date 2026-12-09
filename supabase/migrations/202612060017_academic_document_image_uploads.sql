-- ============================================================================
-- Migration 0017: Support JPG, JPEG, and PNG alongside PDF for Persistent
--                 CA Mark Sheet & Semester Result Copy Documents (Stage 5.1D.1)
--
-- Depends on 202612060016 (does NOT modify migrations 0001-0016).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Ensure private sgi-attachments bucket permits PDF, JPEG & PNG up to 5 MB
-- ----------------------------------------------------------------------------
UPDATE storage.buckets
   SET public = FALSE,
       file_size_limit = LEAST(COALESCE(file_size_limit, 5242880), 5242880),
       allowed_mime_types = ARRAY(
         SELECT DISTINCT mime
           FROM unnest(
             COALESCE(allowed_mime_types, ARRAY[]::text[]) ||
             ARRAY['application/pdf', 'image/jpeg', 'image/png']::text[]
           ) AS mime
          ORDER BY mime
       )
 WHERE id = 'sgi-attachments';

-- ----------------------------------------------------------------------------
-- 2. Update public.student_semester_documents CHECK constraints to allow
--    application/pdf, image/jpeg (.jpg/.jpeg), and image/png (.png) while
--    enforcing strict extension-to-MIME consistency.
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_constraint record;
BEGIN
  FOR v_constraint IN
    SELECT conname
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.student_semester_documents'::regclass
       AND contype = 'c'
       AND (
         pg_catalog.pg_get_constraintdef(oid) ILIKE '%storage_path%'
         OR pg_catalog.pg_get_constraintdef(oid) ILIKE '%mime_type%'
       )
  LOOP
    EXECUTE format(
      'ALTER TABLE public.student_semester_documents DROP CONSTRAINT IF EXISTS %I',
      v_constraint.conname
    );
  END LOOP;

  ALTER TABLE public.student_semester_documents
    ADD CONSTRAINT chk_ssd_storage_path_scope
      CHECK (
        storage_path NOT LIKE '%..%'
        AND storage_path ~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/[0-9]{13}_[0-9a-f-]{12,36}\.(pdf|jpg|jpeg|png)$'
      ),
    ADD CONSTRAINT chk_ssd_mime_type_allowed
      CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png')),
    ADD CONSTRAINT chk_ssd_mime_ext_match
      CHECK (
        (
          mime_type = 'application/pdf'
          AND LOWER(storage_path) LIKE '%.pdf'
          AND LOWER(file_name) LIKE '%.pdf'
        )
        OR (
          mime_type = 'image/jpeg'
          AND (LOWER(storage_path) LIKE '%.jpg' OR LOWER(storage_path) LIKE '%.jpeg')
          AND (LOWER(file_name) LIKE '%.jpg' OR LOWER(file_name) LIKE '%.jpeg')
        )
        OR (
          mime_type = 'image/png'
          AND LOWER(storage_path) LIKE '%.png'
          AND LOWER(file_name) LIKE '%.png'
        )
      );
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Update register_student_semester_document RPC (same 7-arg signature)
--    to validate PDF, JPEG, and PNG MIME types and extension consistency.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_student_semester_document(
  p_workflow_id uuid,
  p_document_type text,
  p_storage_path text,
  p_file_name text,
  p_mime_type text,
  p_file_size_bytes integer,
  p_sha256_digest text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_doc_type text := UPPER(TRIM(COALESCE(p_document_type, '')));
  v_path text := TRIM(COALESCE(p_storage_path, ''));
  v_name text := TRIM(COALESCE(p_file_name, ''));
  v_mime text := LOWER(TRIM(COALESCE(p_mime_type, '')));
  v_digest text := LOWER(TRIM(COALESCE(p_sha256_digest, '')));
  v_name_ext text;
  v_path_ext text;
  v_ay_slug text;
  v_type_slug text;
  v_expected_prefix text;
  v_doc_id uuid;
  v_now timestamptz := NOW();
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved THEN
    RAISE EXCEPTION 'Step 06 Verification must be approved before uploading CA or Result documents.';
  END IF;

  IF v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Final CA & Grades step is already approved; reopen workflow before modifying documents.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id
       AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Cannot upload or replace academic documents while an approval request is pending.';
  END IF;

  IF v_doc_type NOT IN ('CA_MARK_SHEET', 'RESULT_COPY') THEN
    RAISE EXCEPTION 'document_type must be CA_MARK_SHEET or RESULT_COPY.';
  END IF;

  IF v_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN
    RAISE EXCEPTION 'Only PDF (application/pdf), JPEG (image/jpeg), and PNG (image/png) documents are permitted.';
  END IF;

  IF p_file_size_bytes IS NULL OR p_file_size_bytes <= 0 OR p_file_size_bytes > 5242880 THEN
    RAISE EXCEPTION 'Academic document file size must be between 1 byte and 5 MB.';
  END IF;

  IF LENGTH(v_name) = 0 OR LENGTH(v_name) > 255 OR v_name ~ '[/\\]' OR v_name LIKE '%..%' THEN
    RAISE EXCEPTION 'Invalid academic document filename.';
  END IF;

  v_name_ext := LOWER(SUBSTRING(v_name FROM '\.([a-zA-Z0-9]+)$'));
  v_path_ext := LOWER(SUBSTRING(v_path FROM '\.([a-zA-Z0-9]+)$'));

  IF v_name_ext IS NULL OR v_path_ext IS NULL THEN
    RAISE EXCEPTION 'Document filename and storage path must end with .pdf, .jpg, .jpeg, or .png.';
  END IF;

  IF (v_mime = 'application/pdf' AND (v_name_ext <> 'pdf' OR v_path_ext <> 'pdf'))
     OR (v_mime = 'image/jpeg' AND (v_name_ext NOT IN ('jpg', 'jpeg') OR v_path_ext NOT IN ('jpg', 'jpeg')))
     OR (v_mime = 'image/png' AND (v_name_ext <> 'png' OR v_path_ext <> 'png')) THEN
    RAISE EXCEPTION 'File extension (.% / .%) does not match MIME type %.', v_name_ext, v_path_ext, v_mime;
  END IF;

  IF v_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Valid 64-char hex SHA-256 digest is required.';
  END IF;

  v_ay_slug := TRIM(BOTH '-' FROM REGEXP_REPLACE(COALESCE(v_wf.academic_year_label, 'ay'), '[^a-zA-Z0-9._-]+', '-', 'g'));
  IF v_ay_slug = '' THEN
    v_ay_slug := 'ay';
  END IF;

  v_type_slug := CASE WHEN v_doc_type = 'CA_MARK_SHEET' THEN 'ca-mark-sheet' ELSE 'result-copy' END;
  v_expected_prefix :=
    auth.uid()::text || '/academics/sem-' || v_wf.semester_no::text || '/' || v_ay_slug || '/' || v_type_slug || '/';

  IF v_path LIKE '%..%'
     OR LEFT(v_path, LENGTH(v_expected_prefix)) <> v_expected_prefix
     OR v_path !~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/[0-9]{13}_[0-9a-f-]{12,36}\.(pdf|jpg|jpeg|png)$' THEN
    RAISE EXCEPTION 'Storage path does not match authorized student, semester, academic year, and document scope.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM storage.objects o
     WHERE o.bucket_id = 'sgi-attachments'
       AND o.name = v_path
  ) THEN
    RAISE EXCEPTION 'Uploaded document object not found in private storage bucket.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.student_semester_documents d
     WHERE d.storage_path = v_path
  ) THEN
    RAISE EXCEPTION 'Duplicate storage path rejected to prevent overwrite.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.student_semester_documents d
     WHERE d.workflow_id = v_wf.id
       AND d.document_type = v_doc_type
       AND d.is_current = TRUE
       AND d.sha256_digest = v_digest
  ) THEN
    RAISE EXCEPTION 'Duplicate upload rejected: identical file is already attached as the current document.';
  END IF;

  -- Archive previous active document version without deleting historical Storage objects
  UPDATE public.student_semester_documents
     SET is_current = FALSE,
         status = 'ARCHIVED',
         archived_at = COALESCE(archived_at, v_now),
         updated_at = v_now
   WHERE workflow_id = v_wf.id
     AND document_type = v_doc_type
     AND is_current = TRUE;

  INSERT INTO public.student_semester_documents (
    workflow_id,
    student_id,
    semester_no,
    academic_year_label,
    document_type,
    storage_bucket,
    storage_path,
    file_name,
    mime_type,
    file_size_bytes,
    sha256_digest,
    reopen_cycle,
    submission_version,
    status,
    is_current,
    uploaded_by
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    v_wf.academic_year_label,
    v_doc_type,
    'sgi-attachments',
    v_path,
    v_name,
    v_mime,
    p_file_size_bytes,
    v_digest,
    v_wf.reopened_count,
    v_wf.submission_version,
    'ACTIVE',
    TRUE,
    auth.uid()
  )
  RETURNING id INTO v_doc_id;

  RETURN jsonb_build_object(
    'id', v_doc_id,
    'workflow_id', v_wf.id,
    'document_type', v_doc_type,
    'storage_bucket', 'sgi-attachments',
    'storage_path', v_path,
    'file_name', v_name,
    'mime_type', v_mime,
    'file_size_bytes', p_file_size_bytes,
    'sha256_digest', v_digest,
    'reopen_cycle', v_wf.reopened_count,
    'status', 'ACTIVE',
    'is_current', TRUE,
    'created_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) TO authenticated;
