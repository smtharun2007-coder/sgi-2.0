-- ============================================================================
-- Migration 0018: Stage 5.1G Comprehensive Calculation Integrity, Document
--                 Upload Trust Boundary, RLS & Atomic RPC Hardening
--
-- Depends on 202612060001 - 202612060017 (additive only; historical files untouched).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Mandatory 10% Projects Policy, Fixed 40/20/10/20/10 SGI Weights &
--    Single-Active Rule Enforcement
-- ----------------------------------------------------------------------------
UPDATE public.sgi_rule_versions
   SET projects_enabled = TRUE,
       academic_weight = 0.40,
       skills_weight = 0.20,
       projects_weight = 0.10,
       activities_weight = 0.20,
       discipline_weight = 0.10
 WHERE projects_enabled IS DISTINCT FROM TRUE
    OR academic_weight <> 0.40
    OR skills_weight <> 0.20
    OR projects_weight <> 0.10
    OR activities_weight <> 0.20
    OR discipline_weight <> 0.10;

-- Ensure at most one active rule row exists before creating unique partial index
WITH ranked_active AS (
  SELECT id,
         ROW_NUMBER() OVER (ORDER BY version_number DESC, created_at DESC) AS rn
    FROM public.sgi_rule_versions
   WHERE is_active = TRUE
)
UPDATE public.sgi_rule_versions srv
   SET is_active = FALSE
  FROM ranked_active ra
 WHERE srv.id = ra.id
   AND ra.rn > 1;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.sgi_rule_versions WHERE is_active = TRUE) THEN
    IF EXISTS (SELECT 1 FROM public.sgi_rule_versions) THEN
      UPDATE public.sgi_rule_versions
         SET is_active = TRUE
       WHERE id = (
         SELECT id
           FROM public.sgi_rule_versions
          ORDER BY version_number DESC, created_at DESC
          LIMIT 1
       );
    ELSE
      INSERT INTO public.sgi_rule_versions (
        version_number,
        academic_weight,
        skills_weight,
        projects_weight,
        activities_weight,
        discipline_weight,
        cat1_max_marks,
        cat2_max_marks,
        cat3_max_marks,
        ca_max_marks,
        attendance_warning_pct,
        attendance_excellent_pct,
        projects_enabled,
        notes,
        updated_by,
        is_active
      ) VALUES (
        1,
        0.40, 0.20, 0.10, 0.20, 0.10,
        50, 50, 100, 100,
        75.00, 90.00,
        TRUE,
        'Mandatory Stage 5.1G SGI institutional baseline (40/20/10/20/10)',
        'SYSTEM',
        TRUE
      );
    END IF;
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_sgi_rule_versions_single_active
  ON public.sgi_rule_versions (is_active)
  WHERE is_active = TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sgi_rule_versions'::regclass
       AND conname = 'chk_sgi_rule_projects_enabled'
  ) THEN
    ALTER TABLE public.sgi_rule_versions
      ADD CONSTRAINT chk_sgi_rule_projects_enabled CHECK (projects_enabled = TRUE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.sgi_rule_versions'::regclass
       AND conname = 'chk_sgi_rule_mandatory_weights'
  ) THEN
    ALTER TABLE public.sgi_rule_versions
      ADD CONSTRAINT chk_sgi_rule_mandatory_weights CHECK (
        academic_weight = 0.40
        AND skills_weight = 0.20
        AND projects_weight = 0.10
        AND activities_weight = 0.20
        AND discipline_weight = 0.10
      );
  END IF;
END;
$$;

-- Explicit manual Projects/Hackathons submission & Mentor approval tracking on student_academics
-- Students submit manual project inputs as PENDING; only Mentor approval promotes scores into finalized SGI.
ALTER TABLE public.student_academics
  ALTER COLUMN academic_score DROP NOT NULL,
  ALTER COLUMN academic_score DROP DEFAULT,
  ALTER COLUMN skills_score DROP NOT NULL,
  ALTER COLUMN skills_score DROP DEFAULT,
  ALTER COLUMN projects_score DROP NOT NULL,
  ALTER COLUMN projects_score DROP DEFAULT,
  ALTER COLUMN activities_score DROP NOT NULL,
  ALTER COLUMN activities_score DROP DEFAULT,
  ALTER COLUMN discipline_score DROP NOT NULL,
  ALTER COLUMN discipline_score DROP DEFAULT,
  ALTER COLUMN final_sgi DROP NOT NULL,
  ALTER COLUMN final_sgi DROP DEFAULT;

