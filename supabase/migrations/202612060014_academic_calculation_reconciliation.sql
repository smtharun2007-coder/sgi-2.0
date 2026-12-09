-- ============================================================================
-- Migration 0014: Academic Calculation, Rule Versioning & Sequential Workflow
--                 Approval Gating Reconciliation
-- Stage 5.1B:
--   - Configurable CAT/CA max marks & workflow rule-version snapshot pinning
--   - Final CA percentage normalization & [0,10] pillar clamping parity
--   - Strict sequential workflow (CAT1 -> CAT2 -> CAT3 -> Credit Papers ->
--     Verification -> Final CA -> Calculate SGI) with per-CAT lock-on-submit
--   - Verification full snapshot payload & anti-stale digest binding
--   - Authorized Mentor/Admin reopen cascade & verified-only dashboard KPI
-- Historical migrations 0001-0013 remain unmodified.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Pin rule version, exam max marks, & snapshot bindings on workflow rows
-- ----------------------------------------------------------------------------
ALTER TABLE public.student_semester_workflows
  ADD COLUMN IF NOT EXISTS rule_version integer
    REFERENCES public.sgi_rule_versions(version_number)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS cat1_max_marks integer
    CHECK (cat1_max_marks IS NULL OR cat1_max_marks > 0),
  ADD COLUMN IF NOT EXISTS cat2_max_marks integer
    CHECK (cat2_max_marks IS NULL OR cat2_max_marks > 0),
  ADD COLUMN IF NOT EXISTS cat3_max_marks integer
    CHECK (cat3_max_marks IS NULL OR cat3_max_marks > 0),
  ADD COLUMN IF NOT EXISTS ca_max_marks integer
    CHECK (ca_max_marks IS NULL OR ca_max_marks > 0),
  ADD COLUMN IF NOT EXISTS submission_version integer NOT NULL DEFAULT 0
    CHECK (submission_version >= 0),
  ADD COLUMN IF NOT EXISTS verified_snapshot_hash text,
  ADD COLUMN IF NOT EXISTS final_ca_snapshot_hash text,
  ADD COLUMN IF NOT EXISTS sgi_snapshot_hash text;

ALTER TABLE public.student_academics
  ADD COLUMN IF NOT EXISTS is_current boolean NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS invalidated_at timestamptz,
  ADD COLUMN IF NOT EXISTS historical_snapshots jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Safely backfill any pre-0014 workflows without breaking pre-existing 0..100 marks
DO $$
DECLARE
  v_active_rule public.sgi_rule_versions%ROWTYPE;
BEGIN
  SELECT *
    INTO v_active_rule
    FROM public.sgi_rule_versions
   WHERE is_active = TRUE
   ORDER BY version_number DESC
   LIMIT 1;

  UPDATE public.student_semester_workflows wf
     SET rule_version = COALESCE(
           wf.rule_version,
           (
             SELECT sa.rule_version
               FROM public.student_academics sa
              WHERE sa.student_id = wf.student_id
                AND sa.semester_no = wf.semester_no
              LIMIT 1
           ),
           v_active_rule.version_number
         ),
         cat1_max_marks = COALESCE(
           wf.cat1_max_marks,
           CASE
             WHEN wf.cat1_saved OR wf.verification_submitted OR wf.sgi_submitted THEN 100
             ELSE COALESCE(v_active_rule.cat1_max_marks, 100)
           END
         ),
         cat2_max_marks = COALESCE(
           wf.cat2_max_marks,
           CASE
             WHEN wf.cat2_saved OR wf.verification_submitted OR wf.sgi_submitted THEN 100
             ELSE COALESCE(v_active_rule.cat2_max_marks, 100)
           END
         ),
         cat3_max_marks = COALESCE(
           wf.cat3_max_marks,
           CASE
             WHEN wf.cat3_saved OR wf.verification_submitted OR wf.sgi_submitted THEN 100
             ELSE COALESCE(v_active_rule.cat3_max_marks, 100)
           END
         ),
         ca_max_marks = COALESCE(
           wf.ca_max_marks,
           CASE
             WHEN wf.final_ca_submitted OR wf.sgi_submitted THEN 100
             ELSE COALESCE(v_active_rule.ca_max_marks, 100)
           END
         )
   WHERE wf.rule_version IS NULL
      OR wf.cat1_max_marks IS NULL
      OR wf.cat2_max_marks IS NULL
      OR wf.cat3_max_marks IS NULL
      OR wf.ca_max_marks IS NULL;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Replace hardcoded <= 100 upper-bound checks on student_subject_records
