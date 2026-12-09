-- ============================================================================
-- Migration 0016: Persistent Private Storage Metadata & Hardening for
--                 Student Semester CA Mark Sheet & Result Copy PDFs (Stage 5.1D)
--
-- Why this migration is required:
--   1. Previously, Step 07 CA Mark Sheet and Semester Result Copy PDFs were
--      held only in browser FileReader state with zero DB or Storage tracking.
--   2. Dedicated metadata table `public.student_semester_documents` enforces
--      per-student, per-semester, per-AY non-guessable path scoping, MIME/size
--      bounds, SHA-256 duplicate protection, and historical archive retention.
--   3. Existing `sgi_attachments_owner_delete` policy is tightened so students
--      cannot delete submitted/archived academic PDFs already registered in
--      `student_semester_documents`, while allowing cleanup of uncommitted
--      orphaned uploads if metadata registration fails.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Metadata table for persistent CA Mark Sheet & Result Copy PDFs
--    (Stores object paths and metadata only; never base64 PDF blobs)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.student_semester_documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id         uuid NOT NULL REFERENCES public.student_semester_workflows(id) ON DELETE CASCADE,
  student_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  semester_no         integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  academic_year_label text NOT NULL,
  document_type       text NOT NULL CHECK (document_type IN ('CA_MARK_SHEET', 'RESULT_COPY')),
  storage_bucket      text NOT NULL DEFAULT 'sgi-attachments' CHECK (storage_bucket = 'sgi-attachments'),
  storage_path        text NOT NULL UNIQUE
                        CHECK (
                          storage_path NOT LIKE '%..%'
                          AND storage_path ~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/[0-9]{13}_[0-9a-f-]{12,36}\.pdf$'
                        ),
  file_name           text NOT NULL CHECK (LENGTH(TRIM(file_name)) BETWEEN 1 AND 255),
  mime_type           text NOT NULL DEFAULT 'application/pdf' CHECK (mime_type = 'application/pdf'),
  file_size_bytes     integer NOT NULL CHECK (file_size_bytes BETWEEN 1 AND 5242880),
  sha256_digest       text NOT NULL CHECK (sha256_digest ~ '^[0-9a-f]{64}$'),
  reopen_cycle        integer NOT NULL DEFAULT 0 CHECK (reopen_cycle >= 0),
  submission_version  integer NOT NULL DEFAULT 0 CHECK (submission_version >= 0),
  approval_request_id uuid REFERENCES public.academic_approval_requests(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  is_current          boolean NOT NULL DEFAULT TRUE,
  archived_at         timestamptz,
  uploaded_by         uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at          timestamptz NOT NULL DEFAULT NOW(),
  updated_at          timestamptz NOT NULL DEFAULT NOW()
);

-- Guarantees at most one current active document per workflow & document type
CREATE UNIQUE INDEX IF NOT EXISTS uq_student_sem_doc_current
  ON public.student_semester_documents (workflow_id, document_type)
  WHERE is_current = TRUE;