ALTER TABLE public.student_academics
  ADD COLUMN IF NOT EXISTS projects_approval_status text NOT NULL DEFAULT 'NOT_SUBMITTED',
  ADD COLUMN IF NOT EXISTS submitted_projects_payload jsonb,
  ADD COLUMN IF NOT EXISTS approved_projects_payload jsonb,
  ADD COLUMN IF NOT EXISTS projects_reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS projects_reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS projects_review_remarks text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.student_academics'::regclass
       AND conname = 'chk_student_academics_projects_approval_status'
  ) THEN
    ALTER TABLE public.student_academics
      ADD CONSTRAINT chk_student_academics_projects_approval_status
        CHECK (projects_approval_status IN ('NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'INVALIDATED'));
  END IF;
END;
$$;

-- Backfill projects_approval_status for existing historical records without altering any finalized scores
UPDATE public.student_academics
   SET projects_approval_status = CASE
         WHEN sgi_grade = 'INVALIDATED' THEN 'INVALIDATED'
         WHEN sgi_grade = 'WITHDRAWN' THEN 'WITHDRAWN'
         WHEN sgi_grade = 'REJECTED' OR approval_status = 'REJECTED' THEN 'REJECTED'
         WHEN approval_status = 'PENDING' THEN 'PENDING'
         WHEN approval_status = 'VERIFIED' THEN 'APPROVED'
         ELSE 'NOT_SUBMITTED'
       END
 WHERE projects_approval_status = 'NOT_SUBMITTED';

-- Clean up deprecated no-project workflow objects if present from prior draft
DROP FUNCTION IF EXISTS public.verify_student_no_projects(uuid, text);
ALTER TABLE public.student_semester_workflows
  DROP CONSTRAINT IF EXISTS chk_ssw_projects_verification_status,
  DROP COLUMN IF EXISTS projects_verification_status,
  DROP COLUMN IF EXISTS projects_verified_by,
  DROP COLUMN IF EXISTS projects_verified_at,
  DROP COLUMN IF EXISTS projects_verification_reason;

-- Normalize any legacy sgi_grade before adding explicit check constraint
UPDATE public.student_academics
   SET sgi_grade = 'D (Needs Improvement)'
 WHERE sgi_grade IS NULL OR TRIM(sgi_grade) = '';

ALTER TABLE public.student_academics
  DROP CONSTRAINT IF EXISTS chk_student_academics_sgi_grade;

ALTER TABLE public.student_academics
  ADD CONSTRAINT chk_student_academics_sgi_grade CHECK (
    sgi_grade IN (
      'O (Excellent)',
      'A (Very Good)',
      'B (Good)',
      'C (Average)',
      'D (Needs Improvement)',
      'D',
      'PENDING',
      'INVALIDATED',
      'WITHDRAWN',
      'REJECTED'
    )
  );

-- Updated rule resolver: rejects disabled/zeroed Projects or missing rule version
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

  IF v_rule.id IS NULL THEN
    RAISE EXCEPTION 'No active SGI rule version configured.';
  END IF;

  rule_version := COALESCE(p_wf.rule_version, v_rule.version_number);
  cat1_max := COALESCE(p_wf.cat1_max_marks, v_rule.cat1_max_marks)::numeric;
  cat2_max := COALESCE(p_wf.cat2_max_marks, v_rule.cat2_max_marks)::numeric;
  cat3_max := COALESCE(p_wf.cat3_max_marks, v_rule.cat3_max_marks)::numeric;
  ca_max := COALESCE(p_wf.ca_max_marks, v_rule.ca_max_marks)::numeric;

  IF LEAST(cat1_max, cat2_max, cat3_max, ca_max) <= 0 THEN
    RAISE EXCEPTION 'Workflow exam maximum marks must be strictly positive.';
  END IF;
  IF GREATEST(cat1_max, cat2_max, cat3_max, ca_max) > 100000 THEN
    RAISE EXCEPTION 'Configured maximum marks exceed supported limit.';
  END IF;

  academic_weight := 0.40;
  skills_weight := 0.20;
  projects_weight := 0.10;
  activities_weight := 0.20;
  discipline_weight := 0.10;
  projects_enabled := TRUE;

  RETURN NEXT;
END;
$$;

-- Updated semester registration: fails closed if no active SGI rule exists (prevents 50 vs 100 fallback drift)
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
  IF v_rule.id IS NULL THEN
    RAISE EXCEPTION 'No active institutional SGI rule version is published. Contact Administrator.';
  END IF;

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
      SELECT 1 FROM public.academic_approval_requests r
       WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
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
           assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_mentor.identifier),
           workflow_status = 'PENDING_REGISTRATION_APPROVAL',
           registration_approved = FALSE,
           registration_rejected_reason = NULL,
           rule_version = v_rule.version_number,
           cat1_max_marks = v_rule.cat1_max_marks,
           cat2_max_marks = v_rule.cat2_max_marks,
           cat3_max_marks = v_rule.cat3_max_marks,
           ca_max_marks = v_rule.ca_max_marks,
           submission_version = v_wf.submission_version + 1,
           updated_at = NOW()
     WHERE id = v_wf_id;
  ELSE
    INSERT INTO public.student_semester_workflows (
      student_id, roll_no, academic_year_label, semester_no,
      department, batch_no, year_label, section,
      assigned_mentor_id, assigned_mentor_code,
      workflow_status, submission_version,
      rule_version, cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks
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
      COALESCE(v_mentor.mentor_code, v_mentor.identifier),
      'PENDING_REGISTRATION_APPROVAL',
      1,
      v_rule.version_number,
      v_rule.cat1_max_marks,
      v_rule.cat2_max_marks,
      v_rule.cat3_max_marks,
      v_rule.ca_max_marks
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
      'academic_year_label', v_year_label,
      'semester_no', p_semester_no,
      'department', v_student.department,
      'batch_no', v_student.batch_no,
      'rule_version', v_rule.version_number,
      'cat1_max_marks', v_rule.cat1_max_marks,
      'cat2_max_marks', v_rule.cat2_max_marks,
      'cat3_max_marks', v_rule.cat3_max_marks,
      'ca_max_marks', v_rule.ca_max_marks,
      'resubmitted', v_resubmitted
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
    v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') submitted Semester ' || p_semester_no::text || ' registration.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf_id,
    'request_id', v_req_id,
    'workflow_status', 'PENDING_REGISTRATION_APPROVAL',
    'rule_version', v_rule.version_number,
    'resubmitted', v_resubmitted
  );
END;
$$;

-- Updated submit_sgi_calculation: records student-submitted project entries as PENDING for Mentor review without ever defaulting missing entries to 0
CREATE OR REPLACE FUNCTION public.submit_sgi_calculation(
  p_workflow_id uuid,
  p_gpa numeric,
  p_prev_gpa numeric,
  p_cgpa numeric,
  p_attendance_pct numeric,
  p_credit_courses integer DEFAULT 0,
  p_coding_platforms integer DEFAULT 0,
  p_normal_courses integer DEFAULT 0,
  p_mini_projects integer DEFAULT NULL,
  p_main_projects integer DEFAULT NULL,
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
  v_submitted_projects_payload jsonb;
  v_other_item jsonb;
  v_other_name text;
  v_other_count numeric;
  v_other_points numeric;
  v_other_sum numeric := 0;
  v_credit_courses integer := COALESCE(p_credit_courses, 0);
  v_coding_platforms integer := COALESCE(p_coding_platforms, 0);
  v_normal_courses integer := COALESCE(p_normal_courses, 0);
  v_mini_projects integer;
  v_main_projects integer;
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

  IF p_mini_projects IS NULL OR p_main_projects IS NULL THEN
    RAISE EXCEPTION 'Mini Projects and Main Projects entries are required. Missing project records cannot automatically default to 0.';
  END IF;
  v_mini_projects := p_mini_projects;
  v_main_projects := p_main_projects;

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
       v_credit_courses, v_coding_platforms, v_normal_courses,
       v_mini_projects, v_main_projects,
       v_leader_win, v_member_win, v_leader_place, v_member_place,
       v_participation, v_workshop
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
    0.15 * v_cat1_out_of_10 + 0.15 * v_cat2_out_of_10 + 0.20 * v_cat3_out_of_10 + 0.25 * v_gpa + 0.25 * v_cgpa,
    10.0
  ));
  v_skills_raw := GREATEST(0.0, LEAST(
    (3 * v_credit_courses + 3 * v_coding_platforms + 1 * v_normal_courses)::numeric,
    10.0
  ));
  v_projects_raw := GREATEST(0.0, LEAST(
    (2 * v_mini_projects + 3 * v_main_projects)::numeric + v_other_sum,
    10.0
  ));
  v_activities_raw := GREATEST(0.0, LEAST(
    3.0 * v_leader_win + 2.5 * v_member_win + 2.5 * v_leader_place + 2.0 * v_member_place + 1.0 * v_participation + 1.0 * v_workshop,
    10.0
  ));

  v_att_score := v_att / 20.0;
  v_gpa_score := CASE WHEN v_gpa > v_prev_gpa THEN 5.0 WHEN v_gpa = v_prev_gpa THEN 3.0 ELSE 1.0 END;
  v_discipline_raw := GREATEST(0.0, LEAST(v_att_score + v_gpa_score, 10.0));

  v_academic_score := ROUND(v_academic_raw, 2);
  v_skills_score := ROUND(v_skills_raw, 2);
  v_projects_score := ROUND(v_projects_raw, 2);
  v_activities_score := ROUND(v_activities_raw, 2);
  v_discipline_score := ROUND(v_discipline_raw, 2);

  v_final_sgi := ROUND(
    GREATEST(0.00, LEAST(
      v_academic_raw * 0.40
      + v_skills_raw * 0.20
      + v_projects_raw * 0.10
      + v_activities_raw * 0.20
      + v_discipline_raw * 0.10,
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
      'weights', jsonb_build_object('academic', 0.40, 'skills', 0.20, 'projects', 0.10, 'activities', 0.20, 'discipline', 0.10),
      'verified_snapshot_hash', v_wf.verified_snapshot_hash,
      'final_ca_snapshot_hash', v_wf.final_ca_snapshot_hash,
      'reopened_count', v_wf.reopened_count,
      'cat1_avg', v_cat1_avg, 'cat2_avg', v_cat2_avg, 'cat3_avg', v_cat3_avg,
      'cat1_out_of_10', v_cat1_out_of_10, 'cat2_out_of_10', v_cat2_out_of_10, 'cat3_out_of_10', v_cat3_out_of_10,
      'ca_percent', v_ca_pct, 'gpa', v_gpa, 'prev_gpa', v_prev_gpa, 'cgpa', v_cgpa, 'attendance_pct', v_att,
      'credit_courses', v_credit_courses, 'coding_platforms', v_coding_platforms, 'normal_courses', v_normal_courses,
      'mini_projects', v_mini_projects, 'main_projects', v_main_projects, 'other_projects', v_normalized_other_projects,
      'leader_win', v_leader_win, 'member_win', v_member_win, 'leader_place', v_leader_place, 'member_place', v_member_place,
      'participation', v_participation, 'workshop', v_workshop,
      'academic_score', v_academic_score, 'skills_score', v_skills_score, 'projects_score', v_projects_score,
      'activities_score', v_activities_score, 'discipline_score', v_discipline_score,
      'final_sgi', v_final_sgi, 'sgi_grade', v_sgi_grade
    )::text
  );
  v_next_ver := v_wf.submission_version + 1;

  v_submitted_projects_payload := jsonb_build_object(
    'mini_projects', v_mini_projects,
    'main_projects', v_main_projects,
    'other_projects', v_normalized_other_projects,
    'proposed_projects_score', v_projects_score,
    'proposed_final_sgi', v_final_sgi,
    'submitted_by', v_wf.student_id,
    'submitted_at', NOW(),
    'submission_version', v_next_ver
  );

  -- Keep live student_academics scores NULL and projects_approval_status PENDING until Mentor manually approves
  INSERT INTO public.student_academics (
    student_id, roll_no, academic_year_label, semester_no,
    cat1_avg, cat2_avg, cat3_avg, ca_percent,
    prev_gpa, gpa, cgpa, attendance_pct,
    academic_score, skills_score, projects_score, activities_score, discipline_score,
    final_sgi, sgi_grade, rule_version, approval_status, is_current, invalidated_at, finalized_at, workflow_id,
    projects_approval_status, submitted_projects_payload, approved_projects_payload,
    projects_reviewed_by, projects_reviewed_at, projects_review_remarks, updated_at
  ) VALUES (
    v_wf.student_id, v_wf.roll_no, v_wf.academic_year_label, v_wf.semester_no,
    v_cat1_avg, v_cat2_avg, v_cat3_avg, v_ca_pct,
    v_prev_gpa, v_gpa, v_cgpa, v_att,
    NULL, NULL, NULL, NULL, NULL,
    NULL, 'PENDING', v_cfg.rule_version, 'PENDING', FALSE, NULL, NULL, v_wf.id,
    'PENDING', v_submitted_projects_payload, NULL,
    NULL, NULL, NULL, NOW()
  )
  ON CONFLICT (student_id, semester_no) DO UPDATE
  SET academic_year_label = EXCLUDED.academic_year_label,
      cat1_avg = EXCLUDED.cat1_avg, cat2_avg = EXCLUDED.cat2_avg, cat3_avg = EXCLUDED.cat3_avg,
      ca_percent = EXCLUDED.ca_percent, prev_gpa = EXCLUDED.prev_gpa, gpa = EXCLUDED.gpa, cgpa = EXCLUDED.cgpa,
      attendance_pct = EXCLUDED.attendance_pct,
      academic_score = NULL, skills_score = NULL,
      projects_score = NULL, activities_score = NULL,
      discipline_score = NULL, final_sgi = NULL,
      sgi_grade = 'PENDING', rule_version = EXCLUDED.rule_version,
      approval_status = 'PENDING', is_current = FALSE, invalidated_at = NULL, finalized_at = NULL,
      workflow_id = EXCLUDED.workflow_id,
      projects_approval_status = 'PENDING',
      submitted_projects_payload = EXCLUDED.submitted_projects_payload,
      approved_projects_payload = NULL,
      projects_reviewed_by = NULL,
      projects_reviewed_at = NULL,
      projects_review_remarks = NULL,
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
    v_wf.id, v_wf.student_id, v_wf.semester_no, 'SGI_CALCULATION',
    jsonb_build_object(
      'academic_score', v_academic_score, 'skills_score', v_skills_score,
      'projects_score', v_projects_score, 'activities_score', v_activities_score,
      'discipline_score', v_discipline_score, 'final_sgi', v_final_sgi, 'sgi_grade', v_sgi_grade,
      'rule_version', v_cfg.rule_version,
      'weights', jsonb_build_object('academic_weight', 0.40, 'skills_weight', 0.20, 'projects_weight', 0.10, 'activities_weight', 0.20, 'discipline_weight', 0.10),
      'inputs', jsonb_build_object(
        'cat1_avg', v_cat1_avg, 'cat2_avg', v_cat2_avg, 'cat3_avg', v_cat3_avg,
        'cat1_out_of_10', v_cat1_out_of_10, 'cat2_out_of_10', v_cat2_out_of_10, 'cat3_out_of_10', v_cat3_out_of_10,
        'ca_percent', v_ca_pct, 'prev_gpa', v_prev_gpa, 'gpa', v_gpa, 'cgpa', v_cgpa, 'attendance_pct', v_att,
        'credit_courses', v_credit_courses, 'coding_platforms', v_coding_platforms, 'normal_courses', v_normal_courses,
        'mini_projects', v_mini_projects, 'main_projects', v_main_projects, 'other_projects', v_normalized_other_projects,
        'leader_win', v_leader_win, 'member_win', v_member_win, 'leader_place', v_leader_place,
        'member_place', v_member_place, 'participation', v_participation, 'workshop', v_workshop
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
    'Final SGI & Projects Review Required',
    v_wf.roll_no || ' submitted Projects/Hackathons & Step 08 SGI Calculation (Proposed ' || v_final_sgi::text || '/10) for Semester ' || v_wf.semester_no::text || '.',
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
    'projects_approval_status', 'PENDING',
    'status', 'PENDING'
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Trusted Server-Side Academic Document Registration (CRIT-1)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.register_student_semester_document(uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;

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
     OR v_path !~ '^[0-9a-f-]{36}/academics/sem-[1-8]/[a-zA-Z0-9._-]+/(ca-mark-sheet|result-copy)/[0-9]{13}_[0-9a-f-]{12,36}\.(pdf|jpg|jpeg|png)$' THEN
    RAISE EXCEPTION 'Storage path does not match authorized student, semester, and document scope.';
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

-- Tighten sgi_attachments_auth_write so students cannot insert directly into /academics/ (any case) or traversal paths bypassing Edge validation
-- (while preserving OD/SAP/other attachments under sgi-attachments)
DROP POLICY IF EXISTS sgi_attachments_auth_write ON storage.objects;
CREATE POLICY sgi_attachments_auth_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-attachments'
    AND name !~ '(\.\.|%2e|%2f|%5c|\\)'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND LOWER(COALESCE((storage.foldername(name))[2], '')) <> 'academics'
        AND name !~* '/academics(/|$)'
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 3. Announcements Target Audience Authorization & Realtime RLS (CRIT-3)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_c record;
BEGIN
  FOR v_c IN
    SELECT conname
      FROM pg_catalog.pg_constraint
     WHERE conrelid = 'public.announcements'::regclass
       AND contype = 'c'
       AND pg_catalog.pg_get_constraintdef(oid) ILIKE '%target_role%'
  LOOP
    EXECUTE format('ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS %I', v_c.conname);
  END LOOP;

  ALTER TABLE public.announcements
    ADD CONSTRAINT chk_announcements_target_role
      CHECK (target_role IN ('All', 'Students', 'Mentors', 'Admins'));
END;
$$;

DROP POLICY IF EXISTS announcements_select ON public.announcements;
CREATE POLICY announcements_select ON public.announcements
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() IS NOT NULL
      AND author_id = auth.uid()
    )
    OR (
      public.current_sgi_role() IS NOT NULL
      AND status = 'PUBLISHED'
      AND (publish_at IS NULL OR publish_at <= NOW())
      AND (expires_at IS NULL OR expires_at >= NOW())
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = auth.uid()
           AND p.account_status = 'Active'
           AND (
             announcements.target_role = 'All'
             OR (announcements.target_role = 'Students' AND p.role = 'student')
             OR (announcements.target_role = 'Mentors' AND p.role = 'mentor')
             OR (announcements.target_role = 'Admins' AND p.role = 'admin')
           )
           AND (
             COALESCE(array_length(announcements.recipient_rolls, 1), 0) = 0
             OR UPPER(COALESCE(p.roll_no, p.identifier, '')) = ANY (
               SELECT UPPER(TRIM(x)) FROM unnest(announcements.recipient_rolls) AS x
             )
           )
           AND (
             COALESCE(array_length(announcements.target_departments, 1), 0) = 0
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_departments) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.department, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_departments) AS x
             )
           )
           AND (
             COALESCE(array_length(announcements.target_batches, 1), 0) = 0
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_batches) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.batch_no, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_batches) AS x
             )
           )
           AND (
             COALESCE(array_length(announcements.target_years, 1), 0) = 0
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_years) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.year_label, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_years) AS x
             )
           )
           AND (
             COALESCE(array_length(announcements.target_sections, 1), 0) = 0
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_sections) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR UPPER(COALESCE(p.section, '')) = ANY (
               SELECT UPPER(TRIM(x)) FROM unnest(announcements.target_sections) AS x
             )
           )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 4. Atomic Mentor Reassignment + Workflow/Request Synchronization (HIGH-1)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_reassign_student_mentor(
  p_actor_id uuid,
  p_student_id uuid,
  p_mentor_code text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
  v_clean_code text := TRIM(COALESCE(p_mentor_code, ''));
  v_clean_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
  v_open_wf_ids uuid[] := '{}'::uuid[];
  v_pending_req_ids uuid[] := '{}'::uuid[];
  v_open_leap_ids uuid[] := '{}'::uuid[];
  v_pending_leap_mod_ids uuid[] := '{}'::uuid[];
  v_wf_count integer := 0;
  v_req_count integer := 0;
  v_leap_app_count integer := 0;
  v_leap_mod_count integer := 0;
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );

  IF v_jwt_role = 'service_role' OR session_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    SELECT * INTO v_actor FROM public.profiles WHERE id = p_actor_id;
  ELSE
    SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  END IF;

  IF v_actor.id IS NULL OR v_actor.role <> 'admin' OR v_actor.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required to reassign student mentor.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id FOR UPDATE;
  IF v_student.id IS NULL OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Target student profile not found.';
  END IF;

  SELECT *
    INTO v_mentor
    FROM public.profiles
   WHERE UPPER(COALESCE(mentor_code, identifier)) = UPPER(v_clean_code)
     AND role = 'mentor'
     AND account_status = 'Active'
   FOR SHARE;
  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Invalid or inactive mentor code "%".', v_clean_code;
  END IF;

  UPDATE public.profiles
     SET assigned_mentor_id = v_mentor.id,
         assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_mentor.identifier),
         updated_at = NOW()
   WHERE id = v_student.id;

  -- Synchronize only OPEN (non-finalized) semester workflows; preserve completed historical workflows
  WITH locked_open_wf AS (
    SELECT id
      FROM public.student_semester_workflows
     WHERE student_id = v_student.id
       AND workflow_status <> 'FINALIZED'
     FOR UPDATE
  ), updated_wf AS (
    UPDATE public.student_semester_workflows wf
       SET assigned_mentor_id = v_mentor.id,
           assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_mentor.identifier),
           updated_at = NOW()
      FROM locked_open_wf
     WHERE wf.id = locked_open_wf.id
    RETURNING wf.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_open_wf_ids, v_wf_count
    FROM updated_wf;

  -- Synchronize pending requests belonging to those open workflows; preserve decided history
  WITH locked_pending_req AS (
    SELECT r.id
      FROM public.academic_approval_requests r
     WHERE r.workflow_id = ANY(v_open_wf_ids)
       AND r.status = 'PENDING'
     FOR UPDATE
  ), updated_req AS (
    UPDATE public.academic_approval_requests req
       SET assigned_mentor_id = v_mentor.id,
           updated_at = NOW()
      FROM locked_pending_req
     WHERE req.id = locked_pending_req.id
    RETURNING req.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_pending_req_ids, v_req_count
    FROM updated_req;

  -- Synchronize open/pending LEAP applications & pending modification requests; preserve completed approvals
  PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
  WITH locked_open_leap AS (
    SELECT a.id
      FROM public.leap_applications a
     WHERE a.student_id = v_student.id
       AND (
         a.enrollment_decision IN ('NOT_SUBMITTED', 'PENDING')
         OR a.lifecycle_state IN ('DRAFT', 'SUBMITTED', 'MODIFICATION_REQUESTED')
         OR a.is_locked = FALSE
       )
     FOR UPDATE
  ), updated_leap AS (
    UPDATE public.leap_applications a
       SET mentor_id = v_mentor.id,
           updated_at = NOW()
      FROM locked_open_leap
     WHERE a.id = locked_open_leap.id
    RETURNING a.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_open_leap_ids, v_leap_app_count
    FROM updated_leap;

  WITH locked_pending_leap_mod AS (
    SELECT m.id
      FROM public.leap_application_modification_requests m
     WHERE m.student_id = v_student.id
       AND m.decision = 'PENDING'
     FOR UPDATE
  ), updated_leap_mod AS (
    UPDATE public.leap_application_modification_requests m
       SET mentor_id = v_mentor.id
      FROM locked_pending_leap_mod
     WHERE m.id = locked_pending_leap_mod.id
    RETURNING m.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_pending_leap_mod_ids, v_leap_mod_count
    FROM updated_leap_mod;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_actor.id,
    v_actor.identifier,
    'admin',
    'MENTOR_REASSIGNED',
    'profile',
    v_student.identifier,
    COALESCE(v_clean_reason, 'Mentor reassignment'),
    jsonb_build_object(
      'assigned_mentor_id', v_student.assigned_mentor_id,
      'assigned_mentor_code', v_student.assigned_mentor_code
    ),
    jsonb_build_object(
      'assigned_mentor_id', v_mentor.id,
      'assigned_mentor_code', COALESCE(v_mentor.mentor_code, v_mentor.identifier),
      'synced_open_workflows_count', v_wf_count,
      'synced_pending_requests_count', v_req_count,
      'synced_open_leap_apps_count', v_leap_app_count,
      'synced_pending_leap_mods_count', v_leap_mod_count,
      'synced_workflow_ids', v_open_wf_ids,
      'synced_request_ids', v_pending_req_ids,
      'synced_leap_application_ids', v_open_leap_ids,
      'synced_leap_mod_request_ids', v_pending_leap_mod_ids
    )
  );

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;

  RETURN jsonb_build_object(
    'user', to_jsonb(v_student),
    'synced_workflows', v_wf_count,
    'synced_requests', v_req_count,
    'synced_leap_applications', v_leap_app_count,
    'synced_leap_modification_requests', v_leap_mod_count
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Atomic Admin Rule Publishing & Governance Catalog RPCs + Workflow Fixes
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_publish_sgi_rule_version(
  p_cat1_max integer,
  p_cat2_max integer,
  p_cat3_max integer,
  p_ca_max integer,
  p_att_warning numeric,
  p_att_excellent numeric,
  p_notes text
)
RETURNS public.sgi_rule_versions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_prev public.sgi_rule_versions%ROWTYPE;
  v_next_ver integer;
  v_created public.sgi_rule_versions%ROWTYPE;
  v_notes text := TRIM(COALESCE(p_notes, ''));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF p_cat1_max IS NULL OR p_cat2_max IS NULL OR p_cat3_max IS NULL OR p_ca_max IS NULL
     OR LEAST(p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max) <= 0 THEN
    RAISE EXCEPTION 'CAT and CA maximum marks must be strictly positive.';
  END IF;
  IF p_att_warning IS NULL OR p_att_excellent IS NULL
     OR p_att_warning < 0 OR p_att_warning >= p_att_excellent OR p_att_excellent > 100 THEN
    RAISE EXCEPTION 'Attendance thresholds must satisfy 0 <= warning < excellent <= 100.';
  END IF;
  IF LENGTH(v_notes) < 3 THEN
    RAISE EXCEPTION 'Governance version note (minimum 3 chars) is required.';
  END IF;

  PERFORM id FROM public.sgi_rule_versions FOR UPDATE;
  SELECT * INTO v_prev FROM public.sgi_rule_versions WHERE is_active = TRUE LIMIT 1;
  SELECT COALESCE(MAX(version_number), 0) + 1 INTO v_next_ver FROM public.sgi_rule_versions;

  UPDATE public.sgi_rule_versions SET is_active = FALSE WHERE is_active = TRUE;

  INSERT INTO public.sgi_rule_versions (
    version_number, academic_weight, skills_weight, projects_weight, activities_weight, discipline_weight,
    cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks,
    attendance_warning_pct, attendance_excellent_pct, projects_enabled,
    notes, updated_by, is_active
  ) VALUES (
    v_next_ver, 0.40, 0.20, 0.10, 0.20, 0.10,
    p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max,
    p_att_warning, p_att_excellent, TRUE,
    v_notes, v_admin.identifier, TRUE
  )
  RETURNING * INTO v_created;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_admin.id, v_admin.identifier, 'admin', 'SGI_RULE_VERSION_PUBLISHED', 'SGI_RULE', 'v' || v_next_ver::text, v_notes,
    CASE WHEN v_prev.id IS NOT NULL THEN jsonb_build_object('version_number', v_prev.version_number, 'cat_max', jsonb_build_array(v_prev.cat1_max_marks, v_prev.cat2_max_marks, v_prev.cat3_max_marks, v_prev.ca_max_marks)) ELSE NULL END,
    jsonb_build_object('version_number', v_next_ver, 'weights', '40/20/10/20/10', 'cat_max', jsonb_build_array(p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max))
  );

  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_system_setting(
  p_setting_key text,
  p_category text,
  p_setting_value jsonb,
  p_reason text DEFAULT NULL
)
RETURNS public.system_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_prev public.system_settings%ROWTYPE;
  v_saved public.system_settings%ROWTYPE;
  v_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF NULLIF(TRIM(COALESCE(p_setting_key, '')), '') IS NULL THEN
    RAISE EXCEPTION 'setting_key is required.';
  END IF;
  IF p_setting_value IS NULL THEN
    RAISE EXCEPTION 'setting_value cannot be NULL.';
  END IF;

  SELECT * INTO v_prev FROM public.system_settings WHERE setting_key = TRIM(p_setting_key) FOR UPDATE;

  INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by, updated_at)
  VALUES (TRIM(p_setting_key), COALESCE(NULLIF(TRIM(p_category), ''), 'governance'), p_setting_value, v_admin.identifier, NOW())
  ON CONFLICT (setting_key) DO UPDATE
  SET category = EXCLUDED.category,
      setting_value = EXCLUDED.setting_value,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_admin.id, v_admin.identifier, 'admin', 'SYSTEM_SETTINGS_UPDATED', 'SYSTEM_SETTINGS', p_setting_key,
    COALESCE(v_reason, 'Updated system governance configuration'),
    CASE WHEN v_prev.setting_key IS NOT NULL THEN v_prev.setting_value ELSE NULL END,
    p_setting_value
  );

  RETURN v_saved;