--    with non-negative checks (upper bounds are enforced against each workflow's
--    pinned sgi_rule_versions max marks inside transactional RPCs).
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_constraint record;
BEGIN
  FOR v_constraint IN
    SELECT conname
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.student_subject_records'::regclass
       AND contype = 'c'
       AND (
         pg_catalog.pg_get_constraintdef(oid) ILIKE '%cat1_marks%'
         OR pg_catalog.pg_get_constraintdef(oid) ILIKE '%cat2_marks%'
         OR pg_catalog.pg_get_constraintdef(oid) ILIKE '%cat3_marks%'
         OR pg_catalog.pg_get_constraintdef(oid) ILIKE '%final_ca_marks%'
       )
  LOOP
    EXECUTE format(
      'ALTER TABLE public.student_subject_records DROP CONSTRAINT IF EXISTS %I',
      v_constraint.conname
    );
  END LOOP;

  ALTER TABLE public.student_subject_records
    ALTER COLUMN cat1_marks TYPE numeric(8,2),
    ALTER COLUMN cat2_marks TYPE numeric(8,2),
    ALTER COLUMN cat3_marks TYPE numeric(8,2),
    ALTER COLUMN final_ca_marks TYPE numeric(8,2);

  ALTER TABLE public.student_subject_records
    ADD CONSTRAINT chk_ssr_cat1_marks_nonneg
      CHECK (cat1_marks IS NULL OR cat1_marks >= 0),
    ADD CONSTRAINT chk_ssr_cat2_marks_nonneg
      CHECK (cat2_marks IS NULL OR cat2_marks >= 0),
    ADD CONSTRAINT chk_ssr_cat3_marks_nonneg
      CHECK (cat3_marks IS NULL OR cat3_marks >= 0),
    ADD CONSTRAINT chk_ssr_final_ca_marks_nonneg
      CHECK (final_ca_marks IS NULL OR final_ca_marks >= 0);
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Internal helpers: safe JSON parsing, rule config resolution & canonical digests
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_safe_json_numeric(
  p_item jsonb,
  p_field text,
  p_label text DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_label text := COALESCE(NULLIF(TRIM(COALESCE(p_label, '')), ''), p_field);
  v_node jsonb;
  v_txt text;
  v_num numeric;
BEGIN
  IF p_item IS NULL OR jsonb_typeof(p_item) <> 'object' THEN
    RAISE EXCEPTION '% container must be a JSON object.', v_label;
  END IF;

  v_node := p_item -> p_field;
  IF v_node IS NULL OR jsonb_typeof(v_node) = 'null' THEN
    RAISE EXCEPTION '% is required.', v_label;
  END IF;

  IF jsonb_typeof(v_node) IN ('boolean', 'array', 'object') THEN
    RAISE EXCEPTION '% must be a valid finite number.', v_label;
  END IF;

  IF jsonb_typeof(v_node) = 'number' THEN
    v_txt := TRIM(v_node::text);
  ELSE
    v_txt := TRIM(p_item ->> p_field);
  END IF;

  IF v_txt = '' OR v_txt !~ '^[+-]?(\d+(\.\d+)?|\.\d+)$' THEN
    RAISE EXCEPTION '% must be a valid finite number.', v_label;
  END IF;

  v_num := v_txt::numeric;
  IF ABS(v_num) > 100000000 THEN
    RAISE EXCEPTION '% exceeds supported numeric precision.', v_label;
  END IF;

  RETURN ROUND(v_num, 2);
END;
$$;

CREATE OR REPLACE FUNCTION public.parse_safe_json_uuid(
  p_item jsonb,
  p_field text,
  p_label text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_label text := COALESCE(NULLIF(TRIM(COALESCE(p_label, '')), ''), p_field);
  v_txt text;
BEGIN
  IF p_item IS NULL OR jsonb_typeof(p_item) <> 'object' THEN
    RAISE EXCEPTION '% container must be a JSON object.', v_label;
  END IF;

  IF jsonb_typeof(p_item -> p_field) <> 'string' THEN
    RAISE EXCEPTION '% must be a valid UUID string.', v_label;
  END IF;

  v_txt := TRIM(p_item ->> p_field);
  IF v_txt !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION '% must be a valid UUID.', v_label;
  END IF;

  RETURN v_txt::uuid;
END;
$$;
CREATE OR REPLACE FUNCTION public.resolve_workflow_sgi_rule_config(
  p_wf public.student_semester_workflows
)
RETURNS TABLE (
  rule_version integer,
  cat1_max numeric,
  cat2_max numeric,
  cat3_max numeric,
  ca_max numeric,
  academic_weight numeric,
  skills_weight numeric,
  projects_weight numeric,
  activities_weight numeric,
  discipline_weight numeric,
  projects_enabled boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_rule public.sgi_rule_versions%ROWTYPE;
  v_w_sum numeric;
BEGIN
  IF p_wf.rule_version IS NOT NULL THEN
    SELECT *
      INTO v_rule
      FROM public.sgi_rule_versions
     WHERE version_number = p_wf.rule_version
     LIMIT 1;
  END IF;

  IF v_rule.id IS NULL THEN
    SELECT *
      INTO v_rule
      FROM public.sgi_rule_versions
     WHERE is_active = TRUE
     ORDER BY version_number DESC
     LIMIT 1;
  END IF;

  rule_version := COALESCE(p_wf.rule_version, v_rule.version_number, 1);
  cat1_max := COALESCE(p_wf.cat1_max_marks, v_rule.cat1_max_marks, 100)::numeric;
  cat2_max := COALESCE(p_wf.cat2_max_marks, v_rule.cat2_max_marks, 100)::numeric;
  cat3_max := COALESCE(p_wf.cat3_max_marks, v_rule.cat3_max_marks, 100)::numeric;
  ca_max := COALESCE(p_wf.ca_max_marks, v_rule.ca_max_marks, 100)::numeric;

  IF LEAST(cat1_max, cat2_max, cat3_max, ca_max) <= 0 THEN
    RAISE EXCEPTION 'Workflow exam maximum marks must be strictly positive.';
  END IF;

  IF GREATEST(cat1_max, cat2_max, cat3_max, ca_max) > 100000 THEN
    RAISE EXCEPTION 'Configured maximum marks (%) exceed supported storage limit (100000).', GREATEST(cat1_max, cat2_max, cat3_max, ca_max);
  END IF;

  academic_weight := COALESCE(v_rule.academic_weight, 0.40);
  skills_weight := COALESCE(v_rule.skills_weight, 0.20);
  projects_weight := COALESCE(v_rule.projects_weight, 0.10);
  activities_weight := COALESCE(v_rule.activities_weight, 0.20);
  discipline_weight := COALESCE(v_rule.discipline_weight, 0.10);
  projects_enabled := COALESCE(v_rule.projects_enabled, TRUE);

  v_w_sum := academic_weight + skills_weight + projects_weight + activities_weight + discipline_weight;
  IF ABS(v_w_sum - 1.00) > 0.001 THEN
    RAISE EXCEPTION 'SGI rule version % weights must sum to 1.00 (got %).', rule_version, v_w_sum;
  END IF;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_workflow_verification_snapshot(
  p_wf public.student_semester_workflows
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cfg record;
  v_cat_marks jsonb := '[]'::jsonb;
  v_current_papers jsonb := '[]'::jsonb;
  v_added_papers jsonb := '[]'::jsonb;
  v_deleted_papers jsonb := '[]'::jsonb;
  v_history jsonb := '[]'::jsonb;
  v_core_history jsonb := '[]'::jsonb;
  v_core jsonb;
  v_hash text;
BEGIN
  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(p_wf);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'credits', s.credits,
        'is_internal', s.is_internal,
        'cat1_state', s.cat1_state,
        'cat1_marks', s.cat1_marks,
        'cat2_state', s.cat2_state,
        'cat2_marks', s.cat2_marks,
        'cat3_state', s.cat3_state,
        'cat3_marks', s.cat3_marks
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_cat_marks
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE'
    AND s.is_internal = TRUE;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'short_name', s.short_name,
        'subject_type', s.subject_type,
        'credits', s.credits,
        'category', s.category,
        'is_internal', s.is_internal
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_current_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'subject_type', s.subject_type,
        'credits', s.credits
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_added_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE'
    AND s.category = 'CREDIT_ADDITION';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'full_name', s.full_name,
        'subject_type', s.subject_type,
        'credits', s.credits
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_deleted_papers
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'REMOVED';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'request_id', r.id,
        'approval_type', r.approval_type,
        'status', r.status,
        'student_remarks', r.student_remarks,
        'reviewer_remarks', r.reviewer_remarks,
        'created_at', r.created_at,
        'reviewed_at', r.reviewed_at
      )
      ORDER BY r.created_at ASC, r.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_history
  FROM public.academic_approval_requests r
  WHERE r.workflow_id = p_wf.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'request_id', r.id,
        'approval_type', r.approval_type,
        'status', r.status,
        'reviewed_at', r.reviewed_at
      )
      ORDER BY r.created_at ASC, r.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_core_history
  FROM public.academic_approval_requests r
  WHERE r.workflow_id = p_wf.id
    AND r.approval_type IN ('SEMESTER_REGISTRATION', 'CREDIT_SUBJECTS')
    AND r.status = 'APPROVED';

  v_core := jsonb_build_object(
    'rule_version', v_cfg.rule_version,
    'cat1_max_marks', v_cfg.cat1_max,
    'cat2_max_marks', v_cfg.cat2_max,
    'cat3_max_marks', v_cfg.cat3_max,
    'ca_max_marks', v_cfg.ca_max,
    'cat_marks', v_cat_marks,
    'current_papers', v_current_papers,
    'requested_added_papers', v_added_papers,
    'requested_deleted_papers', v_deleted_papers,
    'approval_history', v_core_history,
    'reopened_count', p_wf.reopened_count
  );
  v_hash := md5(v_core::text);

  RETURN jsonb_build_object(
    'rule_version', v_cfg.rule_version,
    'cat1_max_marks', v_cfg.cat1_max,
    'cat2_max_marks', v_cfg.cat2_max,
    'cat3_max_marks', v_cfg.cat3_max,
    'ca_max_marks', v_cfg.ca_max,
    'cat1_saved', p_wf.cat1_saved,
    'cat2_saved', p_wf.cat2_saved,
    'cat3_saved', p_wf.cat3_saved,
    'cat_marks', v_cat_marks,
    'current_papers', v_current_papers,
    'requested_added_papers', v_added_papers,
    'requested_deleted_papers', v_deleted_papers,
    'approval_history', v_history,
    'reopened_count', p_wf.reopened_count,
    'snapshot_hash', v_hash
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.compute_workflow_final_ca_hash(
  p_wf public.student_semester_workflows
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cfg record;
  v_entries jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(p_wf);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'final_ca_marks', s.final_ca_marks,
        'grade', s.grade
      )
      ORDER BY s.code, s.id
    ),
    '[]'::jsonb
  )
  INTO v_entries
  FROM public.student_subject_records s
  WHERE s.workflow_id = p_wf.id
    AND s.credit_status = 'ACTIVE';

  RETURN md5(
    jsonb_build_object(
      'rule_version', v_cfg.rule_version,
      'ca_max_marks', v_cfg.ca_max,
      'verified_snapshot_hash', COALESCE(p_wf.verified_snapshot_hash, ''),
      'reopened_count', p_wf.reopened_count,
      'entries', v_entries
    )::text
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Pin active rule version & exam max marks during semester registration
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_student_semester(
  p_semester_no integer,
  p_academic_year_label text DEFAULT NULL,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
  v_rule public.sgi_rule_versions%ROWTYPE;
  v_rule_version integer;
  v_cat1_max integer;
  v_cat2_max integer;
  v_cat3_max integer;
  v_ca_max integer;
  v_year_label text := NULLIF(TRIM(COALESCE(p_academic_year_label, '')), '');
  v_wf public.student_semester_workflows%ROWTYPE;
  v_wf_id uuid;
  v_req_id uuid;
  v_resubmitted boolean := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_semester_no IS NULL OR p_semester_no < 1 OR p_semester_no > 8 THEN
    RAISE EXCEPTION 'Semester number must be between 1 and 8.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_student.assigned_mentor_id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor is required before registering a semester.';
  END IF;

  SELECT * INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id
     AND role = 'mentor'
     AND account_status = 'Active';

  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor account is inactive or missing.';
  END IF;

  SELECT *
    INTO v_rule
    FROM public.sgi_rule_versions
   WHERE is_active = TRUE
   ORDER BY version_number DESC
   LIMIT 1;

  v_rule_version := v_rule.version_number;
  v_cat1_max := COALESCE(v_rule.cat1_max_marks, 50);
  v_cat2_max := COALESCE(v_rule.cat2_max_marks, 50);
  v_cat3_max := COALESCE(v_rule.cat3_max_marks, 100);
  v_ca_max := COALESCE(v_rule.ca_max_marks, 100);

  IF v_year_label IS NULL THEN
    SELECT label INTO v_year_label
      FROM public.academic_years
     WHERE status = 'ACTIVE'
     ORDER BY start_date DESC
     LIMIT 1;
    IF v_year_label IS NULL THEN
      v_year_label := COALESCE(NULLIF(TRIM(COALESCE(v_student.academic_years, '')), ''), '2026-2027');
    END IF;
  END IF;

  SELECT *
    INTO v_wf
    FROM public.student_semester_workflows
   WHERE student_id = v_student.id
     AND semester_no = p_semester_no
   FOR UPDATE;

  IF v_wf.id IS NOT NULL THEN
    IF v_wf.workflow_status <> 'REJECTED' THEN
      RAISE EXCEPTION 'Semester % registration already exists with status %.', p_semester_no, v_wf.workflow_status;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.academic_approval_requests r
       WHERE r.workflow_id = v_wf.id
         AND r.status = 'PENDING'
    ) THEN
      RAISE EXCEPTION 'A pending approval request already exists for Semester %.', p_semester_no;
    END IF;

    v_resubmitted := TRUE;
    v_wf_id := v_wf.id;

    UPDATE public.student_semester_workflows
       SET academic_year_label = v_year_label,
           department = v_student.department,
           batch_no = v_student.batch_no,
           year_label = v_student.year_label,
           section = v_student.section,
           assigned_mentor_id = v_mentor.id,
           assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_student.assigned_mentor_code, 'MENTOR'),
           workflow_status = 'PENDING_REGISTRATION_APPROVAL',
           registration_approved = FALSE,
           registration_rejected_reason = NULL,
           rule_version = v_rule_version,
           cat1_max_marks = v_cat1_max,
           cat2_max_marks = v_cat2_max,
           cat3_max_marks = v_cat3_max,
           ca_max_marks = v_ca_max,
           submission_version = v_wf.submission_version + 1,
           verified_snapshot_hash = NULL,
           final_ca_snapshot_hash = NULL,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf_id;
  ELSE
    INSERT INTO public.student_semester_workflows (
      student_id, roll_no, academic_year_label, semester_no,
      department, batch_no, year_label, section,
      assigned_mentor_id, assigned_mentor_code, workflow_status,
      rule_version, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks,
      submission_version
    ) VALUES (
      v_student.id,
      COALESCE(v_student.roll_no, v_student.identifier),
      v_year_label,
      p_semester_no,
      v_student.department,
      v_student.batch_no,
      v_student.year_label,
      v_student.section,
      v_mentor.id,
      COALESCE(v_mentor.mentor_code, v_student.assigned_mentor_code, 'MENTOR'),
      'PENDING_REGISTRATION_APPROVAL',
      v_rule_version,
      v_cat1_max,
      v_cat2_max,
      v_cat3_max,
      v_ca_max,
      1
    )
    RETURNING id INTO v_wf_id;
  END IF;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf_id,
    v_student.id,
    p_semester_no,
    'SEMESTER_REGISTRATION',
    jsonb_build_object(
      'semester_no', p_semester_no,
      'academic_year_label', v_year_label,
      'resubmitted', v_resubmitted,
      'rule_version', COALESCE(v_rule_version, 1),
      'cat1_max_marks', v_cat1_max,
      'cat2_max_marks', v_cat2_max,
      'cat3_max_marks', v_cat3_max,
      'ca_max_marks', v_ca_max
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_mentor.id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_mentor.id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'sem-reg:' || v_req_id::text,
    'Semester Registration Approval Required',
    v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') requested Semester ' || p_semester_no::text || ' registration.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf_id,
    'request_id', v_req_id,
    'semester_no', p_semester_no,
    'status', 'PENDING_REGISTRATION_APPROVAL',
    'resubmitted', v_resubmitted,
    'rule_version', COALESCE(v_rule_version, 1)
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Strict sequential CAT1 -> CAT2 -> CAT3 entry & per-CAT locking + audit
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_student_cat_marks(
  p_workflow_id uuid,
  p_cat_slot text,
  p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_cfg record;
  v_slot text := UPPER(TRIM(COALESCE(p_cat_slot, '')));
  v_slot_max numeric;
  v_active_count integer := 0;
  v_distinct_ids integer := 0;
  v_matched_ids integer := 0;
  v_missing_prereq integer := 0;
  v_prev_entries jsonb := '[]'::jsonb;
  v_entry jsonb;
  v_subj_id uuid;
  v_state text;
  v_marks numeric(8,2);
  v_next_ver integer := 0;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);
  SELECT * INTO v_student FROM public.profiles WHERE id = v_wf.student_id;

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Semester registration must be approved before saving CAT marks.';
  END IF;

  IF v_wf.credit_subjects_submitted OR v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'CAT marks are locked after Credit Subjects submission or approval.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Cannot edit CAT marks while an approval request is pending.';
  END IF;

  IF v_slot NOT IN ('CAT1', 'CAT2', 'CAT3') THEN
    RAISE EXCEPTION 'CAT slot must be CAT1, CAT2, or CAT3.';
  END IF;

  -- Strict sequential order: CAT1 -> CAT2 -> CAT3
  IF v_slot = 'CAT2' THEN
    IF NOT v_wf.cat1_saved THEN
      RAISE EXCEPTION 'CAT 1 marks must be submitted and locked before entering CAT 2 marks.';
    END IF;
    SELECT COUNT(*)::integer
      INTO v_missing_prereq
      FROM public.student_subject_records s
     WHERE s.workflow_id = v_wf.id
       AND s.credit_status = 'ACTIVE'
       AND s.is_internal = TRUE
       AND s.cat1_state = 'not_published';
    IF v_missing_prereq > 0 THEN
      RAISE EXCEPTION 'All active internal subjects must complete CAT 1 before submitting CAT 2.';
    END IF;
  ELSIF v_slot = 'CAT3' THEN
    IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved) THEN
      RAISE EXCEPTION 'CAT 1 and CAT 2 marks must be submitted and locked before entering CAT 3 marks.';
    END IF;
    SELECT COUNT(*)::integer
      INTO v_missing_prereq
      FROM public.student_subject_records s
     WHERE s.workflow_id = v_wf.id
       AND s.credit_status = 'ACTIVE'
       AND s.is_internal = TRUE
       AND (s.cat1_state = 'not_published' OR s.cat2_state = 'not_published');
    IF v_missing_prereq > 0 THEN
      RAISE EXCEPTION 'All active internal subjects must complete CAT 1 and CAT 2 before submitting CAT 3.';
    END IF;
  END IF;

  -- Per-CAT lock on submission: submitted CAT entries cannot be modified without authorized reopen
  IF (v_slot = 'CAT1' AND v_wf.cat1_saved)
     OR (v_slot = 'CAT2' AND v_wf.cat2_saved)
     OR (v_slot = 'CAT3' AND v_wf.cat3_saved) THEN
    RAISE EXCEPTION '% marks are locked after submission and require an authorized Mentor/Admin reopen for corrections.', v_slot;
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, 'null'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);
  v_slot_max := CASE v_slot
    WHEN 'CAT1' THEN v_cfg.cat1_max
    WHEN 'CAT2' THEN v_cfg.cat2_max
    ELSE v_cfg.cat3_max
  END;

  PERFORM id
    FROM public.student_subject_records
   WHERE workflow_id = v_wf.id
     AND credit_status = 'ACTIVE'
     AND is_internal = TRUE
   FOR UPDATE;

  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <= 0 THEN
    RAISE EXCEPTION 'No active internal subjects exist for this semester workflow.';
  END IF;

  IF jsonb_array_length(p_entries) <> v_active_count THEN
    RAISE EXCEPTION 'CAT marks submission must include all % active internal subjects.', v_active_count;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_entries) AS val WHERE jsonb_typeof(val) <> 'object'
  ) THEN
    RAISE EXCEPTION 'Every CAT marks entry must be a JSON object.';
  END IF;

  SELECT COUNT(DISTINCT public.parse_safe_json_uuid(val, 'subject_record_id', 'subject_record_id'))::integer
    INTO v_distinct_ids
    FROM jsonb_array_elements(p_entries) AS val;

  IF v_distinct_ids <> v_active_count THEN
    RAISE EXCEPTION 'Duplicate or missing subject_record_id entries in CAT submission.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_matched_ids
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.is_internal = TRUE
     AND s.id IN (
       SELECT public.parse_safe_json_uuid(val, 'subject_record_id', 'subject_record_id')
         FROM jsonb_array_elements(p_entries) AS val
     );

  IF v_matched_ids <> v_active_count THEN
    RAISE EXCEPTION 'One or more CAT subject_record_id entries do not belong to active internal workflow subjects.';
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'subject_record_id', s.id,
        'code', s.code,
        'state', CASE v_slot WHEN 'CAT1' THEN s.cat1_state WHEN 'CAT2' THEN s.cat2_state ELSE s.cat3_state END,
        'marks', CASE v_slot WHEN 'CAT1' THEN s.cat1_marks WHEN 'CAT2' THEN s.cat2_marks ELSE s.cat3_marks END
      )
      ORDER BY s.code
    ),
    '[]'::jsonb
  )
  INTO v_prev_entries
  FROM public.student_subject_records s
  WHERE s.workflow_id = v_wf.id
    AND s.credit_status = 'ACTIVE'
    AND s.is_internal = TRUE;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_subj_id := public.parse_safe_json_uuid(v_entry, 'subject_record_id', 'subject_record_id');
    v_state := LOWER(TRIM(COALESCE(v_entry->>'state', 'published')));

    IF v_state NOT IN ('published', 'absent', 'nil') THEN
      RAISE EXCEPTION 'CAT entry state (%) must be published, absent, or nil.', v_state;
    END IF;

    IF v_state = 'nil' THEN
      v_marks := NULL;
    ELSIF v_state = 'absent' THEN
      v_marks := 0.00;
    ELSE
      v_marks := public.parse_safe_json_numeric(v_entry, 'marks', v_slot || ' marks');
      IF v_marks < 0 OR v_marks > v_slot_max THEN
        RAISE EXCEPTION '% marks (%) must be between 0 and %.', v_slot, v_marks, v_slot_max;
      END IF;
    END IF;

    IF v_slot = 'CAT1' THEN
      UPDATE public.student_subject_records
         SET cat1_state = v_state, cat1_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    ELSIF v_slot = 'CAT2' THEN
      UPDATE public.student_subject_records
         SET cat2_state = v_state, cat2_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    ELSE
      UPDATE public.student_subject_records
         SET cat3_state = v_state, cat3_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    END IF;
  END LOOP;

  v_next_ver := v_wf.submission_version + 1;

  UPDATE public.student_semester_workflows
     SET cat1_saved = cat1_saved OR (v_slot = 'CAT1'),
         cat2_saved = cat2_saved OR (v_slot = 'CAT2'),
         cat3_saved = cat3_saved OR (v_slot = 'CAT3'),
         submission_version = v_next_ver,
         verified_snapshot_hash = NULL,
         final_ca_snapshot_hash = NULL,
         sgi_snapshot_hash = NULL,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_wf.student_id,
    COALESCE(v_student.roll_no, v_student.identifier, v_wf.roll_no),
    'student',
    'SUBMIT_' || v_slot,
    'SEMESTER_WORKFLOW',
    v_wf.id::text,
    v_slot || ' marks submitted and locked for Semester ' || v_wf.semester_no::text,
    jsonb_build_object('cat_slot', v_slot, 'entries', v_prev_entries),
    jsonb_build_object('cat_slot', v_slot, 'max_marks', v_slot_max, 'submission_version', v_next_ver, 'entries', p_entries)
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf.id,
    'cat_slot', v_slot,
    'updated_subjects', v_active_count,
    'max_marks', v_slot_max,
    'locked', TRUE,
    'submission_version', v_next_ver
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. Credit Subjects & Full Verification Snapshot Payload Submission
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_credit_subjects_step(
  p_workflow_id uuid,
  p_additions jsonb DEFAULT '[]'::jsonb,
  p_deletion_ids uuid[] DEFAULT '{}'::uuid[],
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_additions jsonb := COALESCE(p_additions, '[]'::jsonb);
  v_del_ids uuid[] := COALESCE(p_deletion_ids, '{}'::uuid[]);
  v_del_len integer := cardinality(COALESCE(p_deletion_ids, '{}'::uuid[]));
  v_distinct_del_count integer := 0;
  v_matched_del_count integer := 0;
  v_item jsonb;
  v_code text;
  v_full_name text;
  v_short_name text;
  v_subject_type text;
  v_credits_txt text;
  v_credits integer;
  v_seen_codes text[] := '{}'::text[];
  v_normalized_additions jsonb := '[]'::jsonb;
  v_deleted_papers jsonb := '[]'::jsonb;
  v_added_ids uuid[] := '{}'::uuid[];
  v_new_subj_id uuid;
  v_req_id uuid;
  v_next_ver integer := 0;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Semester registration must be approved before submitting Credit Subjects.';
  END IF;

  IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
    RAISE EXCEPTION 'Complete and lock CAT 1, CAT 2, and CAT 3 marks before submitting Credit Subjects.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.student_subject_records s
     WHERE s.workflow_id = v_wf.id
       AND s.credit_status = 'ACTIVE'
       AND s.is_internal = TRUE
       AND (
         s.cat1_state = 'not_published'
         OR s.cat2_state = 'not_published'
         OR s.cat3_state = 'not_published'
       )
  ) THEN
    RAISE EXCEPTION 'All internal subjects must have CAT 1, CAT 2, and CAT 3 entries before submitting Credit Subjects.';
  END IF;

  IF v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'Credit Subjects step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester workflow.';
  END IF;

  IF jsonb_typeof(v_additions) <> 'array' THEN
    RAISE EXCEPTION 'p_additions must be a JSON array.';
  END IF;

  IF jsonb_array_length(v_additions) > 10 THEN
    RAISE EXCEPTION 'At most 10 credit subject additions may be submitted in a single request.';
  END IF;

  IF v_del_len > 0 THEN
    IF array_position(v_del_ids, NULL) IS NOT NULL THEN
      RAISE EXCEPTION 'Deletion IDs array must not contain NULL values.';
    END IF;

    SELECT COUNT(DISTINCT u)::integer INTO v_distinct_del_count FROM unnest(v_del_ids) AS u;
    IF v_distinct_del_count <> v_del_len THEN
      RAISE EXCEPTION 'Duplicate subject IDs provided in p_deletion_ids.';
    END IF;

    PERFORM id
      FROM public.student_subject_records
     WHERE workflow_id = v_wf.id
       AND id = ANY(v_del_ids)
       AND credit_status = 'ACTIVE'
     FOR UPDATE;

    GET DIAGNOSTICS v_matched_del_count = ROW_COUNT;
    IF v_matched_del_count <> v_del_len THEN
      RAISE EXCEPTION 'One or more deletion IDs do not belong to active subjects in this semester workflow.';
    END IF;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'subject_record_id', s.id,
          'code', s.code,
          'full_name', s.full_name,
          'subject_type', s.subject_type,
          'credits', s.credits
        )
        ORDER BY s.code
      ),
      '[]'::jsonb
    )
    INTO v_deleted_papers
    FROM public.student_subject_records s
    WHERE s.workflow_id = v_wf.id
      AND s.id = ANY(v_del_ids);
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_additions)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Every credit subject addition entry must be a JSON object.';
    END IF;

    v_code := UPPER(TRIM(COALESCE(v_item->>'code', '')));
    v_full_name := TRIM(COALESCE(v_item->>'full_name', ''));
    v_short_name := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'short_name', '')), ''), LEFT(v_full_name, 16));
    v_subject_type := TRIM(COALESCE(v_item->>'subject_type', ''));
    v_credits_txt := TRIM(COALESCE(v_item->>'credits', ''));

    IF v_code = '' OR LENGTH(v_code) < 2 OR LENGTH(v_code) > 20 OR v_code !~ '^[A-Z0-9_-]+$' THEN
      RAISE EXCEPTION 'Invalid subject code "%" in credit additions.', v_code;
    END IF;

    IF v_full_name = '' OR LENGTH(v_full_name) > 120 THEN
      RAISE EXCEPTION 'Subject full_name is required and must be <= 120 characters for code %.', v_code;
    END IF;

    IF v_subject_type NOT IN ('Theory', 'Lab', 'Integrated', 'Elective') THEN
      RAISE EXCEPTION 'Invalid subject_type "%" for code %.', v_subject_type, v_code;
    END IF;

    IF v_credits_txt !~ '^\d+$' THEN
      RAISE EXCEPTION 'Credits must be an integer between 0 and 10 for code %.', v_code;
    END IF;
    v_credits := v_credits_txt::integer;
    IF v_credits < 0 OR v_credits > 10 THEN
      RAISE EXCEPTION 'Credits (%) out of valid range 0..10 for code %.', v_credits, v_code;
    END IF;

    IF v_code = ANY(v_seen_codes) THEN
      RAISE EXCEPTION 'Duplicate subject code "%" found within credit subject additions.', v_code;
    END IF;
    v_seen_codes := array_append(v_seen_codes, v_code);

    IF EXISTS (
      SELECT 1
        FROM public.student_subject_records r
       WHERE r.workflow_id = v_wf.id
         AND UPPER(r.code) = v_code
         AND r.credit_status <> 'REMOVED'
         AND NOT (r.id = ANY(v_del_ids))
    ) THEN
      RAISE EXCEPTION 'Subject code "%" already exists in this semester workflow.', v_code;
    END IF;

    v_normalized_additions := v_normalized_additions || jsonb_build_array(
      jsonb_build_object(
        'code', v_code,
        'full_name', v_full_name,
        'short_name', v_short_name,
        'subject_type', v_subject_type,
        'credits', v_credits
      )
    );
  END LOOP;

  IF v_del_len > 0 THEN
    UPDATE public.student_subject_records
       SET credit_status = 'PENDING_DELETION',
           updated_at = NOW()
     WHERE workflow_id = v_wf.id
       AND id = ANY(v_del_ids)
       AND credit_status = 'ACTIVE';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_normalized_additions)
  LOOP
    INSERT INTO public.student_subject_records (
      workflow_id, student_id, semester_no, code, full_name, short_name,
      subject_type, credits, category, is_internal, credit_status, is_historical_legacy
    ) VALUES (
      v_wf.id,
      v_wf.student_id,
      v_wf.semester_no,
      v_item->>'code',
      v_item->>'full_name',
      v_item->>'short_name',
      v_item->>'subject_type',
      (v_item->>'credits')::integer,
      'CREDIT_ADDITION',
      FALSE,
      'PENDING_ADDITION',
      FALSE
    )
    RETURNING id INTO v_new_subj_id;

    v_added_ids := array_append(v_added_ids, v_new_subj_id);
  END LOOP;

  v_next_ver := v_wf.submission_version + 1;

  UPDATE public.student_semester_workflows
     SET credit_subjects_submitted = TRUE,
         submission_version = v_next_ver,
         verified_snapshot_hash = NULL,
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
    'CREDIT_SUBJECTS',
    jsonb_build_object(
      'additions', v_normalized_additions,
      'addition_ids', to_jsonb(v_added_ids),
      'deletions', v_deleted_papers,
      'deletion_ids', to_jsonb(v_del_ids),
      'submission_version', v_next_ver
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'cred-subj:' || v_req_id::text,
    'Credit Subjects Approval Required',
    v_wf.roll_no || ' submitted Step 05 Credit Subjects for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'added_count', COALESCE(array_length(v_added_ids, 1), 0),
    'deletion_count', v_del_len,
    'submission_version', v_next_ver,
    'status', 'PENDING'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_verification_step(
  p_workflow_id uuid,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_incomplete_count integer := 0;
  v_pending_credit_changes integer := 0;
  v_snapshot jsonb;
  v_req_id uuid;
  v_next_ver integer := 0;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'Step 05 Credit Subjects must be approved first.';
  END IF;

  IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
    RAISE EXCEPTION 'All three CAT marks steps (CAT 1, CAT 2, CAT 3) must be saved and locked before Verification.';
  END IF;

  IF v_wf.verification_approved THEN
    RAISE EXCEPTION 'Verification step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is already pending for this semester.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_pending_credit_changes
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status IN ('PENDING_ADDITION', 'PENDING_DELETION');

  IF v_pending_credit_changes > 0 THEN
    RAISE EXCEPTION 'Cannot verify while % unapproved credit subject change(s) remain pending.', v_pending_credit_changes;
  END IF;

  SELECT COUNT(*)::integer
    INTO v_incomplete_count
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.is_internal = TRUE
     AND (
       s.cat1_state = 'not_published'
       OR s.cat2_state = 'not_published'
       OR s.cat3_state = 'not_published'
     );

  IF v_incomplete_count > 0 THEN
    RAISE EXCEPTION '% active internal subject(s) are missing CAT 1-3 entries.', v_incomplete_count;
  END IF;

  v_next_ver := v_wf.submission_version + 1;
  v_snapshot := public.compute_workflow_verification_snapshot(v_wf);

  UPDATE public.student_semester_workflows
     SET verification_submitted = TRUE,
         submission_version = v_next_ver,
         verified_snapshot_hash = NULL,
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
    'VERIFICATION',
    v_snapshot || jsonb_build_object('submission_version', v_next_ver),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'verif:' || v_req_id::text,
    'CAT Verification Approval Required',
    v_wf.roll_no || ' submitted Step 06 CAT & Credit Papers Verification for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'status', 'PENDING',
    'snapshot_hash', v_snapshot->>'snapshot_hash',
    'submission_version', v_next_ver
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Enforce workflow-pinned ca_max_marks & verified snapshot in Final CA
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
      'submission_version', v_next_ver
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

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
    'submission_version', v_next_ver
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Align decide_academic_approval: self-approval block, snapshot verification,
--    dynamic ca_max validation, and strict downstream invalidation on reject
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.decide_academic_approval(
  p_request_id uuid,
  p_decision text,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_req public.academic_approval_requests%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_acad public.student_academics%ROWTYPE;
  v_cfg record;
  v_live_snap jsonb;
  v_live_verif_hash text;
  v_live_ca_hash text;
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_remarks text := TRIM(COALESCE(p_remarks, ''));
  v_del_ids uuid[];
  v_add_ids uuid[];
  v_del_len integer := 0;
  v_add_len integer := 0;
  v_matched integer := 0;
  v_pending_add_count integer := 0;
  v_conflict_count integer := 0;
  v_invalid_ca integer := 0;
  v_pending_credit_changes integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF v_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'Decision must be APPROVE or REJECT.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_req FROM public.academic_approval_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Academic approval request not found.';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Approval request has already been decided (%).', v_req.status;
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = v_req.workflow_id FOR UPDATE;
  SELECT * INTO v_student FROM public.profiles WHERE id = v_wf.student_id;

  IF v_wf.student_id = auth.uid() THEN
    RAISE EXCEPTION 'Forbidden: Students cannot approve or reject their own submissions.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_wf.assigned_mentor_id IS DISTINCT FROM v_caller.id
       OR v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentors may only approve requests for their assigned students.';
    END IF;
  END IF;

  IF v_decision = 'REJECT' AND LENGTH(v_remarks) < 3 THEN
    RAISE EXCEPTION 'Rejection remarks (minimum 3 characters) are required.';
  END IF;

  IF v_req.approval_type = 'SEMESTER_REGISTRATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF EXISTS (
        SELECT 1 FROM public.student_subject_records s
         WHERE s.workflow_id = v_wf.id AND s.credit_status <> 'REMOVED'
      ) THEN
        RAISE EXCEPTION 'Workflow already contains active subject records.';
      END IF;

      INSERT INTO public.student_subject_records (
        workflow_id, student_id, semester_no, subject_id,
        code, full_name, short_name, subject_type, credits,
        category, is_internal, credit_status, is_historical_legacy
      )
      SELECT
        v_wf.id,
        v_wf.student_id,
        v_wf.semester_no,
        subj.id,
        UPPER(TRIM(subj.code)),
        subj.full_name,
        subj.short_name,
        subj.subject_type,
        subj.credits,
        'CORE',
        TRUE,
        'ACTIVE',
        FALSE
      FROM public.subjects subj
      WHERE subj.is_active = TRUE
        AND UPPER(subj.department) = UPPER(v_wf.department)
        AND subj.semester_no = v_wf.semester_no
        AND (UPPER(subj.batch_no) = UPPER(v_wf.batch_no) OR UPPER(subj.batch_no) = 'ALL');

      UPDATE public.student_semester_workflows
         SET workflow_status = 'ACTIVE',
             registration_approved = TRUE,
             registration_rejected_reason = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET workflow_status = 'REJECTED',
             registration_approved = FALSE,
             registration_rejected_reason = v_remarks,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'CREDIT_SUBJECTS' THEN
    v_del_ids := ARRAY(
      SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'deletion_ids', '[]'::jsonb)) AS elem
    );
    v_add_ids := ARRAY(
      SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'addition_ids', '[]'::jsonb)) AS elem
    );
    v_del_len := cardinality(COALESCE(v_del_ids, '{}'::uuid[]));
    v_add_len := cardinality(COALESCE(v_add_ids, '{}'::uuid[]));

    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
        RAISE EXCEPTION 'Cannot approve Credit Subjects before CAT 1-3 are submitted and locked.';
      END IF;

      IF v_del_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_del_ids) AND credit_status = 'PENDING_DELETION'
         FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_del_len THEN
          RAISE EXCEPTION 'Credit subject approval aborted: pending deletion record mismatch.';
        END IF;

        UPDATE public.student_subject_records
           SET credit_status = 'REMOVED',
               updated_at = NOW()
         WHERE workflow_id = v_wf.id
           AND id = ANY(v_del_ids)
           AND credit_status = 'PENDING_DELETION';
      END IF;

      SELECT COUNT(*)::integer
        INTO v_pending_add_count
        FROM public.student_subject_records
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_ADDITION';

      IF v_pending_add_count <> v_add_len THEN
        RAISE EXCEPTION 'Credit subject approval aborted: expected % pending addition(s), found %.', v_add_len, v_pending_add_count;
      END IF;

      IF v_add_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_add_ids) AND credit_status = 'PENDING_ADDITION'
         FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_add_len THEN
          RAISE EXCEPTION 'Credit subject approval aborted: addition IDs missing or stale.';
        END IF;

        SELECT COUNT(*)::integer
          INTO v_conflict_count
          FROM public.student_subject_records pending_row
          JOIN public.student_subject_records active_row
            ON active_row.workflow_id = pending_row.workflow_id
           AND UPPER(active_row.code) = UPPER(pending_row.code)
           AND active_row.credit_status = 'ACTIVE'
         WHERE pending_row.id = ANY(v_add_ids);

        IF v_conflict_count > 0 THEN
          RAISE EXCEPTION 'Credit subject approval aborted: subject code conflict with active subject.';
        END IF;

        UPDATE public.student_subject_records
           SET credit_status = 'ACTIVE',
               updated_at = NOW()
         WHERE workflow_id = v_wf.id
           AND id = ANY(v_add_ids)
           AND credit_status = 'PENDING_ADDITION';
      END IF;

      UPDATE public.student_semester_workflows
         SET credit_subjects_approved = TRUE,
             verified_snapshot_hash = NULL,
             final_ca_snapshot_hash = NULL,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      DELETE FROM public.student_subject_records
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_ADDITION';

      UPDATE public.student_subject_records
         SET credit_status = 'ACTIVE',
             updated_at = NOW()
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_DELETION';

      UPDATE public.student_semester_workflows
         SET credit_subjects_submitted = FALSE,
             credit_subjects_approved = FALSE,
             verification_submitted = FALSE,
             verification_approved = FALSE,
             final_ca_submitted = FALSE,
             final_ca_approved = FALSE,
             sgi_submitted = FALSE,
             sgi_approved = FALSE,
             verified_snapshot_hash = NULL,
             final_ca_snapshot_hash = NULL,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'VERIFICATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved AND v_wf.credit_subjects_approved) THEN
        RAISE EXCEPTION 'Cannot approve Verification before CAT 1-3 and Credit Subjects are completed.';
      END IF;

      SELECT COUNT(*)::integer
        INTO v_pending_credit_changes
        FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id
         AND s.credit_status IN ('PENDING_ADDITION', 'PENDING_DELETION');

      IF v_pending_credit_changes > 0 THEN
        RAISE EXCEPTION 'Cannot approve Verification while unapproved credit paper changes remain.';
      END IF;

      v_live_snap := public.compute_workflow_verification_snapshot(v_wf);
      IF (v_req.payload->>'snapshot_hash') IS NULL
         OR (v_live_snap->>'snapshot_hash') IS DISTINCT FROM (v_req.payload->>'snapshot_hash') THEN
        RAISE EXCEPTION 'Stale Verification request: CAT marks or credit papers changed since submission. Resubmit Verification.';
      END IF;

      UPDATE public.student_semester_workflows
         SET verification_approved = TRUE,
             verified_snapshot_hash = v_live_snap->>'snapshot_hash',
             final_ca_snapshot_hash = NULL,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET verification_submitted = FALSE,
             verification_approved = FALSE,
             final_ca_submitted = FALSE,
             final_ca_approved = FALSE,
             sgi_submitted = FALSE,
             sgi_approved = FALSE,
             verified_snapshot_hash = NULL,
             final_ca_snapshot_hash = NULL,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'FINAL_CA_GRADES' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT v_wf.verification_approved THEN
        RAISE EXCEPTION 'Cannot approve Final CA & Grades before Verification is approved.';
      END IF;

      v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
      IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Verification snapshot is stale. Re-verify before approving Final CA & Grades.';
      END IF;

      v_live_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
      IF (v_req.payload->>'ca_snapshot_hash') IS NULL
         OR v_live_ca_hash IS DISTINCT FROM (v_req.payload->>'ca_snapshot_hash') THEN
        RAISE EXCEPTION 'Stale Final CA request: CA marks or grades changed after submission.';
      END IF;

      SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);

      SELECT COUNT(*)::integer
        INTO v_invalid_ca
        FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id
         AND s.credit_status = 'ACTIVE'
         AND (
           s.final_ca_marks IS NULL
           OR s.final_ca_marks < 0
           OR s.final_ca_marks > v_cfg.ca_max
           OR s.grade IS NULL
           OR s.grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC')
         );

      IF v_invalid_ca > 0 THEN
        RAISE EXCEPTION 'Cannot approve Final CA & Grades: % active subject(s) have missing/invalid CA marks or grades.', v_invalid_ca;
      END IF;

      UPDATE public.student_semester_workflows
         SET final_ca_approved = TRUE,
             final_ca_snapshot_hash = v_live_ca_hash,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET final_ca_submitted = FALSE,
             final_ca_approved = FALSE,
             sgi_submitted = FALSE,
             sgi_approved = FALSE,
             final_ca_snapshot_hash = NULL,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.verification_approved AND v_wf.final_ca_approved) THEN
        RAISE EXCEPTION 'Cannot approve SGI Calculation before Verification and Final CA are approved.';
      END IF;

      v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
      IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Verification snapshot is stale. Re-verify before approving SGI.';
      END IF;

      v_live_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
      IF v_wf.final_ca_snapshot_hash IS NULL OR v_live_ca_hash IS DISTINCT FROM v_wf.final_ca_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Final CA snapshot is stale. Re-approve Final CA before approving SGI.';
      END IF;

      SELECT *
        INTO v_acad
        FROM public.student_academics sa
       WHERE sa.student_id = v_wf.student_id
         AND sa.semester_no = v_wf.semester_no
       FOR UPDATE;

      IF v_acad.id IS NULL OR v_wf.sgi_snapshot_hash IS NULL
         OR v_wf.sgi_snapshot_hash IS DISTINCT FROM (v_req.payload->>'sgi_snapshot_hash') THEN
        RAISE EXCEPTION 'Stale or missing SGI calculation snapshot. Resubmit SGI before approving.';
      END IF;

      UPDATE public.student_academics
         SET approval_status = 'VERIFIED',
             is_current = TRUE,
             invalidated_at = NULL,
             finalized_at = NOW(),
             updated_at = NOW()
       WHERE student_id = v_wf.student_id
         AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_approved = TRUE,
             workflow_status = 'FINALIZED',
             finalized_at = NOW(),
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_academics
         SET approval_status = 'REJECTED',
             is_current = FALSE,
             invalidated_at = NOW(),
             updated_at = NOW()
       WHERE student_id = v_wf.student_id
         AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_submitted = FALSE,
             sgi_approved = FALSE,
             sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;
  END IF;

  UPDATE public.academic_approval_requests
     SET status = CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
         reviewed_by_id = v_caller.id,
         reviewer_role = v_caller.role,
         reviewer_remarks = NULLIF(v_remarks, ''),
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    v_decision || '_' || v_req.approval_type,
    'ACADEMIC_APPROVAL',
    v_req.id::text,
    COALESCE(NULLIF(v_remarks, ''), v_decision || ' ' || v_req.approval_type),
    jsonb_build_object('workflow_id', v_wf.id, 'semester_no', v_wf.semester_no)
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id,
    'student',
    'ACADEMIC_APPROVAL',
    v_req.id::text,
    'acad-dec:' || v_req.id::text || ':' || v_decision,
    'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' ' ||
      CASE WHEN v_decision = 'APPROVE' THEN 'Approved' ELSE 'Rejected' END,
    COALESCE(NULLIF(v_remarks, ''), 'Reviewed by ' || v_caller.name || '.'),
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'workflow_id', v_wf.id,
    'approval_type', v_req.approval_type,
    'status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Reconcile submit_sgi_calculation with pinned rule version, configurable
