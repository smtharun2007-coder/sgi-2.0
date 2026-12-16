-- ============================================================================
-- SGI 2.0 — 0031: Link Semester Overall Attendance % to SGI Calculation
-- Allows Admin to enable/disable `link_attendance_with_sgi` per batch semester.
-- When enabled, SGI Calculation authoritatively pulls the student's live
-- H1/H5 half-day semester overall attendance % instead of manual entry.
-- ============================================================================

ALTER TABLE public.semesters
  ADD COLUMN IF NOT EXISTS link_attendance_with_sgi boolean NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN public.semesters.link_attendance_with_sgi IS
  'When TRUE, Calculate SGI automatically uses the student''s live overall H1/H5 half-day attendance % for this batch semester instead of a manual input.';

-- ----------------------------------------------------------------------------
-- 1. Helper: Compute a student's live H1/H5 half-day overall attendance %
--    Mirrors computeLiveHalfDayStudentAttendance in src/domain/attendanceRules.ts
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.compute_student_semester_halfday_attendance_pct(
  p_student_id uuid,
  p_batch_no text,
  p_semester_no integer
)
RETURNS TABLE (
  half_day_conducted integer,
  half_day_attended integer,
  overall_pct numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller_role text;
  v_batch_clean text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_conducted integer := 0;
  v_attended integer := 0;
BEGIN
  IF p_student_id IS NULL OR p_semester_no IS NULL OR v_batch_clean = '' THEN
    half_day_conducted := 0;
    half_day_attended := 0;
    overall_pct := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF auth.uid() IS NOT NULL AND p_student_id <> auth.uid() THEN
    v_caller_role := public.current_sgi_role();
    IF v_caller_role NOT IN ('admin', 'mentor') THEN
      RAISE EXCEPTION 'Unauthorized attendance lookup for another student.';
    END IF;
  END IF;

  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE UPPER(TRIM(r.mark_status)) IN ('PRESENT', 'OD'))::integer
  INTO v_conducted, v_attended
  FROM public.attendance_sessions s
  JOIN public.attendance_records r
    ON r.session_id = s.id
   AND r.student_id = p_student_id
  WHERE UPPER(TRIM(s.batch_no)) = v_batch_clean
    AND s.semester_no = p_semester_no
    AND UPPER(TRIM(s.status)) = 'CONDUCTED'
    AND (
      UPPER(TRIM(COALESCE(s.half_day_slot, ''))) IN ('AM_H1', 'PM_H5')
      OR (NULLIF(TRIM(COALESCE(s.half_day_slot, '')), '') IS NULL AND s.period_no IN (1, 5))
    )
    AND UPPER(TRIM(r.mark_status)) IN ('PRESENT', 'OD', 'ABSENT');

  half_day_conducted := COALESCE(v_conducted, 0);
  half_day_attended := COALESCE(v_attended, 0);
  overall_pct := CASE
    WHEN half_day_conducted > 0
      THEN ROUND((half_day_attended::numeric / half_day_conducted::numeric) * 100.0, 1)
    ELSE NULL
  END;
  RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.compute_student_semester_halfday_attendance_pct(uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.compute_student_semester_halfday_attendance_pct(uuid, text, integer)
  TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Update submit_sgi_calculation to enforce linked semester attendance
--    when semesters.link_attendance_with_sgi = TRUE, and preserve manual entry
--    when FALSE. Keeps the exact parameter signature from Migration 0018.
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
  v_sem public.semesters%ROWTYPE;
  v_student_batch text;
  v_student_dept text;
  v_att_linked boolean := FALSE;
  v_half_day_conducted integer := 0;
  v_half_day_attended integer := 0;
  v_linked_att_pct numeric := NULL;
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
     OR p_cgpa IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) THEN
    RAISE EXCEPTION 'GPA, CGPA, and Previous GPA must be finite numbers.';
  END IF;

  v_gpa := public.require_valid_sgi_metric(p_gpa, 0, 10, 'gpa');
  v_prev_gpa := public.require_valid_sgi_metric(p_prev_gpa, 0, 10, 'prev_gpa');
  v_cgpa := public.require_valid_sgi_metric(p_cgpa, 0, 10, 'cgpa');

  -- Resolve whether Admin linked overall semester attendance with SGI
  SELECT batch_no, department
    INTO v_student_batch, v_student_dept
    FROM public.profiles
   WHERE id = v_wf.student_id;

  IF NULLIF(TRIM(COALESCE(v_student_batch, '')), '') IS NOT NULL THEN
    SELECT s.*
      INTO v_sem
      FROM public.semesters s
     WHERE s.semester_no = v_wf.semester_no
       AND UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student_batch))
       AND (
         NULLIF(TRIM(COALESCE(v_student_dept, '')), '') IS NULL
         OR UPPER(TRIM(s.department)) IN ('ALL', UPPER(TRIM(v_student_dept)))
       )
     ORDER BY CASE WHEN s.status = 'OPEN' THEN 0 ELSE 1 END, s.updated_at DESC
     LIMIT 1;
  END IF;

  IF COALESCE(v_sem.link_attendance_with_sgi, FALSE) THEN
    v_att_linked := TRUE;
    SELECT q.half_day_conducted, q.half_day_attended, q.overall_pct
      INTO v_half_day_conducted, v_half_day_attended, v_linked_att_pct
      FROM public.compute_student_semester_halfday_attendance_pct(
        v_wf.student_id,
        v_student_batch,
        v_wf.semester_no
      ) AS q;

    IF COALESCE(v_half_day_conducted, 0) <= 0 OR v_linked_att_pct IS NULL THEN
      RAISE EXCEPTION 'Attendance is linked with SGI for this semester, but no H1/H5 attendance sessions have been recorded for you yet.';
    END IF;
    v_att := public.require_valid_sgi_metric(v_linked_att_pct, 0, 100, 'attendance_pct');
  ELSE
    IF p_attendance_pct IS NULL
       OR p_attendance_pct IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) THEN
      RAISE EXCEPTION 'GPA, CGPA, Previous GPA, and Attendance %% must be finite numbers.';
    END IF;
    v_att := public.require_valid_sgi_metric(p_attendance_pct, 0, 100, 'attendance_pct');
  END IF;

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
        'ca_percent', v_ca_pct, 'prev_gpa', v_prev_gpa, 'gpa', v_gpa, 'cgpa', v_cgpa,
        'attendance_pct', v_att, 'attendance_linked_to_sgi', v_att_linked,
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
    'attendance_pct', v_att,
    'attendance_linked_to_sgi', v_att_linked,
    'rule_version', v_cfg.rule_version,
    'sgi_snapshot_hash', v_sgi_hash,
    'submission_version', v_next_ver,
    'projects_approval_status', 'PENDING',
    'status', 'PENDING'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_sgi_calculation(
  uuid, numeric, numeric, numeric, numeric,
  integer, integer, integer, integer, integer, jsonb,
  integer, integer, integer, integer, integer, integer, text
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.submit_sgi_calculation(
  uuid, numeric, numeric, numeric, numeric,
  integer, integer, integer, integer, integer, jsonb,
  integer, integer, integer, integer, integer, integer, text
) TO authenticated;