END;
$$;

-- Harden decide_academic_approval: deduplicate batch vs 'ALL' subjects, promote Mentor-approved projects & SGI only on APPROVE, clear stale SGI scores on REJECT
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
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_remarks text := TRIM(COALESCE(p_remarks, ''));
  v_live_verif_hash text;
  v_live_ca_hash text;
  v_del_ids uuid[];
  v_add_ids uuid[];
  v_del_len integer := 0;
  v_add_len integer := 0;
  v_matched integer := 0;
  v_pending_add_count integer := 0;
  v_conflict_count integer := 0;
  v_invalid_ca integer := 0;
  v_pending_credit_changes integer := 0;
  v_inputs jsonb;
  v_cfg record;
  v_payload_rule_ver integer;
  v_gpa numeric(4,2);
  v_prev_gpa numeric(4,2);
  v_cgpa numeric(4,2);
  v_att numeric(5,2);
  v_credit_courses integer;
  v_coding_platforms integer;
  v_normal_courses integer;
  v_approved_mini integer := 0;
  v_approved_main integer := 0;
  v_approved_other jsonb := '[]'::jsonb;
  v_normalized_other jsonb := '[]'::jsonb;
  v_other_item jsonb;
  v_other_name text;
  v_other_count numeric;
  v_other_points numeric;
  v_other_sum numeric := 0;
  v_leader_win integer;
  v_member_win integer;
  v_leader_place integer;
  v_member_place integer;
  v_participation integer;
  v_workshop integer;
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
  v_recomputed_sgi_hash text;
  v_approved_projects_payload jsonb := NULL;
  v_audit_payload jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF v_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'Decision must be APPROVE or REJECT.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_req FROM public.academic_approval_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN RAISE EXCEPTION 'Academic approval request not found.'; END IF;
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

      -- Batch-specific curriculum cleanly overrides 'ALL' for the same code (no uq_ssr_workflow_active_code crash)
      INSERT INTO public.student_subject_records (
        workflow_id, student_id, semester_no, subject_id,
        code, full_name, short_name, subject_type, credits,
        category, is_internal, credit_status, is_historical_legacy
      )
      SELECT DISTINCT ON (UPPER(TRIM(subj.code)))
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
        AND (UPPER(subj.batch_no) = UPPER(v_wf.batch_no) OR UPPER(subj.batch_no) = 'ALL')
      ORDER BY
        UPPER(TRIM(subj.code)),
        CASE WHEN UPPER(subj.batch_no) = UPPER(v_wf.batch_no) THEN 0 ELSE 1 END,
        subj.id;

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
    v_del_ids := ARRAY(SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'deletion_ids', '[]'::jsonb)) AS elem);
    v_add_ids := ARRAY(SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'addition_ids', '[]'::jsonb)) AS elem);
    v_del_len := cardinality(COALESCE(v_del_ids, '{}'::uuid[]));
    v_add_len := cardinality(COALESCE(v_add_ids, '{}'::uuid[]));

    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
        RAISE EXCEPTION 'Cannot approve Credit Subjects before CAT 1-3 are submitted and locked.';
      END IF;
      IF v_del_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_del_ids) AND credit_status = 'PENDING_DELETION' FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_del_len THEN RAISE EXCEPTION 'Credit subject approval aborted: pending deletion record mismatch.'; END IF;
        UPDATE public.student_subject_records SET credit_status = 'REMOVED', updated_at = NOW()
         WHERE workflow_id = v_wf.id AND id = ANY(v_del_ids) AND credit_status = 'PENDING_DELETION';
      END IF;

      SELECT COUNT(*)::integer INTO v_pending_add_count FROM public.student_subject_records
       WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_ADDITION';
      IF v_pending_add_count <> v_add_len THEN
        RAISE EXCEPTION 'Credit subject approval aborted: pending addition count mismatch.';
      END IF;
      IF v_add_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_add_ids) AND credit_status = 'PENDING_ADDITION' FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_add_len THEN RAISE EXCEPTION 'Credit subject approval aborted: addition IDs missing or stale.'; END IF;
        SELECT COUNT(*)::integer INTO v_conflict_count
          FROM public.student_subject_records pending_row
          JOIN public.student_subject_records active_row
            ON active_row.workflow_id = pending_row.workflow_id
           AND UPPER(active_row.code) = UPPER(pending_row.code)
           AND active_row.credit_status = 'ACTIVE'
         WHERE pending_row.workflow_id = v_wf.id AND pending_row.id = ANY(v_add_ids);
        IF v_conflict_count > 0 THEN RAISE EXCEPTION 'Credit subject approval aborted: active subject code conflict.'; END IF;

        UPDATE public.student_subject_records SET credit_status = 'ACTIVE', updated_at = NOW()
         WHERE workflow_id = v_wf.id AND id = ANY(v_add_ids) AND credit_status = 'PENDING_ADDITION';
      END IF;

      UPDATE public.student_semester_workflows
         SET credit_subjects_submitted = TRUE, credit_subjects_approved = TRUE,
             verification_submitted = FALSE, verification_approved = FALSE,
             final_ca_submitted = FALSE, final_ca_approved = FALSE,
             sgi_submitted = FALSE, sgi_approved = FALSE,
             verified_snapshot_hash = NULL, final_ca_snapshot_hash = NULL, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      DELETE FROM public.student_subject_records WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_ADDITION';
      UPDATE public.student_subject_records SET credit_status = 'ACTIVE', updated_at = NOW()
       WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_DELETION';
      UPDATE public.student_semester_workflows
         SET credit_subjects_submitted = FALSE, credit_subjects_approved = FALSE,
             verification_submitted = FALSE, verification_approved = FALSE,
             final_ca_submitted = FALSE, final_ca_approved = FALSE,
             sgi_submitted = FALSE, sgi_approved = FALSE,
             verified_snapshot_hash = NULL, final_ca_snapshot_hash = NULL, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'VERIFICATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT v_wf.credit_subjects_approved THEN RAISE EXCEPTION 'Cannot approve Verification before Credit Subjects.'; END IF;
      SELECT COUNT(*)::integer INTO v_pending_credit_changes FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id AND s.credit_status IN ('PENDING_ADDITION', 'PENDING_DELETION');
      IF v_pending_credit_changes > 0 THEN RAISE EXCEPTION 'Cannot approve Verification while credit changes remain undecided.'; END IF;

      v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
      IF v_live_verif_hash IS DISTINCT FROM (v_req.payload->>'snapshot_hash') THEN
        RAISE EXCEPTION 'Stale Verification snapshot detected. Student must resubmit Verification.';
      END IF;

      UPDATE public.student_semester_workflows
         SET verification_submitted = TRUE, verification_approved = TRUE,
             verified_snapshot_hash = v_live_verif_hash,
             final_ca_submitted = FALSE, final_ca_approved = FALSE,
             sgi_submitted = FALSE, sgi_approved = FALSE,
             final_ca_snapshot_hash = NULL, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET verification_submitted = FALSE, verification_approved = FALSE, verified_snapshot_hash = NULL,
             final_ca_submitted = FALSE, final_ca_approved = FALSE, final_ca_snapshot_hash = NULL,
             sgi_submitted = FALSE, sgi_approved = FALSE, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'FINAL_CA_GRADES' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT v_wf.verification_approved THEN RAISE EXCEPTION 'Cannot approve Final CA before Verification.'; END IF;
      v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
      IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Verification snapshot is stale. Re-verify before approving Final CA.';
      END IF;

      SELECT COUNT(*)::integer INTO v_invalid_ca FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id AND s.credit_status = 'ACTIVE' AND (s.final_ca_marks IS NULL OR s.grade IS NULL);
      IF v_invalid_ca > 0 THEN RAISE EXCEPTION 'Cannot approve Final CA with missing subject marks or grades.'; END IF;

      v_live_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
      IF v_live_ca_hash IS DISTINCT FROM (v_req.payload->>'ca_snapshot_hash') THEN
        RAISE EXCEPTION 'Stale Final CA snapshot detected. Student must resubmit Final CA.';
      END IF;

      UPDATE public.student_semester_workflows
         SET final_ca_submitted = TRUE, final_ca_approved = TRUE, final_ca_snapshot_hash = v_live_ca_hash,
             sgi_submitted = FALSE, sgi_approved = FALSE, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET final_ca_submitted = FALSE, final_ca_approved = FALSE, final_ca_snapshot_hash = NULL,
             sgi_submitted = FALSE, sgi_approved = FALSE, sgi_snapshot_hash = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.verification_approved AND v_wf.final_ca_approved) THEN
        RAISE EXCEPTION 'Cannot approve SGI Calculation before Verification and Final CA.';
      END IF;

      v_live_verif_hash := public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash';
      IF v_wf.verified_snapshot_hash IS NULL OR v_live_verif_hash IS DISTINCT FROM v_wf.verified_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Verification snapshot is stale.';
      END IF;
      v_live_ca_hash := public.compute_workflow_final_ca_hash(v_wf);
      IF v_wf.final_ca_snapshot_hash IS NULL OR v_live_ca_hash IS DISTINCT FROM v_wf.final_ca_snapshot_hash THEN
        RAISE EXCEPTION 'Upstream Final CA snapshot is stale.';
      END IF;

      SELECT * INTO v_acad FROM public.student_academics sa
       WHERE sa.student_id = v_wf.student_id AND sa.semester_no = v_wf.semester_no FOR UPDATE;
      IF v_acad.id IS NULL OR v_acad.approval_status <> 'PENDING'
         OR v_wf.sgi_snapshot_hash IS NULL OR v_wf.sgi_snapshot_hash IS DISTINCT FROM (v_req.payload->>'sgi_snapshot_hash') THEN
        RAISE EXCEPTION 'Stale or missing pending SGI & Projects submission snapshot.';
      END IF;

      v_inputs := COALESCE(v_req.payload->'inputs', '{}'::jsonb);
      IF (v_inputs -> 'mini_projects') IS NULL OR jsonb_typeof(v_inputs -> 'mini_projects') = 'null'
         OR (v_inputs -> 'main_projects') IS NULL OR jsonb_typeof(v_inputs -> 'main_projects') = 'null' THEN
        RAISE EXCEPTION 'Missing student project contribution values in approval payload.';
      END IF;

      SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);
      v_payload_rule_ver := FLOOR(public.parse_safe_json_numeric(v_req.payload, 'rule_version', 'Rule version'))::integer;
      IF v_payload_rule_ver IS DISTINCT FROM v_cfg.rule_version THEN
        RAISE EXCEPTION 'Stale SGI calculation: payload rule_version (%) does not match workflow rule_version (%).', v_payload_rule_ver, v_cfg.rule_version;
      END IF;

      v_gpa := public.require_valid_sgi_metric(public.parse_safe_json_numeric(v_inputs, 'gpa', 'GPA'), 0, 10, 'gpa');
      v_prev_gpa := public.require_valid_sgi_metric(public.parse_safe_json_numeric(v_inputs, 'prev_gpa', 'Previous GPA'), 0, 10, 'prev_gpa');
      v_cgpa := public.require_valid_sgi_metric(public.parse_safe_json_numeric(v_inputs, 'cgpa', 'CGPA'), 0, 10, 'cgpa');
      v_att := public.require_valid_sgi_metric(public.parse_safe_json_numeric(v_inputs, 'attendance_pct', 'Attendance %'), 0, 100, 'attendance_pct');

      v_credit_courses := FLOOR(public.parse_safe_json_numeric(v_inputs, 'credit_courses', 'Credit courses'))::integer;
      v_coding_platforms := FLOOR(public.parse_safe_json_numeric(v_inputs, 'coding_platforms', 'Coding platforms'))::integer;
      v_normal_courses := FLOOR(public.parse_safe_json_numeric(v_inputs, 'normal_courses', 'Normal courses'))::integer;
      v_approved_mini := FLOOR(public.parse_safe_json_numeric(v_inputs, 'mini_projects', 'Mini Projects'))::integer;
      v_approved_main := FLOOR(public.parse_safe_json_numeric(v_inputs, 'main_projects', 'Main Projects'))::integer;
      v_leader_win := FLOOR(public.parse_safe_json_numeric(v_inputs, 'leader_win', 'Leader win'))::integer;
      v_member_win := FLOOR(public.parse_safe_json_numeric(v_inputs, 'member_win', 'Member win'))::integer;
      v_leader_place := FLOOR(public.parse_safe_json_numeric(v_inputs, 'leader_place', 'Leader place'))::integer;
      v_member_place := FLOOR(public.parse_safe_json_numeric(v_inputs, 'member_place', 'Member place'))::integer;
      v_participation := FLOOR(public.parse_safe_json_numeric(v_inputs, 'participation', 'Participation'))::integer;
      v_workshop := FLOOR(public.parse_safe_json_numeric(v_inputs, 'workshop', 'Workshop'))::integer;

      IF LEAST(
           v_credit_courses, v_coding_platforms, v_normal_courses,
           v_approved_mini, v_approved_main,
           v_leader_win, v_member_win, v_leader_place, v_member_place,
           v_participation, v_workshop
         ) < 0 THEN
        RAISE EXCEPTION 'Invalid negative skill, project, or activity counts in approval payload.';
      END IF;

      v_approved_other := COALESCE(v_inputs->'other_projects', '[]'::jsonb);
      IF jsonb_typeof(v_approved_other) <> 'array' OR jsonb_array_length(v_approved_other) > 20 THEN
        RAISE EXCEPTION 'Invalid student custom project entries in approval payload.';
      END IF;

      FOR v_other_item IN SELECT value FROM jsonb_array_elements(v_approved_other)
      LOOP
        IF jsonb_typeof(v_other_item) <> 'object' THEN
          RAISE EXCEPTION 'Every custom project entry in approval payload must be a JSON object.';
        END IF;
        v_other_name := TRIM(COALESCE(v_other_item->>'name', ''));
        v_other_count := public.parse_safe_json_numeric(v_other_item, 'count', 'Custom project count');
        v_other_points := public.parse_safe_json_numeric(v_other_item, 'points', 'Custom project points');
        IF v_other_count < 0 OR v_other_points < 0 THEN
          RAISE EXCEPTION 'Custom project count and points must be non-negative.';
        END IF;
        IF v_other_name <> '' THEN
          v_other_sum := v_other_sum + (v_other_count * v_other_points);
          v_normalized_other := v_normalized_other || jsonb_build_array(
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
      INTO v_normalized_other
      FROM jsonb_array_elements(v_normalized_other) AS item;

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
        0.15 * v_cat1_out_of_10 + 0.15 * v_cat2_out_of_10 + 0.20 * v_cat3_out_of_10 + 0.25 * v_gpa + 0.25 * v_cgpa,
        10.0
      ));
      v_skills_raw := GREATEST(0.0, LEAST(
        (3 * v_credit_courses + 3 * v_coding_platforms + 1 * v_normal_courses)::numeric,
        10.0
      ));
      v_projects_raw := GREATEST(0.0, LEAST(
        (2 * v_approved_mini + 3 * v_approved_main)::numeric + v_other_sum,
        10.0
      ));
      v_activities_raw := GREATEST(0.0, LEAST(
        3.0 * v_leader_win + 2.5 * v_member_win + 2.5 * v_leader_place + 2.0 * v_member_place + 1.0 * v_participation + 1.0 * v_workshop,
        10.0
      ));
      v_att_score := v_att / 20.0;
      v_gpa_score := CASE WHEN v_gpa > v_prev_gpa THEN 5.0 WHEN v_gpa = v_prev_gpa THEN 3.0 ELSE 1.0 END;
      v_discipline_raw := GREATEST(0.0, LEAST(v_att_score + v_gpa_score, 10.0));

      v_academic_score := ROUND(v_academic_raw, 2);
      v_skills_score := ROUND(v_skills_raw, 2);
      v_projects_score := ROUND(v_projects_raw, 2);
      v_activities_score := ROUND(v_activities_raw, 2);
      v_discipline_score := ROUND(v_discipline_raw, 2);
      v_final_sgi := ROUND(
        GREATEST(0.00, LEAST(
          v_academic_raw * 0.40
          + v_skills_raw * 0.20
          + v_projects_raw * 0.10
          + v_activities_raw * 0.20
          + v_discipline_raw * 0.10,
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

      v_recomputed_sgi_hash := md5(
        jsonb_build_object(
          'rule_version', v_cfg.rule_version,
          'weights', jsonb_build_object('academic', 0.40, 'skills', 0.20, 'projects', 0.10, 'activities', 0.20, 'discipline', 0.10),
          'verified_snapshot_hash', v_wf.verified_snapshot_hash,
          'final_ca_snapshot_hash', v_wf.final_ca_snapshot_hash,
          'reopened_count', v_wf.reopened_count,
          'cat1_avg', v_cat1_avg, 'cat2_avg', v_cat2_avg, 'cat3_avg', v_cat3_avg,
          'cat1_out_of_10', v_cat1_out_of_10, 'cat2_out_of_10', v_cat2_out_of_10, 'cat3_out_of_10', v_cat3_out_of_10,
          'ca_percent', v_ca_pct, 'gpa', v_gpa, 'prev_gpa', v_prev_gpa, 'cgpa', v_cgpa, 'attendance_pct', v_att,
          'credit_courses', v_credit_courses, 'coding_platforms', v_coding_platforms, 'normal_courses', v_normal_courses,
          'mini_projects', v_approved_mini, 'main_projects', v_approved_main, 'other_projects', v_normalized_other,
          'leader_win', v_leader_win, 'member_win', v_member_win, 'leader_place', v_leader_place, 'member_place', v_member_place,
          'participation', v_participation, 'workshop', v_workshop,
          'academic_score', v_academic_score, 'skills_score', v_skills_score, 'projects_score', v_projects_score,
          'activities_score', v_activities_score, 'discipline_score', v_discipline_score,
          'final_sgi', v_final_sgi, 'sgi_grade', v_sgi_grade
        )::text
      );
      IF v_recomputed_sgi_hash IS DISTINCT FROM v_wf.sgi_snapshot_hash
         OR v_recomputed_sgi_hash IS DISTINCT FROM (v_req.payload->>'sgi_snapshot_hash') THEN
        RAISE EXCEPTION 'Stale or mismatched SGI calculation snapshot detected. Student must recalculate and resubmit SGI.';
      END IF;

      v_approved_projects_payload := jsonb_build_object(
        'mini_projects', v_approved_mini,
        'main_projects', v_approved_main,
        'other_projects', v_normalized_other,
        'projects_score', v_projects_score,
        'approved_by', v_caller.id,
        'approved_at', NOW(),
        'decision_remarks', NULLIF(v_remarks, ''),
        'request_id', v_req.id
      );

      UPDATE public.student_academics
         SET academic_score = v_academic_score,
             skills_score = v_skills_score,
             projects_score = v_projects_score,
             activities_score = v_activities_score,
             discipline_score = v_discipline_score,
             final_sgi = v_final_sgi,
             sgi_grade = v_sgi_grade,
             approval_status = 'VERIFIED',
             is_current = TRUE,
             invalidated_at = NULL,
             finalized_at = NOW(),
             projects_approval_status = 'APPROVED',
             approved_projects_payload = v_approved_projects_payload,
             projects_reviewed_by = v_caller.id,
             projects_reviewed_at = NOW(),
             projects_review_remarks = NULLIF(v_remarks, ''),
             updated_at = NOW()
       WHERE student_id = v_wf.student_id AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_approved = TRUE, workflow_status = 'FINALIZED', finalized_at = NOW(), updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      -- Rejecting SGI & Projects clears pending scores and prevents unapproved project entries from appearing as finalized
      UPDATE public.student_academics
         SET approval_status = 'REJECTED',
             is_current = FALSE,
             invalidated_at = NOW(),
             finalized_at = NULL,
             academic_score = NULL,
             skills_score = NULL,
             projects_score = NULL,
             activities_score = NULL,
             discipline_score = NULL,
             final_sgi = NULL,
             sgi_grade = 'REJECTED',
             projects_approval_status = 'REJECTED',
             approved_projects_payload = NULL,
             projects_reviewed_by = v_caller.id,
             projects_reviewed_at = NOW(),
             projects_review_remarks = NULLIF(v_remarks, ''),
             updated_at = NOW()
       WHERE student_id = v_wf.student_id AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_submitted = FALSE, sgi_approved = FALSE, sgi_snapshot_hash = NULL, updated_at = NOW()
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

  v_audit_payload := jsonb_build_object('workflow_id', v_wf.id, 'decision', v_decision);
  IF v_req.approval_type = 'SGI_CALCULATION' THEN
    v_audit_payload := v_audit_payload || jsonb_build_object(
      'projects_approval_status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
      'projects_payload', CASE WHEN v_decision = 'APPROVE' THEN v_approved_projects_payload ELSE COALESCE(v_req.payload->'inputs', '{}'::jsonb) END,
      'reviewed_at', NOW()
    );
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ACADEMIC_' || v_req.approval_type || '_' || v_decision,
    'ACADEMIC_APPROVAL', v_req.id::text, NULLIF(v_remarks, ''),
    v_audit_payload
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id, 'student', 'ACADEMIC_APPROVAL', v_req.id::text,
    'acad-dec:' || v_req.id::text,
    CASE WHEN v_decision = 'APPROVE' THEN REPLACE(v_req.approval_type, '_', ' ') || ' Approved'
         ELSE REPLACE(v_req.approval_type, '_', ' ') || ' Returned' END,
    CASE WHEN v_decision = 'APPROVE'
         THEN 'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' was approved by ' || v_caller.name || '.'
         ELSE 'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' was returned. Remarks: ' || v_remarks END,
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object('request_id', v_req.id, 'status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END, 'workflow_id', v_wf.id);
END;
$$;

-- Update withdraw_academic_approval: keep withdrawn pending scores NULL (never 0) and mark projects_approval_status WITHDRAWN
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
  v_clean_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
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
         reviewer_remarks = v_clean_reason,
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id;

  IF v_req.approval_type = 'SEMESTER_REGISTRATION' THEN
    UPDATE public.student_semester_workflows
       SET workflow_status = 'REJECTED',
           registration_approved = FALSE,
           registration_rejected_reason = COALESCE(v_clean_reason, 'Withdrawn by student'),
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
           academic_score = NULL,
           skills_score = NULL,
           projects_score = NULL,
           activities_score = NULL,
           discipline_score = NULL,
           final_sgi = NULL,
           sgi_grade = 'WITHDRAWN',
           projects_approval_status = 'WITHDRAWN',
           approved_projects_payload = NULL,
           projects_reviewed_by = NULL,
           projects_reviewed_at = NULL,
           projects_review_remarks = v_clean_reason,
           updated_at = NOW()
     WHERE student_id = v_wf.student_id
       AND semester_no = v_wf.semester_no
       AND approval_status = 'PENDING';
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    auth.uid(), v_wf.roll_no, 'student',
    'ACADEMIC_' || v_req.approval_type || '_WITHDRAWN',
    'ACADEMIC_APPROVAL', v_req.id::text, v_clean_reason,
    jsonb_build_object('workflow_id', v_wf.id)
  );

  RETURN jsonb_build_object('request_id', v_req.id, 'status', 'WITHDRAWN', 'workflow_id', v_wf.id);
END;
$$;

-- Reopen fix: prevent consecutive synthetic 0.00 INVALIDATED historical snapshots when already invalidated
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
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  IF v_step NOT IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES', 'SGI_CALCULATION') THEN
    RAISE EXCEPTION 'Invalid reopen step "%".', v_step;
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
        'subject_record_id', s.id, 'code', s.code, 'category', s.category, 'credit_status', s.credit_status,
        'cat1_state', s.cat1_state, 'cat1_marks', s.cat1_marks,
        'cat2_state', s.cat2_state, 'cat2_marks', s.cat2_marks,
        'cat3_state', s.cat3_state, 'cat3_marks', s.cat3_marks,
        'final_ca_marks', s.final_ca_marks, 'grade', s.grade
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
       SET credit_status = 'REMOVED', final_ca_marks = NULL, grade = NULL, updated_at = NOW()
     WHERE workflow_id = v_wf.id AND category = 'CREDIT_ADDITION' AND credit_status IN ('ACTIVE', 'PENDING_ADDITION');

    UPDATE public.student_subject_records
       SET credit_status = 'ACTIVE', updated_at = NOW()
     WHERE workflow_id = v_wf.id AND category = 'CORE' AND credit_status IN ('REMOVED', 'PENDING_DELETION');
  END IF;

  UPDATE public.student_subject_records
     SET cat1_state = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat1_state END,
         cat1_marks = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat1_marks END,
         cat2_state = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat2_state END,
         cat2_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat2_marks END,
         cat3_state = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS') AND is_internal THEN 'not_published' ELSE cat3_state END,
         cat3_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS') AND is_internal THEN NULL ELSE cat3_marks END,
         final_ca_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE final_ca_marks END,
         grade = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE grade END,
         updated_at = NOW()
   WHERE workflow_id = v_wf.id AND credit_status = 'ACTIVE';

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

  IF v_step <> 'SGI_CALCULATION' THEN
    UPDATE public.student_semester_documents
       SET is_current = FALSE, status = 'ARCHIVED', archived_at = COALESCE(archived_at, NOW()), updated_at = NOW()
     WHERE workflow_id = v_wf.id AND is_current = TRUE;
  END IF;

  SELECT *
    INTO v_prev_acad
    FROM public.student_academics sa
   WHERE sa.student_id = v_wf.student_id AND sa.semester_no = v_wf.semester_no
   FOR UPDATE;

  IF v_prev_acad.id IS NOT NULL THEN
    -- Only archive a verified finalized academic snapshot (preserving historical approved project contributions)
    IF v_prev_acad.approval_status = 'VERIFIED'
       AND v_prev_acad.sgi_grade NOT IN ('INVALIDATED', 'WITHDRAWN', 'REJECTED', 'PENDING') THEN
      v_acad_hist_entry := jsonb_build_object(
        'archived_at', NOW(), 'reopened_step', v_step, 'reopened_count', v_next_reopen, 'reason', v_reason,
        'approval_status', v_prev_acad.approval_status, 'finalized_at', v_prev_acad.finalized_at,
        'rule_version', v_prev_acad.rule_version,
        'cat1_avg', v_prev_acad.cat1_avg, 'cat2_avg', v_prev_acad.cat2_avg, 'cat3_avg', v_prev_acad.cat3_avg,
        'ca_percent', v_prev_acad.ca_percent, 'prev_gpa', v_prev_acad.prev_gpa,
        'gpa', v_prev_acad.gpa, 'cgpa', v_prev_acad.cgpa, 'attendance_pct', v_prev_acad.attendance_pct,
        'academic_score', v_prev_acad.academic_score, 'skills_score', v_prev_acad.skills_score,
        'projects_score', v_prev_acad.projects_score, 'activities_score', v_prev_acad.activities_score,
        'discipline_score', v_prev_acad.discipline_score, 'final_sgi', v_prev_acad.final_sgi,
        'sgi_grade', v_prev_acad.sgi_grade,
        'projects_approval_status', v_prev_acad.projects_approval_status,
        'approved_projects_payload', v_prev_acad.approved_projects_payload,
        'projects_reviewed_by', v_prev_acad.projects_reviewed_by,
        'projects_reviewed_at', v_prev_acad.projects_reviewed_at,
        'projects_review_remarks', v_prev_acad.projects_review_remarks
      );
    END IF;

    UPDATE public.student_academics
       SET approval_status = 'REJECTED',
           is_current = FALSE,
           invalidated_at = COALESCE(invalidated_at, NOW()),
           finalized_at = NULL,
           historical_snapshots = CASE
             WHEN v_acad_hist_entry IS NOT NULL
             THEN COALESCE(historical_snapshots, '[]'::jsonb) || jsonb_build_array(v_acad_hist_entry)
             ELSE historical_snapshots
           END,
           cat1_avg = CASE WHEN v_step IN ('CAT1', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat1_avg END,
           cat2_avg = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat2_avg END,
           cat3_avg = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS') THEN NULL ELSE cat3_avg END,
           ca_percent = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE ca_percent END,
           academic_score = NULL, skills_score = NULL, projects_score = NULL, activities_score = NULL, discipline_score = NULL,
           final_sgi = NULL, sgi_grade = 'INVALIDATED',
           projects_approval_status = 'INVALIDATED',
           approved_projects_payload = NULL,
           updated_at = NOW()
     WHERE id = v_prev_acad.id;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'REOPEN_SEMESTER_WORKFLOW', 'SEMESTER_WORKFLOW', v_wf.id::text, v_reason,
    jsonb_build_object('workflow_status', v_wf.workflow_status, 'reopened_count', v_wf.reopened_count, 'previous_academics', COALESCE(v_acad_hist_entry, 'null'::jsonb), 'previous_subjects', v_prev_subjects_snap),
    jsonb_build_object('reopened_step', v_step, 'reopened_count', v_next_reopen)
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id, 'student', 'ACADEMIC_APPROVAL', v_wf.id::text,
    'sem-reopen:' || v_wf.id::text || ':' || v_next_reopen::text,
    'Semester ' || v_wf.semester_no::text || ' Workflow Reopened',
    'Step ' || REPLACE(v_step, '_', ' ') || ' was reopened by ' || v_caller.name || '. Reason: ' || v_reason,
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object('workflow_id', v_wf.id, 'reopened_step', v_step, 'reopened_count', v_next_reopen);
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. LEAP Authorization, RPC Migration & Trigger Hardening (HIGH-2)
-- ----------------------------------------------------------------------------
ALTER FUNCTION public.tg_enforce_leap_activity_deadline() SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION public.tg_enforce_leap_application_lock() SET search_path = pg_catalog, public, pg_temp;

REVOKE INSERT, UPDATE, DELETE ON public.leap_activity_registrations FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tg_enforce_leap_activity_deadline()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.leap_activity_registrations;
  v_win public.leap_registration_windows;
  v_student public.profiles;
  v_status text;
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );

  IF TG_OP = 'DELETE' THEN
    v_row := OLD;
  ELSE
    v_row := NEW;
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = v_row.window_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid LEAP activity registration window.';
  END IF;
  IF v_win.target_type <> 'ACTIVITY' THEN
    RAISE EXCEPTION 'Activity registration requires an ACTIVITY registration window.';
  END IF;
  IF NULLIF(TRIM(COALESCE(v_win.activity_id, '')), '') IS NOT NULL
     AND TRIM(v_win.activity_id) IS DISTINCT FROM TRIM(COALESCE(v_row.activity_id, '')) THEN
    RAISE EXCEPTION 'Activity ID (%) does not match registration window activity (%).', v_row.activity_id, v_win.activity_id;
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_row.student_id;
  IF NOT FOUND OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Student profile required for LEAP activity registration.';
  END IF;

  -- Allow authorized service_role / Admin deletion cleanup while validating non-service mutations
  IF TG_OP = 'DELETE' AND (
    v_jwt_role = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'service_role')
    OR public.current_sgi_role() = 'admin'
  ) THEN
    RETURN OLD;
  END IF;

  IF v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Active student profile required for LEAP activity registration.';
  END IF;
  IF UPPER(TRIM(COALESCE(v_win.batch_no, ''))) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_win.batch_no)) THEN
    RAISE EXCEPTION 'Activity window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Registration Period Ended — Activity deadline enforcement triggered (%).', v_status;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF auth.uid() IS NULL OR (auth.uid() IS DISTINCT FROM OLD.student_id AND public.current_sgi_role() IS DISTINCT FROM 'admin') THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized deletion of LEAP activity registration.';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.register_leap_activity(
  p_window_id uuid,
  p_activity_id text
)
RETURNS public.leap_activity_registrations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student public.profiles%ROWTYPE;
  v_win public.leap_registration_windows%ROWTYPE;
  v_activity_id text := TRIM(COALESCE(p_activity_id, ''));
  v_reg public.leap_activity_registrations%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR public.current_sgi_role() IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only active authenticated students may register for LEAP activities.';
  END IF;
  IF p_window_id IS NULL OR v_activity_id = '' THEN
    RAISE EXCEPTION 'window_id and activity_id are required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  IF v_student.id IS NULL OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Active student profile required.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF v_win.id IS NULL THEN RAISE EXCEPTION 'Activity registration window not found.'; END IF;
  IF v_win.target_type <> 'ACTIVITY' THEN
    RAISE EXCEPTION 'Selected window is not an ACTIVITY registration window.';
  END IF;
  IF NULLIF(TRIM(COALESCE(v_win.activity_id, '')), '') IS NOT NULL
     AND TRIM(v_win.activity_id) IS DISTINCT FROM v_activity_id THEN
    RAISE EXCEPTION 'Activity ID does not belong to this registration window.';
  END IF;
  IF UPPER(TRIM(COALESCE(v_win.batch_no, ''))) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_win.batch_no)) THEN
    RAISE EXCEPTION 'Activity registration window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;
  IF public.leap_window_effective_status(v_win) <> 'OPEN' THEN
    RAISE EXCEPTION 'Registration period ended — deadline enforcement triggered.';
  END IF;

  INSERT INTO public.leap_activity_registrations (activity_id, window_id, student_id)
  VALUES (v_activity_id, p_window_id, v_uid)
  RETURNING * INTO v_reg;

  RETURN v_reg;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_leap_application(
  p_window_id uuid,
  p_willing text,
  p_mentor_id uuid,
  p_leetcode_url text,
  p_hackerrank_url text,
  p_declaration boolean
)
RETURNS public.leap_applications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_student public.profiles;
  v_mentor public.profiles;
  v_win public.leap_registration_windows;
  v_status text;
  v_existing public.leap_applications;
  v_result public.leap_applications;
  v_is_approved_mod boolean := FALSE;
  v_willing text := UPPER(trim(COALESCE(p_willing, '')));
  v_leetcode text := trim(COALESCE(p_leetcode_url, ''));
  v_hackerrank text := trim(COALESCE(p_hackerrank_url, ''));
  v_declaration boolean := COALESCE(p_declaration, FALSE);
  v_win_batch text;