--    CAT/CA denominators, upstream snapshot checks, [0,10] clamping & breakdown
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_sgi_calculation(
  p_workflow_id uuid,
  p_gpa numeric,
  p_prev_gpa numeric,
  p_cgpa numeric,
  p_attendance_pct numeric,
  p_credit_courses integer DEFAULT 0,
  p_coding_platforms integer DEFAULT 0,
  p_normal_courses integer DEFAULT 0,
  p_mini_projects integer DEFAULT 0,
  p_main_projects integer DEFAULT 0,
  p_other_projects jsonb DEFAULT '[]'::jsonb,
  p_leader_win integer DEFAULT 0,
  p_member_win integer DEFAULT 0,
  p_leader_place integer DEFAULT 0,
  p_member_place integer DEFAULT 0,
  p_participation integer DEFAULT 0,
  p_workshop integer DEFAULT 0,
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
  v_live_ca_hash text;
  v_sgi_hash text;
  v_next_ver integer := 0;
  v_gpa numeric(4,2);
  v_prev_gpa numeric(4,2);
  v_cgpa numeric(4,2);
  v_att numeric(5,2);
  v_cat1_total numeric := 0;
  v_cat1_max numeric := 0;
  v_cat2_total numeric := 0;
  v_cat2_max numeric := 0;
  v_cat3_total numeric := 0;
  v_cat3_max numeric := 0;
  v_cat1_avg numeric(5,2) := 0;
  v_cat2_avg numeric(5,2) := 0;
  v_cat3_avg numeric(5,2) := 0;
  v_cat1_out_of_10 numeric(4,2) := 0;
  v_cat2_out_of_10 numeric(4,2) := 0;
  v_cat3_out_of_10 numeric(4,2) := 0;
  v_ca_pct numeric(5,2) := 0;
  v_other_projects jsonb := COALESCE(p_other_projects, '[]'::jsonb);
  v_normalized_other_projects jsonb := '[]'::jsonb;
  v_other_item jsonb;
  v_other_name text;
  v_other_count numeric;
  v_other_points numeric;
  v_other_sum numeric := 0;
  v_credit_courses integer := COALESCE(p_credit_courses, 0);
  v_coding_platforms integer := COALESCE(p_coding_platforms, 0);
  v_normal_courses integer := COALESCE(p_normal_courses, 0);
  v_mini_projects integer := COALESCE(p_mini_projects, 0);
  v_main_projects integer := COALESCE(p_main_projects, 0);
  v_leader_win integer := COALESCE(p_leader_win, 0);
  v_member_win integer := COALESCE(p_member_win, 0);
  v_leader_place integer := COALESCE(p_leader_place, 0);
  v_member_place integer := COALESCE(p_member_place, 0);
  v_participation integer := COALESCE(p_participation, 0);
  v_workshop integer := COALESCE(p_workshop, 0);
  v_att_score numeric;
  v_gpa_score numeric;
  v_academic_raw numeric;
  v_skills_raw numeric;
  v_projects_raw numeric;
  v_activities_raw numeric;
  v_discipline_raw numeric;
  v_academic_score numeric(4,2);
  v_skills_score numeric(4,2);
  v_projects_score numeric(4,2);
  v_activities_score numeric(4,2);
  v_discipline_score numeric(4,2);
  v_final_sgi numeric(4,2);
  v_sgi_grade text;
  v_req_id uuid;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved OR NOT v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Step 06 Verification and Step 07 Final CA & Grades must be approved before SGI Calculation.';
  END IF;

  v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
  IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
    RAISE EXCEPTION 'Upstream Verification approval is stale. Re-verify before calculating SGI.';
  END IF;

  v_live_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
  IF v_wf.final_ca_snapshot_hash IS NULL OR v_live_ca_hash IS DISTINCT FROM v_wf.final_ca_snapshot_hash THEN
    RAISE EXCEPTION 'Upstream Final CA & Grades approval is stale. Re-approve Final CA before calculating SGI.';
  END IF;

  IF v_wf.sgi_approved THEN
    RAISE EXCEPTION 'SGI Calculation is already finalized.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester.';
  END IF;

  IF p_gpa IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
     OR p_prev_gpa IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
     OR p_cgpa IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
     OR p_attendance_pct IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) THEN
    RAISE EXCEPTION 'GPA, CGPA, Previous GPA, and Attendance %% must be finite numbers.';
  END IF;

  v_gpa := public.require_valid_sgi_metric(p_gpa, 0, 10, 'gpa');
  v_prev_gpa := public.require_valid_sgi_metric(p_prev_gpa, 0, 10, 'prev_gpa');
  v_cgpa := public.require_valid_sgi_metric(p_cgpa, 0, 10, 'cgpa');
  v_att := public.require_valid_sgi_metric(p_attendance_pct, 0, 100, 'attendance_pct');

  IF LEAST(
       v_credit_courses,
       v_coding_platforms,
       v_normal_courses,
       v_mini_projects,
       v_main_projects,
       v_leader_win,
       v_member_win,
       v_leader_place,
       v_member_place,
       v_participation,
       v_workshop
     ) < 0 THEN
    RAISE EXCEPTION 'Skill, project, and activity counts must be non-negative integers.';
  END IF;

  IF jsonb_typeof(v_other_projects) <> 'array' THEN
    RAISE EXCEPTION 'p_other_projects must be a JSON array.';
  END IF;

  IF jsonb_array_length(v_other_projects) > 20 THEN
    RAISE EXCEPTION 'At most 20 custom other project entries are permitted.';
  END IF;

  FOR v_other_item IN SELECT value FROM jsonb_array_elements(v_other_projects)
  LOOP
    IF jsonb_typeof(v_other_item) <> 'object' THEN
      RAISE EXCEPTION 'Every custom project entry in p_other_projects must be a JSON object.';
    END IF;
    v_other_name := TRIM(COALESCE(v_other_item->>'name', ''));
    v_other_count := CASE
      WHEN (v_other_item -> 'count') IS NULL OR jsonb_typeof(v_other_item -> 'count') = 'null' THEN 0
      ELSE public.parse_safe_json_numeric(v_other_item, 'count', 'Custom project count')
    END;
    v_other_points := CASE
      WHEN (v_other_item -> 'points') IS NULL OR jsonb_typeof(v_other_item -> 'points') = 'null' THEN 0
      ELSE public.parse_safe_json_numeric(v_other_item, 'points', 'Custom project points')
    END;
    IF v_other_count < 0 OR v_other_points < 0 THEN
      RAISE EXCEPTION 'Custom project count and points must be non-negative.';
    END IF;
    IF v_other_name <> '' THEN
      v_other_sum := v_other_sum + (v_other_count * v_other_points);
      v_normalized_other_projects := v_normalized_other_projects || jsonb_build_array(
        jsonb_build_object('name', v_other_name, 'count', v_other_count, 'points', v_other_points)
      );
    ELSIF v_other_count > 0 OR v_other_points > 0 THEN
      RAISE EXCEPTION 'Custom project name is required when count or points are non-zero.';
    END IF;
  END LOOP;

  SELECT COALESCE(
    jsonb_agg(item ORDER BY item->>'name', (item->>'count')::numeric, (item->>'points')::numeric),
    '[]'::jsonb
  )
  INTO v_normalized_other_projects
  FROM jsonb_array_elements(v_normalized_other_projects) AS item;

  SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);

  SELECT
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat1_state IN ('published', 'absent') THEN COALESCE(cat1_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat1_state IN ('published', 'absent') THEN v_cfg.cat1_max ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat2_state IN ('published', 'absent') THEN COALESCE(cat2_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat2_state IN ('published', 'absent') THEN v_cfg.cat2_max ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat3_state IN ('published', 'absent') THEN COALESCE(cat3_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat3_state IN ('published', 'absent') THEN v_cfg.cat3_max ELSE 0 END), 0),
    ROUND(COALESCE(AVG((final_ca_marks / v_cfg.ca_max) * 100.0), 0), 2)
  INTO v_cat1_total, v_cat1_max, v_cat2_total, v_cat2_max, v_cat3_total, v_cat3_max, v_ca_pct
  FROM public.student_subject_records
  WHERE workflow_id = v_wf.id
    AND credit_status = 'ACTIVE';

  v_cat1_avg := CASE WHEN v_cat1_max > 0 THEN ROUND((v_cat1_total / v_cat1_max) * 100.0, 2) ELSE 0.00 END;
  v_cat2_avg := CASE WHEN v_cat2_max > 0 THEN ROUND((v_cat2_total / v_cat2_max) * 100.0, 2) ELSE 0.00 END;
  v_cat3_avg := CASE WHEN v_cat3_max > 0 THEN ROUND((v_cat3_total / v_cat3_max) * 100.0, 2) ELSE 0.00 END;

  v_cat1_out_of_10 := CASE WHEN v_cat1_max > 0 THEN ROUND((v_cat1_total / v_cat1_max) * 10.0, 2) ELSE 0.00 END;
  v_cat2_out_of_10 := CASE WHEN v_cat2_max > 0 THEN ROUND((v_cat2_total / v_cat2_max) * 10.0, 2) ELSE 0.00 END;
  v_cat3_out_of_10 := CASE WHEN v_cat3_max > 0 THEN ROUND((v_cat3_total / v_cat3_max) * 10.0, 2) ELSE 0.00 END;

  v_academic_raw := GREATEST(0.0, LEAST(
    0.15 * v_cat1_out_of_10
    + 0.15 * v_cat2_out_of_10
    + 0.20 * v_cat3_out_of_10
    + 0.25 * v_gpa
    + 0.25 * v_cgpa,
    10.0
  ));

  v_skills_raw := GREATEST(0.0, LEAST(
    (3 * COALESCE(p_credit_courses, 0)
     + 3 * COALESCE(p_coding_platforms, 0)
     + 1 * COALESCE(p_normal_courses, 0))::numeric,
    10.0
  ));

  IF v_cfg.projects_enabled THEN
    v_projects_raw := GREATEST(0.0, LEAST(
      (2 * COALESCE(p_mini_projects, 0)
       + 3 * COALESCE(p_main_projects, 0))::numeric + v_other_sum,
      10.0
    ));
  ELSE
    v_projects_raw := 0.0;
  END IF;

  v_activities_raw := GREATEST(0.0, LEAST(
    3.0 * COALESCE(p_leader_win, 0)
    + 2.5 * COALESCE(p_member_win, 0)
    + 2.5 * COALESCE(p_leader_place, 0)
    + 2.0 * COALESCE(p_member_place, 0)
    + 1.0 * COALESCE(p_participation, 0)
    + 1.0 * COALESCE(p_workshop, 0),
    10.0
  ));

  v_att_score := v_att / 20.0;
  IF v_gpa > v_prev_gpa THEN
    v_gpa_score := 5.0;
  ELSIF v_gpa = v_prev_gpa THEN
    v_gpa_score := 3.0;
  ELSE
    v_gpa_score := 1.0;
  END IF;
  v_discipline_raw := GREATEST(0.0, LEAST(v_att_score + v_gpa_score, 10.0));

  v_academic_score := ROUND(v_academic_raw, 2);
  v_skills_score := ROUND(v_skills_raw, 2);
  v_projects_score := ROUND(v_projects_raw, 2);
  v_activities_score := ROUND(v_activities_raw, 2);
  v_discipline_score := ROUND(v_discipline_raw, 2);

  v_final_sgi := ROUND(
    GREATEST(0.00, LEAST(
      v_academic_raw * v_cfg.academic_weight
      + v_skills_raw * v_cfg.skills_weight
      + v_projects_raw * v_cfg.projects_weight
      + v_activities_raw * v_cfg.activities_weight
      + v_discipline_raw * v_cfg.discipline_weight,
      10.00
    )),
    2
  );

  v_sgi_grade := CASE
    WHEN v_final_sgi >= 9.0 THEN 'O (Excellent)'
    WHEN v_final_sgi >= 8.0 THEN 'A (Very Good)'
    WHEN v_final_sgi >= 7.0 THEN 'B (Good)'
    WHEN v_final_sgi >= 6.0 THEN 'C (Average)'
    ELSE 'D (Needs Improvement)'
  END;

  v_sgi_hash := md5(
    jsonb_build_object(
      'rule_version', v_cfg.rule_version,
      'weights', jsonb_build_object(
        'academic', v_cfg.academic_weight,
        'skills', v_cfg.skills_weight,
        'projects', v_cfg.projects_weight,
        'activities', v_cfg.activities_weight,
        'discipline', v_cfg.discipline_weight
      ),
      'projects_enabled', v_cfg.projects_enabled,
      'verified_snapshot_hash', v_wf.verified_snapshot_hash,
      'final_ca_snapshot_hash', v_wf.final_ca_snapshot_hash,
      'reopened_count', v_wf.reopened_count,
      'cat1_avg', v_cat1_avg,
      'cat2_avg', v_cat2_avg,
      'cat3_avg', v_cat3_avg,
      'cat1_out_of_10', v_cat1_out_of_10,
      'cat2_out_of_10', v_cat2_out_of_10,
      'cat3_out_of_10', v_cat3_out_of_10,
      'ca_percent', v_ca_pct,
      'gpa', v_gpa,
      'prev_gpa', v_prev_gpa,
      'cgpa', v_cgpa,
      'attendance_pct', v_att,
      'credit_courses', v_credit_courses,
      'coding_platforms', v_coding_platforms,
      'normal_courses', v_normal_courses,
      'mini_projects', v_mini_projects,
      'main_projects', v_main_projects,
      'other_projects', v_normalized_other_projects,
      'leader_win', v_leader_win,
      'member_win', v_member_win,
      'leader_place', v_leader_place,
      'member_place', v_member_place,
      'participation', v_participation,
      'workshop', v_workshop,
      'academic_score', v_academic_score,
      'skills_score', v_skills_score,
      'projects_score', v_projects_score,
      'activities_score', v_activities_score,
      'discipline_score', v_discipline_score,
      'final_sgi', v_final_sgi,
      'sgi_grade', v_sgi_grade
    )::text
  );
  v_next_ver := v_wf.submission_version + 1;

  INSERT INTO public.student_academics (
    student_id, roll_no, academic_year_label, semester_no,
    cat1_avg, cat2_avg, cat3_avg, ca_percent,
    prev_gpa, gpa, cgpa, attendance_pct,
    academic_score, skills_score, projects_score, activities_score, discipline_score,
    final_sgi, sgi_grade, rule_version, approval_status, is_current, invalidated_at, workflow_id, updated_at
  ) VALUES (
    v_wf.student_id, v_wf.roll_no, v_wf.academic_year_label, v_wf.semester_no,
    v_cat1_avg, v_cat2_avg, v_cat3_avg, v_ca_pct,
    v_prev_gpa, v_gpa, v_cgpa, v_att,
    v_academic_score, v_skills_score, v_projects_score, v_activities_score, v_discipline_score,
    v_final_sgi, v_sgi_grade, v_cfg.rule_version, 'PENDING', TRUE, NULL, v_wf.id, NOW()
  )
  ON CONFLICT (student_id, semester_no) DO UPDATE
  SET academic_year_label = EXCLUDED.academic_year_label,
      cat1_avg = EXCLUDED.cat1_avg,
      cat2_avg = EXCLUDED.cat2_avg,
      cat3_avg = EXCLUDED.cat3_avg,
      ca_percent = EXCLUDED.ca_percent,
      prev_gpa = EXCLUDED.prev_gpa,
      gpa = EXCLUDED.gpa,
      cgpa = EXCLUDED.cgpa,
      attendance_pct = EXCLUDED.attendance_pct,
      academic_score = EXCLUDED.academic_score,
      skills_score = EXCLUDED.skills_score,
      projects_score = EXCLUDED.projects_score,
      activities_score = EXCLUDED.activities_score,
      discipline_score = EXCLUDED.discipline_score,
      final_sgi = EXCLUDED.final_sgi,
      sgi_grade = EXCLUDED.sgi_grade,
      rule_version = EXCLUDED.rule_version,
      approval_status = 'PENDING',
      is_current = TRUE,
      invalidated_at = NULL,
      finalized_at = NULL,
      workflow_id = EXCLUDED.workflow_id,
      updated_at = NOW();

  UPDATE public.student_semester_workflows
     SET sgi_submitted = TRUE,
         sgi_snapshot_hash = v_sgi_hash,
         submission_version = v_next_ver,
         rule_version = COALESCE(rule_version, v_cfg.rule_version),
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'SGI_CALCULATION',
    jsonb_build_object(
      'academic_score', v_academic_score,
      'skills_score', v_skills_score,
      'projects_score', v_projects_score,
      'activities_score', v_activities_score,
      'discipline_score', v_discipline_score,
      'final_sgi', v_final_sgi,
      'sgi_grade', v_sgi_grade,
      'rule_version', v_cfg.rule_version,
      'projects_enabled', v_cfg.projects_enabled,
      'weights', jsonb_build_object(
        'academic_weight', v_cfg.academic_weight,
        'skills_weight', v_cfg.skills_weight,
        'projects_weight', v_cfg.projects_weight,
        'activities_weight', v_cfg.activities_weight,
        'discipline_weight', v_cfg.discipline_weight
      ),
      'inputs', jsonb_build_object(
        'cat1_avg', v_cat1_avg,
        'cat2_avg', v_cat2_avg,
        'cat3_avg', v_cat3_avg,
        'cat1_out_of_10', v_cat1_out_of_10,
        'cat2_out_of_10', v_cat2_out_of_10,
        'cat3_out_of_10', v_cat3_out_of_10,
        'ca_percent', v_ca_pct,
        'prev_gpa', v_prev_gpa,
        'gpa', v_gpa,
        'cgpa', v_cgpa,
        'attendance_pct', v_att,
        'credit_courses', v_credit_courses,
        'coding_platforms', v_coding_platforms,
        'normal_courses', v_normal_courses,
        'mini_projects', v_mini_projects,
        'main_projects', v_main_projects,
        'other_projects', v_normalized_other_projects,
        'leader_win', v_leader_win,
        'member_win', v_member_win,
        'leader_place', v_leader_place,
        'member_place', v_member_place,
        'participation', v_participation,
        'workshop', v_workshop,
        'projects_enabled', v_cfg.projects_enabled
      ),
      'verified_snapshot_hash', v_wf.verified_snapshot_hash,
      'final_ca_snapshot_hash', v_wf.final_ca_snapshot_hash,
      'sgi_snapshot_hash', v_sgi_hash,
      'submission_version', v_next_ver
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'sgi-calc:' || v_req_id::text,
    'Final SGI Approval Required',
    v_wf.roll_no || ' submitted Step 08 SGI Calculation (' || v_final_sgi::text || '/10) for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'academic_score', v_academic_score,
    'skills_score', v_skills_score,
    'projects_score', v_projects_score,
    'activities_score', v_activities_score,
    'discipline_score', v_discipline_score,
    'final_sgi', v_final_sgi,
    'sgi_grade', v_sgi_grade,
    'rule_version', v_cfg.rule_version,
    'sgi_snapshot_hash', v_sgi_hash,
    'submission_version', v_next_ver,
    'status', 'PENDING'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Withdrawal snapshot cleanup & authorized reopen with full invalidation
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.withdraw_academic_approval(
  p_request_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_req public.academic_approval_requests%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_req FROM public.academic_approval_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL OR v_req.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'Academic approval request not found for current student.';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Only PENDING approval requests can be withdrawn.';
  END IF;

  v_wf := public.lock_own_student_workflow(v_req.workflow_id);

  UPDATE public.academic_approval_requests
     SET status = 'WITHDRAWN',
         reviewer_remarks = NULLIF(TRIM(COALESCE(p_reason, '')), ''),
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id;

  IF v_req.approval_type = 'SEMESTER_REGISTRATION' THEN
    UPDATE public.student_semester_workflows
       SET workflow_status = 'REJECTED',
           registration_approved = FALSE,
           registration_rejected_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Withdrawn by student'),
           verified_snapshot_hash = NULL,
           final_ca_snapshot_hash = NULL,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'CREDIT_SUBJECTS' THEN
    DELETE FROM public.student_subject_records
     WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_ADDITION';
    UPDATE public.student_subject_records
       SET credit_status = 'ACTIVE', updated_at = NOW()
     WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_DELETION';
    UPDATE public.student_semester_workflows
       SET credit_subjects_submitted = FALSE,
           verified_snapshot_hash = NULL,
           final_ca_snapshot_hash = NULL,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'VERIFICATION' THEN
    UPDATE public.student_semester_workflows
       SET verification_submitted = FALSE,
           verified_snapshot_hash = NULL,
           final_ca_snapshot_hash = NULL,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'FINAL_CA_GRADES' THEN
    UPDATE public.student_semester_workflows
       SET final_ca_submitted = FALSE,
           final_ca_snapshot_hash = NULL,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
    UPDATE public.student_semester_workflows
       SET sgi_submitted = FALSE,
           sgi_snapshot_hash = NULL,
           updated_at = NOW()
     WHERE id = v_wf.id;

    UPDATE public.student_academics
       SET approval_status = 'REJECTED',
           is_current = FALSE,
           invalidated_at = NOW(),
           finalized_at = NULL,
           cat1_avg = NULL,
           cat2_avg = NULL,
           cat3_avg = NULL,
           ca_percent = NULL,
           academic_score = 0,
           skills_score = 0,
           projects_score = 0,
           activities_score = 0,
           discipline_score = 0,
           final_sgi = 0,
           sgi_grade = 'WITHDRAWN',
           updated_at = NOW()
     WHERE student_id = v_wf.student_id
       AND semester_no = v_wf.semester_no
       AND approval_status = 'PENDING';
  END IF;

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'status', 'WITHDRAWN'
  );
END;
$$;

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

  -- Preserve historical subject marks & credit states for audit before invalidation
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

  -- Revert previously approved credit paper changes when reopening Credit Subjects (or earlier)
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

  -- Clear reopened CAT slot & downstream marks on active records (prior state preserved in audit_logs)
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
-- 11. Restrict get_admin_dashboard_summary.avgSgi to VERIFIED SGI records only
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary(
  p_department text DEFAULT NULL,
  p_year text DEFAULT NULL,
  p_batch_no text DEFAULT NULL,
  p_semester_no integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_status text;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Only active authenticated Admins can query institutional dashboard aggregates';
  END IF;

  SELECT role, account_status
    INTO v_role, v_status
    FROM public.profiles
   WHERE id = auth.uid();

  IF v_role IS DISTINCT FROM 'admin' OR v_status IS DISTINCT FROM 'Active' THEN
    RAISE EXCEPTION 'Only active authenticated Admins can query institutional dashboard aggregates';
  END IF;

  SELECT jsonb_build_object(
    'totalStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'activeStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student' AND account_status = 'Active'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'suspendedOrInactiveStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student' AND account_status <> 'Active'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'totalMentors', (SELECT COUNT(*) FROM public.profiles WHERE role = 'mentor'),
    'totalBatches', (SELECT COUNT(*) FROM public.batches),
    'avgSgi', (
      SELECT COALESCE(ROUND(AVG(sa.final_sgi)::numeric, 2), 0)
      FROM public.student_academics sa
      JOIN public.profiles p ON p.id = sa.student_id
      WHERE sa.approval_status = 'VERIFIED'
        AND sa.is_current = TRUE
        AND (p_department IS NULL OR p.department = p_department)
        AND (p_year IS NULL OR p.year_label = p_year)
        AND (p_batch_no IS NULL OR p.batch_no = p_batch_no)
        AND (p_semester_no IS NULL OR sa.semester_no = p_semester_no)
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- ----------------------------------------------------------------------------
-- 12. Explicit least-privilege function execution grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.parse_safe_json_numeric(jsonb, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.parse_safe_json_numeric(jsonb, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.parse_safe_json_uuid(jsonb, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.parse_safe_json_uuid(jsonb, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_workflow_sgi_rule_config(public.student_semester_workflows) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_workflow_sgi_rule_config(public.student_semester_workflows) TO service_role;

REVOKE ALL ON FUNCTION public.compute_workflow_verification_snapshot(public.student_semester_workflows) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_workflow_verification_snapshot(public.student_semester_workflows) TO service_role;

REVOKE ALL ON FUNCTION public.compute_workflow_final_ca_hash(public.student_semester_workflows) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_workflow_final_ca_hash(public.student_semester_workflows) TO service_role;

REVOKE ALL ON FUNCTION public.register_student_semester(integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_student_semester(integer, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.save_student_cat_marks(uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_student_cat_marks(uuid, text, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_credit_subjects_step(uuid, jsonb, uuid[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_credit_subjects_step(uuid, jsonb, uuid[], text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_verification_step(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_verification_step(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.withdraw_academic_approval(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_academic_approval(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) TO authenticated;
