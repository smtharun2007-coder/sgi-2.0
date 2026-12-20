-- ============================================================================
-- Migration 0040: Roll-Number Scoped Upload Filenames (Backfill + Future Uploads)
-- ============================================================================
-- 1. Updates register_verified_academic_document_server() so storage_path keeps
--    {student_id}/academics/... as the RLS-verified private root folder while
--    accepting roll-scoped object names (e.g., 25csr326_sem1_result-copy_<ts>_<uuid>.png)
--    and standardizing stored display/download file_name to
--    <roll>_sem<N>_<ca-mark-sheet|result-copy>.<ext>.
-- 2. Backfills existing student_semester_documents.file_name rows to the
--    <roll>_sem<N>_<ca-mark-sheet|result-copy>.<ext> convention while keeping
--    existing storage_path pointers intact so previously uploaded objects
--    remain accessible.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.register_verified_academic_document_server(
  p_student_id uuid,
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
  v_roll_raw text;
  v_roll_slug text;
  v_expected_prefix text;
  v_doc_id uuid;
  v_now timestamptz := NOW();
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: server-side verified upload handler required.';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student ID is required.';
  END IF;

  SELECT * INTO v_wf
    FROM public.student_semester_workflows
   WHERE id = p_workflow_id
     AND student_id = p_student_id
   FOR UPDATE;

  IF v_wf.id IS NULL THEN
    RAISE EXCEPTION 'Semester workflow not found for student.';
  END IF;
  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved THEN
    RAISE EXCEPTION 'Step 06 Verification must be approved before uploading CA or Result documents.';
  END IF;
  IF v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Final CA & Grades step is already approved; reopen workflow before modifying documents.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Cannot upload or replace academic documents while an approval request is pending.';
  END IF;

  IF v_doc_type NOT IN ('CA_MARK_SHEET', 'RESULT_COPY') THEN
    RAISE EXCEPTION 'document_type must be CA_MARK_SHEET or RESULT_COPY.';
  END IF;
  IF v_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN
    RAISE EXCEPTION 'Only PDF, JPEG, and PNG documents are permitted.';
  END IF;
  IF p_file_size_bytes IS NULL OR p_file_size_bytes <= 0 OR p_file_size_bytes > 5242880 THEN
    RAISE EXCEPTION 'File size must be between 1 byte and 5 MB.';
  END IF;
  IF LENGTH(v_name) = 0 OR LENGTH(v_name) > 255 OR v_name ~ '[/\\]' OR v_name LIKE '%..%' THEN
    RAISE EXCEPTION 'Invalid document filename.';
  END IF;

  v_name_ext := LOWER(SUBSTRING(v_name FROM '\.([a-zA-Z0-9]+)$'));
  v_path_ext := LOWER(SUBSTRING(v_path FROM '\.([a-zA-Z0-9]+)$'));
  IF v_name_ext IS NULL OR v_path_ext IS NULL THEN
    RAISE EXCEPTION 'Filename and path must end with .pdf, .jpg, .jpeg, or .png.';
  END IF;
  IF (v_mime = 'application/pdf' AND (v_name_ext <> 'pdf' OR v_path_ext <> 'pdf'))
     OR (v_mime = 'image/jpeg' AND (v_name_ext NOT IN ('jpg', 'jpeg') OR v_path_ext NOT IN ('jpg', 'jpeg')))
     OR (v_mime = 'image/png' AND (v_name_ext <> 'png' OR v_path_ext <> 'png')) THEN
    RAISE EXCEPTION 'Extension mismatch for verified MIME %.', v_mime;
  END IF;
  IF v_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Valid 64-char hex SHA-256 digest is required.';
  END IF;

  v_ay_slug := TRIM(BOTH '-' FROM REGEXP_REPLACE(COALESCE(v_wf.academic_year_label, 'ay'), '[^a-zA-Z0-9._-]+', '-', 'g'));
  v_ay_slug := REGEXP_REPLACE(v_ay_slug, '\.\.+', '-', 'g');
  IF v_ay_slug = '' THEN v_ay_slug := 'ay'; END IF;

  v_type_slug := CASE WHEN v_doc_type = 'CA_MARK_SHEET' THEN 'ca-mark-sheet' ELSE 'result-copy' END;
  v_expected_prefix :=
    p_student_id::text || '/academics/sem-' || v_wf.semester_no::text || '/' || v_ay_slug || '/' || v_type_slug || '/';

  IF v_path LIKE '%..%'
     OR LEFT(v_path, LENGTH(v_expected_prefix)) <> v_expected_prefix
     OR v_path !~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/([a-z0-9][a-z0-9._-]{1,64}_)?[0-9]{13}_[0-9a-f-]{8,36}\.(pdf|jpg|jpeg|png)$' THEN
    RAISE EXCEPTION 'Storage path does not match authorized student, semester, and document scope.';
  END IF;

  SELECT COALESCE(NULLIF(TRIM(p.roll_no), ''), NULLIF(TRIM(p.identifier), ''), NULLIF(TRIM(v_wf.roll_no), ''), '')
    INTO v_roll_raw
    FROM public.profiles p
   WHERE p.id = p_student_id;

  v_roll_slug := TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER(COALESCE(v_roll_raw, '')), '[^a-z0-9-]+', '-', 'g'));
  IF v_roll_slug <> '' THEN
    v_name := v_roll_slug || '_sem' || v_wf.semester_no::text || '_' || v_type_slug || '.' || v_path_ext;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM storage.objects o
     WHERE o.bucket_id = 'sgi-attachments' AND o.name = v_path
  ) THEN
    RAISE EXCEPTION 'Uploaded document object not found in private storage bucket.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.student_semester_documents d WHERE d.storage_path = v_path
  ) THEN
    RAISE EXCEPTION 'Duplicate storage path rejected.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.student_semester_documents d
     WHERE d.workflow_id = v_wf.id AND d.document_type = v_doc_type AND d.is_current = TRUE AND d.sha256_digest = v_digest
  ) THEN
    RAISE EXCEPTION 'Duplicate upload rejected: identical file is already attached.';
  END IF;

  UPDATE public.student_semester_documents
     SET is_current = FALSE,
         status = 'ARCHIVED',
         archived_at = COALESCE(archived_at, v_now),
         updated_at = v_now
   WHERE workflow_id = v_wf.id
     AND document_type = v_doc_type
     AND is_current = TRUE;

  INSERT INTO public.student_semester_documents (
    workflow_id, student_id, semester_no, academic_year_label, document_type,
    storage_bucket, storage_path, file_name, mime_type, file_size_bytes,
    sha256_digest, reopen_cycle, submission_version, status, is_current, uploaded_by
  ) VALUES (
    v_wf.id, v_wf.student_id, v_wf.semester_no, v_wf.academic_year_label, v_doc_type,
    'sgi-attachments', v_path, v_name, v_mime, p_file_size_bytes,
    v_digest, v_wf.reopened_count, v_wf.submission_version, 'ACTIVE', TRUE, p_student_id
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
    'submission_version', v_wf.submission_version,
    'status', 'ACTIVE',
    'is_current', TRUE,
    'created_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) TO service_role;

-- Backfill existing stored academic documents' display/download file_name using
-- the owning student's roll number (keeping storage_path untouched so existing
-- private Storage objects remain valid).
DO $$
DECLARE
  v_doc record;
  v_roll_slug text;
  v_type_slug text;
  v_ext text;
  v_new_name text;