BEGIN
  IF v_uid IS NULL OR v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only active authenticated students may submit LEAP applications.';
  END IF;
  IF p_window_id IS NULL THEN
    RAISE EXCEPTION 'LEAP registration window id is required.';
  END IF;
  IF v_willing NOT IN ('YES', 'NO') THEN
    RAISE EXCEPTION 'Willingness must be YES or NO.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Student profile must be active.';
  END IF;

  -- Ignore client-chosen mentor spoofing; strictly bind to student's authoritative assigned_mentor_id
  IF v_student.assigned_mentor_id IS NULL THEN
    RAISE EXCEPTION 'An assigned active Mentor is required before submitting LEAP enrollment.';
  END IF;
  IF p_mentor_id IS NOT NULL AND p_mentor_id IS DISTINCT FROM v_student.assigned_mentor_id THEN
    RAISE EXCEPTION 'Forbidden: You cannot target an unassigned mentor.';
  END IF;

  SELECT * INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id AND role = 'mentor' AND account_status = 'Active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assigned Mentor must be an active Mentor profile.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LEAP registration window not found.'; END IF;
  IF v_win.target_type <> 'ENROLLMENT' THEN
    RAISE EXCEPTION 'LEAP application submission requires an ENROLLMENT registration window.';
  END IF;

  v_win_batch := trim(COALESCE(v_win.batch_no, ''));
  IF v_win_batch = '' THEN RAISE EXCEPTION 'Registration window batch configuration is invalid.'; END IF;
  IF UPPER(v_win_batch) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(v_win_batch) THEN
    RAISE EXCEPTION 'Registration window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Registration period is % (deadline enforcement triggered).', COALESCE(v_status, 'CLOSED');
  END IF;

  IF char_length(v_leetcode) > 512 OR char_length(v_hackerrank) > 512 THEN
    RAISE EXCEPTION 'Profile URLs must be 512 characters or fewer.';
  END IF;

  IF v_willing = 'YES' THEN
    IF v_declaration IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Declaration acceptance is mandatory.';
    END IF;
    IF v_leetcode !~* '^https?://([a-z0-9-]+\.)*leetcode\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid LeetCode profile URL.';
    END IF;
    IF v_hackerrank !~* '^https?://([a-z0-9-]+\.)*hackerrank\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid HackerRank profile URL.';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.leap_applications
   WHERE student_id = v_uid AND window_id = p_window_id FOR UPDATE;

  IF FOUND THEN
    v_is_approved_mod := (
      v_existing.lifecycle_state = 'APPROVED'
      AND COALESCE(array_length(v_existing.editable_fields_unlocked, 1), 0) > 0
    );
    IF v_existing.is_locked IS TRUE AND NOT v_is_approved_mod THEN
      RAISE EXCEPTION 'Application is LOCKED and cannot be modified without Mentor approval.';
    END IF;
    IF v_is_approved_mod THEN
      IF NOT ('willing' = ANY(v_existing.editable_fields_unlocked)) AND v_willing IS DISTINCT FROM v_existing.willing THEN
        RAISE EXCEPTION 'Field "willing" was not approved for modification.';
      END IF;
      IF NOT ('leetcodeUrl' = ANY(v_existing.editable_fields_unlocked)) AND v_leetcode IS DISTINCT FROM v_existing.leetcode_url THEN
        RAISE EXCEPTION 'Field "leetcodeUrl" was not approved for modification.';
      END IF;
      IF NOT ('hackerrankUrl' = ANY(v_existing.editable_fields_unlocked)) AND v_hackerrank IS DISTINCT FROM v_existing.hackerrank_url THEN
        RAISE EXCEPTION 'Field "hackerrankUrl" was not approved for modification.';
      END IF;
    END IF;

    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    UPDATE public.leap_applications
       SET willing = v_willing,
           mentor_id = v_student.assigned_mentor_id,
           leetcode_url = CASE WHEN v_willing = 'YES' THEN v_leetcode ELSE '' END,
           hackerrank_url = CASE WHEN v_willing = 'YES' THEN v_hackerrank ELSE '' END,
           declaration_accepted = CASE WHEN v_willing = 'YES' THEN TRUE ELSE FALSE END,
           lifecycle_state = 'LOCKED',
           is_locked = TRUE,
           editable_fields_unlocked = ARRAY[]::text[],
           enrollment_decision = CASE
             WHEN v_existing.enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED'
             WHEN v_willing = 'YES' THEN 'PENDING'
             ELSE 'NOT_WILLING'
           END,
           submitted_at = NOW(),
           updated_at = NOW()
     WHERE id = v_existing.id
     RETURNING * INTO v_result;
  ELSE
    INSERT INTO public.leap_applications (
      student_id, student_roll, mentor_id, window_id, willing,
      leetcode_url, hackerrank_url, declaration_accepted,
      lifecycle_state, is_locked, enrollment_decision, submitted_at
    ) VALUES (
      v_uid, v_student.identifier, v_student.assigned_mentor_id, p_window_id, v_willing,
      CASE WHEN v_willing = 'YES' THEN v_leetcode ELSE '' END,
      CASE WHEN v_willing = 'YES' THEN v_hackerrank ELSE '' END,
      CASE WHEN v_willing = 'YES' THEN TRUE ELSE FALSE END,
      'LOCKED', TRUE,
      CASE WHEN v_willing = 'YES' THEN 'PENDING' ELSE 'NOT_WILLING' END,
      NOW()
    )
    RETURNING * INTO v_result;
  END IF;

  INSERT INTO public.leap_application_history (application_id, actor_id, actor_role, action, state_after, snapshot)
  VALUES (
    v_result.id, v_uid, 'student',
    CASE WHEN v_is_approved_mod THEN 'MODIFICATION_RESUBMITTED' ELSE 'SUBMITTED' END,
    'LOCKED', to_jsonb(v_result)
  );

  RETURN v_result;