CREATE INDEX IF NOT EXISTS idx_student_sem_doc_lookup
  ON public.student_semester_documents (student_id, semester_no, document_type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_sem_doc_workflow
  ON public.student_semester_documents (workflow_id, is_current, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Strict table grants & RLS policies (read-only SELECT for clients;
--    all writes occur strictly via SECURITY DEFINER RPCs)
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_semester_documents ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.student_semester_documents FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.student_semester_documents TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.student_semester_documents TO service_role;

DROP POLICY IF EXISTS stu_sem_doc_select ON public.student_semester_documents;
CREATE POLICY stu_sem_doc_select ON public.student_semester_documents
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR (student_id = auth.uid() AND public.current_active_sgi_role() IS NOT NULL)
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
          JOIN public.student_semester_workflows wf
            ON wf.id = student_semester_documents.workflow_id
         WHERE p.id = student_semester_documents.student_id
           AND p.assigned_mentor_id = auth.uid()
           AND wf.assigned_mentor_id = auth.uid()
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. Harden sgi-attachments DELETE policy:
--    Students may delete uncommitted orphan uploads in their own UID folder,
--    but CANNOT delete any PDF already registered in student_semester_documents.
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS sgi_attachments_owner_delete ON storage.objects;
CREATE POLICY sgi_attachments_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'sgi-attachments'
    AND public.current_active_sgi_role() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND NOT EXISTS (
      SELECT 1
        FROM public.student_semester_documents d
       WHERE d.storage_bucket = 'sgi-attachments'
         AND d.storage_path = storage.objects.name
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Transactional RPC to validate & register an uploaded academic PDF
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
    RAISE EXCEPTION 'Cannot upload or replace academic PDFs while an approval request is pending.';
  END IF;

  IF v_doc_type NOT IN ('CA_MARK_SHEET', 'RESULT_COPY') THEN
    RAISE EXCEPTION 'document_type must be CA_MARK_SHEET or RESULT_COPY.';
  END IF;

  IF v_mime <> 'application/pdf' THEN
    RAISE EXCEPTION 'Only application/pdf documents are permitted.';
  END IF;

  IF p_file_size_bytes IS NULL OR p_file_size_bytes <= 0 OR p_file_size_bytes > 5242880 THEN
    RAISE EXCEPTION 'PDF file size must be between 1 byte and 5 MB.';
  END IF;

  IF LENGTH(v_name) = 0 OR LENGTH(v_name) > 255 OR v_name ~ '[/\\]' OR v_name LIKE '%..%' THEN
    RAISE EXCEPTION 'Invalid PDF filename.';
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
     OR v_path !~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/[0-9]{13}_[0-9a-f-]{12,36}\.pdf$' THEN
    RAISE EXCEPTION 'Storage path does not match authorized student, semester, academic year, and document scope.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM storage.objects o
     WHERE o.bucket_id = 'sgi-attachments'
       AND o.name = v_path
  ) THEN
    RAISE EXCEPTION 'Uploaded PDF object not found in private storage bucket.';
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
    RAISE EXCEPTION 'Duplicate upload rejected: identical PDF is already attached as the current document.';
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
    'application/pdf',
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
    'file_size_bytes', p_file_size_bytes,
    'sha256_digest', v_digest,
    'reopen_cycle', v_wf.reopened_count,
    'status', 'ACTIVE',
    'is_current', TRUE,
    'created_at', v_now
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Update submit_final_ca_and_grades (preserving 3-arg signature) so
--    submitted FINAL_CA_GRADES requests embed verified document metadata only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_final_ca_and_grades(
  p_workflow_id uuid,
  p_entries jsonb,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_cfg record;
  v_live_verif_hash text;
  v_ca_hash text;
  v_ca_max numeric;
  v_active_count integer := 0;
  v_distinct_ids integer := 0;
  v_matched_ids integer := 0;
  v_entry jsonb;
  v_subj_id uuid;
  v_ca numeric(8,2);
  v_grade text;
  v_req_id uuid;
  v_next_ver integer := 0;
  v_docs_snap jsonb := '[]'::jsonb;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved THEN
    RAISE EXCEPTION 'Step 06 Verification must be approved before submitting Final CA & Grades.';
  END IF;

  v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
  IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
    RAISE EXCEPTION 'Verification snapshot is missing or stale. Complete Verification approval again before submitting Final CA.';
  END IF;

  IF v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Final CA & Grades step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester.';
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, 'null'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);
  v_ca_max := v_cfg.ca_max;

  PERFORM id
    FROM public.student_subject_records
   WHERE workflow_id = v_wf.id
     AND credit_status = 'ACTIVE'
   FOR UPDATE;

  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <= 0 THEN
    RAISE EXCEPTION 'No active subjects found for Final CA & Grade submission.';
  END IF;

  IF jsonb_array_length(p_entries) <> v_active_count THEN
    RAISE EXCEPTION 'Final CA submission must provide exactly % entries matching all active subjects.', v_active_count;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_entries) AS val WHERE jsonb_typeof(val) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Every Final CA entry must be a JSON object.';
  END IF;

  SELECT COUNT(DISTINCT public.parse_safe_json_uuid(val, 'subject_record_id', 'subject_record_id'))::integer
    INTO v_distinct_ids
    FROM jsonb_array_elements(p_entries) AS val;

  IF v_distinct_ids <> v_active_count THEN
    RAISE EXCEPTION 'Duplicate or missing subject_record_id values in Final CA submission.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_matched_ids
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.id IN (
       SELECT public.parse_safe_json_uuid(val, 'subject_record_id', 'subject_record_id')
         FROM jsonb_array_elements(p_entries) AS val
     );

  IF v_matched_ids <> v_active_count THEN
    RAISE EXCEPTION 'Final CA entries contain unknown or non-active subject_record_id values.';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_subj_id := public.parse_safe_json_uuid(v_entry, 'subject_record_id', 'subject_record_id');
    v_ca := public.parse_safe_json_numeric(v_entry, 'final_ca_marks', 'final_ca_marks');
    IF v_ca < 0 OR v_ca > v_ca_max THEN
      RAISE EXCEPTION 'final_ca_marks (%) must be between 0 and %.', v_ca, v_ca_max;
    END IF;

    v_grade := UPPER(TRIM(COALESCE(v_entry->>'grade', '')));
    IF v_grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC') THEN
      RAISE EXCEPTION 'Grade "%" is not permitted. Valid grades: S, A+, A, B+, B, C+, C, U, SC, AB, WH, WC.', v_grade;
    END IF;

    UPDATE public.student_subject_records
       SET final_ca_marks = v_ca,
           grade = v_grade,
           is_historical_legacy = FALSE,
           updated_at = NOW()
     WHERE id = v_subj_id;
  END LOOP;

  -- Snapshot active verified CA & Result PDF metadata belonging to this workflow
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'document_id', d.id,
        'document_type', d.document_type,
        'storage_bucket', d.storage_bucket,
        'storage_path', d.storage_path,
        'file_name', d.file_name,
        'mime_type', d.mime_type,
        'file_size_bytes', d.file_size_bytes,
        'sha256_digest', d.sha256_digest,
        'reopen_cycle', d.reopen_cycle,
        'uploaded_at', d.created_at
      )
      ORDER BY d.document_type, d.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_docs_snap
  FROM public.student_semester_documents d
  WHERE d.workflow_id = v_wf.id
    AND d.is_current = TRUE
    AND d.status = 'ACTIVE';

  v_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
  v_next_ver := v_wf.submission_version + 1;

  UPDATE public.student_semester_workflows
     SET final_ca_submitted = TRUE,
         submission_version = v_next_ver,
         final_ca_snapshot_hash = NULL,
         sgi_snapshot_hash = NULL,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'FINAL_CA_GRADES',
    jsonb_build_object(
      'entries', p_entries,
      'ca_max_marks', v_ca_max,
      'verified_snapshot_hash', v_wf.verified_snapshot_hash,
      'ca_snapshot_hash', v_ca_hash,
      'submission_version', v_next_ver,
      'documents', v_docs_snap
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  UPDATE public.student_semester_documents
     SET approval_request_id = v_req_id,
         submission_version = v_next_ver,
         updated_at = NOW()
   WHERE workflow_id = v_wf.id
     AND is_current = TRUE
     AND status = 'ACTIVE';

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'final-ca:' || v_req_id::text,
    'Final CA & Grades Approval Required',
    v_wf.roll_no || ' submitted Step 07 Final CA & Grades for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'status', 'PENDING',
    'ca_max_marks', v_ca_max,
    'ca_snapshot_hash', v_ca_hash,
    'submission_version', v_next_ver,
    'documents_count', jsonb_array_length(v_docs_snap)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Preserve historical documents on workflow reopen (archive current active
--    documents when Final CA or earlier steps are reopened; never delete)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reopen_student_semester_step(
  p_workflow_id uuid,
  p_step text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_prev_acad public.student_academics%ROWTYPE;
  v_prev_subjects_snap jsonb := '[]'::jsonb;
  v_acad_hist_entry jsonb := NULL;
  v_step text := UPPER(TRIM(COALESCE(p_step, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_next_reopen integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF v_step NOT IN (
    'CAT1', 'CAT2', 'CAT3', 'CAT_MARKS',
    'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES', 'SGI_CALCULATION'
  ) THEN
    RAISE EXCEPTION 'Reopen step must be CAT1, CAT2, CAT3, CAT_MARKS, CREDIT_SUBJECTS, VERIFICATION, FINAL_CA_GRADES, or SGI_CALCULATION.';
  END IF;

  IF LENGTH(v_reason) < 5 THEN
    RAISE EXCEPTION 'A reopen reason of at least 5 characters is required.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required to reopen workflow steps.';
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = p_workflow_id FOR UPDATE;
  IF v_wf.id IS NULL OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Approved semester workflow not found.';
  END IF;

  IF v_wf.student_id = auth.uid() THEN
    RAISE EXCEPTION 'Forbidden: Students cannot reopen their own locked workflow steps.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_wf.student_id;

  IF v_caller.role = 'mentor' THEN
    IF v_wf.assigned_mentor_id IS DISTINCT FROM v_caller.id
       OR v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentors may only reopen workflows of their assigned students.';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Decide or withdraw pending approval requests before reopening workflow steps.';
  END IF;

  v_next_reopen := v_wf.reopened_count + 1;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'category', s.category,
        'credit_status', s.credit_status,
        'cat1_state', s.cat1_state,
        'cat1_marks', s.cat1_marks,
        'cat2_state', s.cat2_state,
        'cat2_marks', s.cat2_marks,
        'cat3_state', s.cat3_state,
        'cat3_marks', s.cat3_marks,
        'final_ca_marks', s.final_ca_marks,
        'grade', s.grade
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_prev_subjects_snap
  FROM public.student_subject_records s
  WHERE s.workflow_id = v_wf.id;

  IF v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN
    UPDATE public.student_subject_records
       SET credit_status = 'REMOVED',
           final_ca_marks = NULL,
           grade = NULL,
           updated_at = NOW()
     WHERE workflow_id = v_wf.id
       AND category = 'CREDIT_ADDITION'
       AND credit_status IN ('ACTIVE', 'PENDING_ADDITION');

    UPDATE public.student_subject_records
       SET credit_status = 'ACTIVE',
           updated_at = NOW()
     WHERE workflow_id = v_wf.id
       AND category = 'CORE'
       AND credit_status IN ('REMOVED', 'PENDING_DELETION');
  END IF;

  UPDATE public.student_subject_records
     SET cat1_state = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat1_state END,
         cat1_marks = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat1_marks END,
         cat2_state = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat2_state END,
         cat2_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat2_marks END,
         cat3_state = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat3_state END,
         cat3_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat3_marks END,
         final_ca_marks = CASE
           WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES')
           THEN NULL
           ELSE final_ca_marks
         END,
         grade = CASE
           WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES')
           THEN NULL
           ELSE grade
         END,
         updated_at = NOW()
   WHERE workflow_id = v_wf.id
     AND credit_status = 'ACTIVE';

  UPDATE public.student_semester_workflows
     SET workflow_status = 'ACTIVE',
         finalized_at = NULL,
         reopened_count = v_next_reopen,
         last_reopened_by = v_caller.id,
         last_reopened_reason = v_reason,
         last_reopened_at = NOW(),
         cat1_saved = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS') THEN FALSE ELSE cat1_saved END,
         cat2_saved = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS') THEN FALSE ELSE cat2_saved END,
         cat3_saved = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS') THEN FALSE ELSE cat3_saved END,
         credit_subjects_submitted = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN FALSE ELSE credit_subjects_submitted END,
         credit_subjects_approved = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN FALSE ELSE credit_subjects_approved END,
         verification_submitted = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION') THEN FALSE ELSE verification_submitted END,
         verification_approved = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION') THEN FALSE ELSE verification_approved END,
         final_ca_submitted = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN FALSE ELSE final_ca_submitted END,
         final_ca_approved = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN FALSE ELSE final_ca_approved END,
         sgi_submitted = FALSE,
         sgi_approved = FALSE,
         verified_snapshot_hash = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION') THEN NULL ELSE verified_snapshot_hash END,
         final_ca_snapshot_hash = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE final_ca_snapshot_hash END,
         sgi_snapshot_hash = NULL,
         updated_at = NOW()
   WHERE id = v_wf.id;

  -- Preserve prior CA/Result PDFs cleanly as archived history when Final CA (or earlier) is reopened
  IF v_step <> 'SGI_CALCULATION' THEN
    UPDATE public.student_semester_documents
       SET is_current = FALSE,
           status = 'ARCHIVED',
           archived_at = COALESCE(archived_at, NOW()),
           updated_at = NOW()
     WHERE workflow_id = v_wf.id
       AND is_current = TRUE;
  END IF;

  SELECT *
    INTO v_prev_acad
    FROM public.student_academics sa
   WHERE sa.student_id = v_wf.student_id
     AND sa.semester_no = v_wf.semester_no
   FOR UPDATE;

  IF v_prev_acad.id IS NOT NULL THEN
    v_acad_hist_entry := jsonb_build_object(
      'archived_at', NOW(),
      'reopened_step', v_step,
      'reopened_count', v_next_reopen,
      'reason', v_reason,
      'approval_status', v_prev_acad.approval_status,
      'finalized_at', v_prev_acad.finalized_at,
      'rule_version', v_prev_acad.rule_version,
      'cat1_avg', v_prev_acad.cat1_avg,
      'cat2_avg', v_prev_acad.cat2_avg,
      'cat3_avg', v_prev_acad.cat3_avg,
      'ca_percent', v_prev_acad.ca_percent,
      'prev_gpa', v_prev_acad.prev_gpa,
      'gpa', v_prev_acad.gpa,
      'cgpa', v_prev_acad.cgpa,
      'attendance_pct', v_prev_acad.attendance_pct,
      'academic_score', v_prev_acad.academic_score,
      'skills_score', v_prev_acad.skills_score,
      'projects_score', v_prev_acad.projects_score,
      'activities_score', v_prev_acad.activities_score,
      'discipline_score', v_prev_acad.discipline_score,
      'final_sgi', v_prev_acad.final_sgi,
      'sgi_grade', v_prev_acad.sgi_grade
    );

    UPDATE public.student_academics
       SET approval_status = 'REJECTED',
           is_current = FALSE,
           invalidated_at = NOW(),
           finalized_at = NULL,
           historical_snapshots = COALESCE(historical_snapshots, '[]'::jsonb) || jsonb_build_array(v_acad_hist_entry),
           cat1_avg = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat1_avg END,
           cat2_avg = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat2_avg END,
           cat3_avg = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat3_avg END,
           ca_percent = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE ca_percent END,
           academic_score = 0,
           skills_score = 0,
           projects_score = 0,
           activities_score = 0,
           discipline_score = 0,
           final_sgi = 0,
           sgi_grade = 'INVALIDATED',
           updated_at = NOW()
     WHERE id = v_prev_acad.id;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    'REOPEN_SEMESTER_WORKFLOW',
    'SEMESTER_WORKFLOW',
    v_wf.id::text,
    v_reason,
    jsonb_build_object(
      'workflow_status', v_wf.workflow_status,
      'reopened_count', v_wf.reopened_count,
      'previous_academics', COALESCE(v_acad_hist_entry, 'null'::jsonb),
      'previous_subjects', v_prev_subjects_snap
    ),
    jsonb_build_object('reopened_step', v_step, 'reopened_count', v_next_reopen)
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id,
    'student',
    'ACADEMIC_APPROVAL',
    v_wf.id::text,
    'sem-reopen:' || v_wf.id::text || ':' || v_next_reopen::text,
    'Semester ' || v_wf.semester_no::text || ' Workflow Reopened',
    'Step ' || REPLACE(v_step, '_', ' ') || ' was reopened by ' || v_caller.name || '. Reason: ' || v_reason,
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf.id,
    'reopened_step', v_step,
    'reopened_count', v_next_reopen
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Explicit least-privilege function execution grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;