BEGIN
  FOR v_doc IN
    SELECT d.id,
           d.semester_no,
           d.document_type,
           d.file_name,
           d.storage_path,
           d.mime_type,
           COALESCE(NULLIF(TRIM(p.roll_no), ''), NULLIF(TRIM(p.identifier), ''), NULLIF(TRIM(w.roll_no), ''), '') AS raw_roll
      FROM public.student_semester_documents d
      LEFT JOIN public.profiles p ON p.id = d.student_id
      LEFT JOIN public.student_semester_workflows w ON w.id = d.workflow_id
  LOOP
    v_roll_slug := TRIM(BOTH '-' FROM REGEXP_REPLACE(LOWER(COALESCE(v_doc.raw_roll, '')), '[^a-z0-9-]+', '-', 'g'));
    IF v_roll_slug = '' THEN
      CONTINUE;
    END IF;

    v_type_slug := CASE
      WHEN v_doc.document_type = 'CA_MARK_SHEET' THEN 'ca-mark-sheet'
      ELSE 'result-copy'
    END;

    v_ext := LOWER(
      COALESCE(
        NULLIF(SUBSTRING(COALESCE(v_doc.storage_path, '') FROM '\.([a-zA-Z0-9]+)$'), ''),
        NULLIF(SUBSTRING(COALESCE(v_doc.file_name, '') FROM '\.([a-zA-Z0-9]+)$'), ''),
        CASE LOWER(COALESCE(v_doc.mime_type, ''))
          WHEN 'image/png' THEN 'png'
          WHEN 'image/jpeg' THEN 'jpeg'
          ELSE 'pdf'
        END
      )
    );

    v_new_name := v_roll_slug || '_sem' || v_doc.semester_no::text || '_' || v_type_slug || '.' || v_ext;
    IF v_doc.file_name IS DISTINCT FROM v_new_name THEN
      UPDATE public.student_semester_documents
         SET file_name = v_new_name,
             updated_at = NOW()
       WHERE id = v_doc.id;
    END IF;
  END LOOP;
END;
$$;