END;
$$;

DROP POLICY IF EXISTS leap_audit_read_mentor_admin ON public.leap_registration_audit_logs;
CREATE POLICY leap_audit_read_mentor_admin ON public.leap_registration_audit_logs
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1
          FROM public.leap_registration_windows w
         WHERE w.id = leap_registration_audit_logs.window_id
           AND (
             EXISTS (
               SELECT 1 FROM public.batches b
                JOIN public.profiles m ON m.id = auth.uid() AND m.mentor_code = b.assigned_mentor_code
               WHERE b.batch_no = w.batch_no AND b.status = 'ACTIVE'
             )
             OR EXISTS (
               SELECT 1 FROM public.profiles s
                WHERE s.batch_no = w.batch_no AND s.role = 'student' AND s.assigned_mentor_id = auth.uid()
             )
           )
      )
    )
  );

-- ----------------------------------------------------------------------------
-- 7. Attendance Locking, Direct DML Revocation & Support Privacy (HIGH-4)
-- ----------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON public.attendance_sessions FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.attendance_records FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS att_sessions_select ON public.attendance_sessions;
CREATE POLICY att_sessions_select ON public.attendance_sessions
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'student'
      AND EXISTS (
        SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.batch_no = attendance_sessions.batch_no
      )
    )
    OR (
      public.current_sgi_role() = 'mentor'
      AND (
        EXISTS (
          SELECT 1 FROM public.batches b
            JOIN public.profiles m ON m.id = auth.uid() AND m.mentor_code = b.assigned_mentor_code
           WHERE b.batch_no = attendance_sessions.batch_no AND b.status = 'ACTIVE'
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles s
           WHERE s.batch_no = attendance_sessions.batch_no AND s.role = 'student' AND s.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session(
  p_batch_no text,
  p_department text,
  p_academic_year text,
  p_semester_no integer,
  p_session_date date,
  p_period_no integer,
  p_half_day_slot text,
  p_subject_code text,
  p_entries jsonb,
  p_lock_session boolean DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sess public.attendance_sessions%ROWTYPE;
  v_session_id uuid;
  v_entry jsonb;
  v_student_id uuid;
  v_seen_student_ids uuid[] := '{}'::uuid[];
  v_mark_status text;
  v_student public.profiles%ROWTYPE;
  v_marked_count integer := 0;
  v_effective_locked boolean := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF UPPER(TRIM(COALESCE(p_batch_no, ''))) = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE b.batch_no = p_batch_no AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE s.batch_no = b.batch_no AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', p_batch_no;
    END IF;
  END IF;

  SELECT * INTO v_sess
    FROM public.attendance_sessions
   WHERE batch_no = p_batch_no AND semester_no = p_semester_no AND session_date = p_session_date AND period_no = p_period_no
   FOR UPDATE;

  IF v_sess.id IS NOT NULL AND v_sess.locked = TRUE AND v_caller.role <> 'admin' THEN
    RAISE EXCEPTION 'Attendance session is locked and cannot be modified by Mentors.';
  END IF;
  IF v_sess.id IS NOT NULL AND UPPER(COALESCE(v_sess.status, '')) IN ('CANCELLED', 'HOLIDAY') THEN
    RAISE EXCEPTION 'Cannot mark or overwrite a % attendance session.', v_sess.status;
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_entries, '[]'::jsonb))
  LOOP
    v_student_id := public.parse_safe_json_uuid(v_entry, 'student_id', 'student_id');
    IF v_student_id = ANY(v_seen_student_ids) THEN
      RAISE EXCEPTION 'Duplicate student_id (%) in attendance entries.', v_student_id;
    END IF;
    v_seen_student_ids := array_append(v_seen_student_ids, v_student_id);
  END LOOP;

  IF v_sess.id IS NULL THEN
    v_effective_locked := COALESCE(p_lock_session, FALSE);
    INSERT INTO public.attendance_sessions (
      batch_no, department, academic_year, semester_no, session_date, period_no,
      half_day_slot, subject_code, status, marked_by_mentor, locked
    ) VALUES (
      p_batch_no, p_department, p_academic_year, p_semester_no, p_session_date, p_period_no,
      p_half_day_slot, p_subject_code, 'CONDUCTED', COALESCE(v_caller.mentor_code, v_caller.identifier), v_effective_locked
    )
    RETURNING id INTO v_session_id;
  ELSE
    v_session_id := v_sess.id;
    v_effective_locked := COALESCE(v_sess.locked, FALSE) OR COALESCE(p_lock_session, FALSE);
    UPDATE public.attendance_sessions
       SET status = 'CONDUCTED',
           marked_by_mentor = COALESCE(v_caller.mentor_code, v_caller.identifier),
           locked = v_effective_locked,
           updated_at = NOW()
     WHERE id = v_session_id;
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_entries, '[]'::jsonb))
  LOOP
    v_student_id := public.parse_safe_json_uuid(v_entry, 'student_id', 'student_id');
    v_mark_status := UPPER(TRIM(COALESCE(v_entry->>'mark_status', '')));
    IF v_mark_status NOT IN ('PRESENT', 'ABSENT', 'OD') THEN
      RAISE EXCEPTION 'Invalid mark_status "%".', v_mark_status;
    END IF;

    SELECT * INTO v_student FROM public.profiles WHERE id = v_student_id AND role = 'student';
    IF v_student.id IS NULL OR v_student.batch_no IS DISTINCT FROM p_batch_no THEN
      RAISE EXCEPTION 'Student does not belong to batch "%".', p_batch_no;
    END IF;
    IF v_caller.role = 'mentor' AND v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentor may only mark attendance for assigned students.';
    END IF;

    INSERT INTO public.attendance_records (session_id, student_id, roll_no, mark_status, updated_at)
    VALUES (v_session_id, v_student.id, COALESCE(v_student.roll_no, v_student.identifier), v_mark_status, NOW())
    ON CONFLICT (session_id, student_id) DO UPDATE
      SET mark_status = EXCLUDED.mark_status, updated_at = NOW();
    v_marked_count := v_marked_count + 1;
  END LOOP;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_SESSION_MARKED', 'ATTENDANCE_SESSION', v_session_id::text,
    'Marked ' || v_marked_count::text || ' records',
    jsonb_build_object('batch_no', p_batch_no, 'locked', v_effective_locked, 'marked_count', v_marked_count)
  );

  RETURN jsonb_build_object('session_id', v_session_id, 'marked_count', v_marked_count, 'locked', v_effective_locked);
END;
$$;

-- Close direct REST DML bypass on rule & system settings (authenticated reads remain; writes go through audited RPCs)
REVOKE INSERT, UPDATE, DELETE ON TABLE public.sgi_rule_versions FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.system_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.sgi_rule_versions TO authenticated;
GRANT SELECT ON TABLE public.system_settings TO authenticated;

-- Support Requests: lock out retry_claim_token, retry_claimed_at, last_retry_started_at, email_error & direct student INSERT (using actual 0005 schema column `email`)
REVOKE ALL ON TABLE public.support_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, request_code, user_id, student_name, roll_number, email, subject, category,
  message, attachment_path, attachment_name, status, admin_remarks, email_delivery_status,
  created_at, reviewed_by, reviewed_at, updated_at
) ON TABLE public.support_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.support_requests TO service_role;

-- Harden OD proof paths, atomic OD cleanup claim, attendance monitor lease & nullable dashboard summary
ALTER TABLE public.od_requests
  ADD COLUMN IF NOT EXISTS retention_claimed_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.od_requests'::regclass
       AND conname = 'chk_od_requests_no_academics_or_traversal'
  ) THEN
    ALTER TABLE public.od_requests
      ADD CONSTRAINT chk_od_requests_no_academics_or_traversal CHECK (
        proof_url IS NULL
        OR (
          proof_url !~* '/academics(/|$)'
          AND proof_url !~ '(\.\.|%2e|%2f|%5c|\\)'
        )
      ) NOT VALID;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_validate_od_request_proof_url()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.proof_url IS NOT NULL THEN
    NEW.proof_url := TRIM(NEW.proof_url);
    IF NEW.proof_url = '' THEN
      NEW.proof_url := NULL;
    ELSIF NEW.proof_url ~* '/academics(/|$)'
          OR NEW.proof_url ~ '(\.\.|%2e|%2f|%5c|\\)'
          OR NEW.proof_url !~ ('^' || NEW.student_id::text || '/od/[A-Za-z0-9._/-]+$') THEN
      RAISE EXCEPTION 'Invalid OD proof storage path. Proof must belong to student OD folder (<student_id>/od/...).';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_od_request_proof_url ON public.od_requests;
CREATE TRIGGER trg_validate_od_request_proof_url
  BEFORE INSERT OR UPDATE OF proof_url, student_id ON public.od_requests
  FOR EACH ROW EXECUTE FUNCTION public.tg_validate_od_request_proof_url();

-- Harden OD & Coding manual claims student INSERT identity & strict OD folder path validation
DROP POLICY IF EXISTS od_requests_student_insert ON public.od_requests;
CREATE POLICY od_requests_student_insert ON public.od_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_sgi_role() = 'student'
    AND student_id = auth.uid()
    AND status = 'PENDING'
    AND mentor_remarks IS NULL
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND (
      proof_url IS NULL
      OR (
        proof_url !~* '/academics(/|$)'
        AND proof_url !~ '(\.\.|%2e|%2f|%5c|\\)'
        AND proof_url ~ ('^' || auth.uid()::text || '/od/[A-Za-z0-9._/-]+$')
      )
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.account_status = 'Active'
         AND COALESCE(p.roll_no, p.identifier) = od_requests.roll_no
    )
  );

-- Atomic OD proof retention cleanup claim (service_role only, FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_expired_od_proof_cleanups(
  p_cutoff timestamptz,
  p_limit integer DEFAULT 100
)
RETURNS TABLE (
  id uuid,
  student_id uuid,
  roll_no text,
  proof_url text,
  reviewed_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 100), 200));
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;

  RETURN QUERY
  WITH candidate AS (
    SELECT od.id
      FROM public.od_requests od
     WHERE od.status = 'APPROVED'
       AND od.proof_url IS NOT NULL
       AND od.reviewed_at < p_cutoff
       AND (od.retention_claimed_at IS NULL OR od.retention_claimed_at < NOW() - interval '10 minutes')
     ORDER BY od.reviewed_at ASC, od.id ASC
     LIMIT v_limit
     FOR UPDATE OF od SKIP LOCKED
  ), claimed AS (
    UPDATE public.od_requests od
       SET retention_claimed_at = NOW()
      FROM candidate
     WHERE od.id = candidate.id
     RETURNING od.id, od.student_id, od.roll_no, od.proof_url, od.reviewed_at
  )
  SELECT c.id, c.student_id, c.roll_no, c.proof_url, c.reviewed_at FROM claimed c;
END;
$$;

-- Distributed cron lease lock for scheduled-attendance-monitor (service_role only)
CREATE OR REPLACE FUNCTION public.claim_cron_job_lease(
  p_job_key text,
  p_ttl_seconds integer DEFAULT 600
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_ttl integer := GREATEST(30, LEAST(COALESCE(p_ttl_seconds, 600), 3600));
  v_key text := 'CRON_LEASE_' || UPPER(TRIM(COALESCE(p_job_key, '')));
  v_existing public.system_settings%ROWTYPE;
  v_expires_at timestamptz;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;
  IF TRIM(COALESCE(p_job_key, '')) = '' THEN
    RAISE EXCEPTION 'Cron job key is required.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_key));
  SELECT * INTO v_existing FROM public.system_settings WHERE setting_key = v_key FOR UPDATE;
  IF FOUND THEN
    v_expires_at := NULLIF(v_existing.setting_value->>'expires_at', '')::timestamptz;
    IF v_expires_at IS NOT NULL AND v_expires_at > NOW() THEN
      RETURN FALSE;
    END IF;
  END IF;

  INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by, updated_at)
  VALUES (
    v_key,
    'CRON_LOCK',
    jsonb_build_object('claimed_at', NOW(), 'expires_at', NOW() + make_interval(secs => v_ttl)),
    'SYSTEM_CRON',
    NOW()
  )
  ON CONFLICT (setting_key) DO UPDATE
  SET setting_value = EXCLUDED.setting_value,
      updated_by = 'SYSTEM_CRON',
      updated_at = NOW();

  RETURN TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_cron_job_lease(p_job_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_key text := 'CRON_LEASE_' || UPPER(TRIM(COALESCE(p_job_key, '')));
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;

  UPDATE public.system_settings
     SET setting_value = jsonb_build_object('released_at', NOW(), 'expires_at', NOW() - interval '1 second'),
         updated_at = NOW()
   WHERE setting_key = v_key;
END;
$$;

-- Fix missing vs genuine 0.00 in get_admin_dashboard_summary (nullable avgSgi + verifiedStudentsCount)
CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary(
  p_department text DEFAULT NULL,
  p_year text DEFAULT NULL,
  p_batch_no text DEFAULT NULL,
  p_semester_no integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text := public.current_sgi_role();
  v_result jsonb;
  v_avg_sgi numeric;
  v_verified_count integer := 0;
BEGIN
  IF auth.uid() IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only active authenticated Admins can query institutional dashboard aggregates';
  END IF;

  SELECT
    ROUND(AVG(sa.final_sgi)::numeric, 2),
    COUNT(sa.final_sgi)::integer
    INTO v_avg_sgi, v_verified_count
    FROM public.student_academics sa
    JOIN public.profiles p ON p.id = sa.student_id
   WHERE sa.approval_status = 'VERIFIED'
     AND sa.is_current = TRUE
     AND sa.invalidated_at IS NULL
     AND sa.sgi_grade NOT IN ('INVALIDATED', 'WITHDRAWN', 'REJECTED', 'PENDING')
     AND sa.projects_approval_status = 'APPROVED'
     AND sa.final_sgi IS NOT NULL
     AND (p_department IS NULL OR p.department = p_department)
     AND (p_year IS NULL OR p.year_label = p_year)
     AND (p_batch_no IS NULL OR p.batch_no = p_batch_no)
     AND (p_semester_no IS NULL OR sa.semester_no = p_semester_no);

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
    'avgSgi', CASE WHEN v_verified_count > 0 THEN v_avg_sgi ELSE NULL END,
    'verifiedStudentsCount', v_verified_count
  ) INTO v_result;

  RETURN v_result;
END;
$$;

DROP POLICY IF EXISTS coding_claims_student_insert ON public.coding_manual_claims;
CREATE POLICY coding_claims_student_insert ON public.coding_manual_claims
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_sgi_role() = 'student'
    AND student_id = auth.uid()
    AND status = 'Student Submitted'
    AND mentor_remarks IS NULL
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.account_status = 'Active'
         AND COALESCE(p.roll_no, p.identifier) = coding_manual_claims.student_roll
    )
  );

DROP POLICY IF EXISTS sap_submissions_student_insert ON public.sap_submissions;
DROP POLICY IF EXISTS coding_profiles_student_write ON public.coding_profiles;

DROP POLICY IF EXISTS stu_reg_app_select ON public.student_registration_applications;
CREATE POLICY stu_reg_app_select ON public.student_registration_applications
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (public.current_sgi_role() IS NOT NULL AND profile_id = auth.uid())
    OR (public.current_sgi_role() = 'mentor' AND assigned_mentor_id = auth.uid())
  );

REVOKE ALL ON SEQUENCE public.support_request_code_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.support_request_code_seq TO service_role;

-- ----------------------------------------------------------------------------
-- 8. Explicit Least-Privilege Function Grants
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_verified_academic_document_server(uuid, uuid, text, text, text, text, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.withdraw_academic_approval(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_academic_approval(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION public.register_student_semester(integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_student_semester(integer, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_reassign_student_mentor(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_reassign_student_mentor(uuid, uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_publish_sgi_rule_version(integer, integer, integer, integer, numeric, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_publish_sgi_rule_version(integer, integer, integer, integer, numeric, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_upsert_system_setting(text, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_system_setting(text, text, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.register_leap_activity(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_leap_activity(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.claim_expired_od_proof_cleanups(timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_expired_od_proof_cleanups(timestamptz, integer) TO service_role;

REVOKE ALL ON FUNCTION public.claim_cron_job_lease(text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_cron_job_lease(text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.release_cron_job_lease(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_cron_job_lease(text) TO service_role;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) TO authenticated;
