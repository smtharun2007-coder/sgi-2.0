-- ============================================================================
-- SGI 2.0 — 0044: Persist Per-Subject Final CA Max Marks (`final_ca_max_marks`)
-- Forward-only migration (depends on 202612060001 - 202612060043).
--
-- Root cause addressed:
--   SemesterDetailPage allows students to specify per-subject CA Max marks
--   (e.g. 35/40 or 46.5/50 or 86/100), but `student_subject_records` lacked a
--   `final_ca_max_marks` column and `submit_final_ca_and_grades` clamped every
--   entry against workflow-wide `v_cfg.ca_max` (default 100), causing custom
--   CA Max values to be discarded and displayed as `/100`.
--
-- Scope:
--   1. Add nullable `final_ca_max_marks` numeric(8,2) to `student_subject_records`.
--   2. Update `compute_workflow_final_ca_hash` backwards-compatibly (preserving
--      exact prior digests when `final_ca_max_marks IS NULL`, and including
--      `final_ca_max_marks` whenever non-NULL).
--   3. Update `submit_final_ca_and_grades` (preserving 0016 PDF snapshot metadata)
--      to validate and persist per-subject `final_ca_max_marks`.
--   4. Update `submit_sgi_calculation` (preserving 0031 attendance link) and
--      `decide_academic_approval` (preserving 0039 legacy auto-finalize) so
--      `ca_percent` averages each subject against `COALESCE(NULLIF(final_ca_max_marks, 0), v_cfg.ca_max)`.
--   5. Update `reopen_student_semester_step` (preserving 0039 hash sync) to
--      archive and clear `final_ca_max_marks` on reopen.
-- ============================================================================

-- 1. Add per-subject CA max column (NULL falls back to workflow/rule ca_max)
ALTER TABLE public.student_subject_records
  ADD COLUMN IF NOT EXISTS final_ca_max_marks numeric(8,2);

ALTER TABLE public.student_subject_records
  DROP CONSTRAINT IF EXISTS chk_ssr_final_ca_max_marks_bounds;

ALTER TABLE public.student_subject_records
  ADD CONSTRAINT chk_ssr_final_ca_max_marks_bounds
  CHECK (final_ca_max_marks IS NULL OR (final_ca_max_marks > 0 AND final_ca_max_marks <= 500));

-- 2. Backwards-compatible Final CA snapshot hash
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
      CASE
        WHEN s.final_ca_max_marks IS NULL THEN
          jsonb_build_object(
            'subject_record_id', s.id,
            'code', s.code,
            'final_ca_marks', s.final_ca_marks,
            'grade', s.grade
          )
        ELSE
          jsonb_build_object(
            'subject_record_id', s.id,
            'code', s.code,
            'final_ca_marks', s.final_ca_marks,
            'final_ca_max_marks', s.final_ca_max_marks,
            'grade', s.grade
          )
      END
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

-- 3. Persist per-subject final_ca_max_marks in submit_final_ca_and_grades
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
  v_entry_ca_max numeric(8,2);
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
    v_entry_ca_max := CASE
      WHEN (v_entry ? 'final_ca_max_marks')
           AND (v_entry -> 'final_ca_max_marks') IS NOT NULL
           AND jsonb_typeof(v_entry -> 'final_ca_max_marks') <> 'null' THEN
        public.parse_safe_json_numeric(v_entry, 'final_ca_max_marks', 'final_ca_max_marks')
      ELSE
        v_ca_max
    END;
    IF v_entry_ca_max <= 0 OR v_entry_ca_max > 500 THEN
      RAISE EXCEPTION 'final_ca_max_marks (%) must be greater than 0 and at most 500.', v_entry_ca_max;
    END IF;

    v_ca := public.parse_safe_json_numeric(v_entry, 'final_ca_marks', 'final_ca_marks');
    IF v_ca < 0 OR v_ca > v_entry_ca_max THEN
      RAISE EXCEPTION 'final_ca_marks (%) must be between 0 and %.', v_ca, v_entry_ca_max;
    END IF;

    v_grade := UPPER(TRIM(COALESCE(v_entry->>'grade', '')));
    IF v_grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC') THEN
      RAISE EXCEPTION 'Grade "%" is not permitted. Valid grades: S, A+, A, B+, B, C+, C, U, SC, AB, WH, WC.', v_grade;
    END IF;

    UPDATE public.student_subject_records
       SET final_ca_marks = v_ca,
           final_ca_max_marks = v_entry_ca_max,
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

REVOKE ALL ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) TO authenticated;

-- 4. Update submit_sgi_calculation (preserving 0031 link_attendance_with_sgi) to use per-subject CA Max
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
    ROUND(COALESCE(AVG((final_ca_marks / COALESCE(NULLIF(final_ca_max_marks, 0), v_cfg.ca_max)) * 100.0), 0), 2)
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

-- 5. Update decide_academic_approval (preserving 0039) to use per-subject CA Max for ca_percent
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
  v_submitted_subjects jsonb := NULL;
  v_subj_count integer := 0;
  v_last_hist jsonb := NULL;
  v_hist_len integer := 0;
  v_restored_legacy_sgi boolean := FALSE;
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

      v_submitted_subjects := CASE
        WHEN v_req.payload ? 'subjects'
             AND jsonb_typeof(v_req.payload->'subjects') = 'array'
             AND jsonb_array_length(v_req.payload->'subjects') > 0
        THEN v_req.payload->'subjects'
        ELSE NULL
      END;

      IF v_submitted_subjects IS NOT NULL THEN
        INSERT INTO public.student_subject_records (
          workflow_id, student_id, semester_no, subject_id,
          code, full_name, short_name, subject_type, credits,
          category, is_internal, credit_status, is_historical_legacy
        )
        SELECT DISTINCT ON (UPPER(TRIM(COALESCE(elem->>'code', ''))))
          v_wf.id,
          v_wf.student_id,
          v_wf.semester_no,
          CASE
            WHEN jsonb_typeof(elem -> 'subject_id') = 'string'
                 AND NULLIF(TRIM(COALESCE(elem ->> 'subject_id', '')), '') IS NOT NULL THEN
              (
                SELECT s.id
                  FROM public.subjects s
                 WHERE s.id = public.parse_safe_json_uuid(elem, 'subject_id')
                 LIMIT 1
              )
            ELSE NULL::uuid
          END,
          UPPER(TRIM(COALESCE(elem->>'code', ''))),
          TRIM(COALESCE(elem->>'full_name', elem->>'name', '')),
          COALESCE(NULLIF(TRIM(COALESCE(elem->>'short_name', '')), ''), LEFT(TRIM(COALESCE(elem->>'full_name', elem->>'name', '')), 16)),
          CASE LOWER(TRIM(COALESCE(elem->>'subject_type', 'theory')))
            WHEN 'lab' THEN 'Lab'
            WHEN 'integrated' THEN 'Integrated'
            WHEN 'elective' THEN 'Elective'
            ELSE 'Theory'
          END,
          GREATEST(0, LEAST(10, FLOOR(public.parse_safe_json_numeric(elem, 'credits', 'Subject credits'))::integer)),
          'CORE',
          COALESCE(
            CASE
              WHEN jsonb_typeof(elem->'is_internal') = 'boolean' THEN (elem->>'is_internal')::boolean
              ELSE TRUE
            END,
            TRUE
          ),
          'ACTIVE',
          FALSE
        FROM jsonb_array_elements(v_submitted_subjects) AS elem
        WHERE UPPER(TRIM(COALESCE(elem->>'code', ''))) <> ''
          AND TRIM(COALESCE(elem->>'full_name', elem->>'name', '')) <> ''
        ORDER BY UPPER(TRIM(COALESCE(elem->>'code', '')));
      ELSE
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
          COALESCE(subj.is_internal, subj.subject_type <> 'Lab'),
          'ACTIVE',
          FALSE
        FROM public.subjects subj
        WHERE subj.is_active = TRUE
          AND COALESCE(subj.attendance_only, FALSE) = FALSE
          AND UPPER(TRIM(subj.department)) = UPPER(TRIM(v_wf.department))
          AND subj.semester_no = v_wf.semester_no
          AND (UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(v_wf.batch_no)) OR UPPER(TRIM(subj.batch_no)) = 'ALL')
        ORDER BY
          UPPER(TRIM(subj.code)),
          CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(v_wf.batch_no)) THEN 0 ELSE 1 END,
          subj.id;
      END IF;

      SELECT COUNT(*)::integer
        INTO v_subj_count
        FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id
         AND s.credit_status <> 'REMOVED';

      IF v_subj_count = 0 THEN
        RAISE EXCEPTION 'Cannot approve Semester Registration without at least one subject. Ask the student to withdraw and resubmit with subjects or configure curriculum subjects first.';
      END IF;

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

      SELECT * INTO v_acad
        FROM public.student_academics sa
       WHERE sa.student_id = v_wf.student_id
         AND sa.semester_no = v_wf.semester_no
       FOR UPDATE;

      IF v_wf.reopened_count > 0
         AND v_acad.id IS NOT NULL
         AND v_acad.is_historical_legacy IS TRUE
         AND v_acad.approval_status IN ('REJECTED', 'PENDING')
         AND v_acad.sgi_grade IN ('INVALIDATED', 'PENDING')
         AND jsonb_typeof(COALESCE(v_acad.historical_snapshots, 'null'::jsonb)) = 'array' THEN
        v_hist_len := jsonb_array_length(v_acad.historical_snapshots);
        IF v_hist_len > 0 THEN
          v_last_hist := v_acad.historical_snapshots -> (v_hist_len - 1);
          IF jsonb_typeof(v_last_hist) = 'object'
             AND COALESCE(v_last_hist->>'reopened_step', '') = 'FINAL_CA_GRADES'
             AND COALESCE(v_last_hist->>'approval_status', '') = 'VERIFIED'
             AND NULLIF(TRIM(COALESCE(v_last_hist->>'final_sgi', '')), '') IS NOT NULL
             AND NULLIF(TRIM(COALESCE(v_last_hist->>'sgi_grade', '')), '') IS NOT NULL THEN
            v_restored_legacy_sgi := TRUE;
          END IF;
        END IF;
      END IF;

      IF v_restored_legacy_sgi THEN
        SELECT * INTO v_cfg FROM public.resolve_workflow_sgi_rule_config(v_wf);
        SELECT ROUND(COALESCE(AVG((final_ca_marks / COALESCE(NULLIF(final_ca_max_marks, 0), v_cfg.ca_max)) * 100.0), 0), 2)
          INTO v_ca_pct
          FROM public.student_subject_records
         WHERE workflow_id = v_wf.id
           AND credit_status = 'ACTIVE';

        UPDATE public.student_academics
           SET ca_percent = CASE
                 WHEN v_ca_pct > 0 THEN v_ca_pct
                 ELSE COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'ca_percent', '')), '')::numeric(5,2), v_acad.ca_percent)
               END,
               academic_score = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'academic_score', '')), '')::numeric(4,2), v_acad.academic_score),
               skills_score = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'skills_score', '')), '')::numeric(4,2), v_acad.skills_score),
               projects_score = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'projects_score', '')), '')::numeric(4,2), v_acad.projects_score),
               activities_score = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'activities_score', '')), '')::numeric(4,2), v_acad.activities_score),
               discipline_score = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'discipline_score', '')), '')::numeric(4,2), v_acad.discipline_score),
               final_sgi = (v_last_hist->>'final_sgi')::numeric(4,2),
               sgi_grade = v_last_hist->>'sgi_grade',
               approval_status = 'VERIFIED',
               is_current = TRUE,
               invalidated_at = NULL,
               finalized_at = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'finalized_at', '')), '')::timestamptz, NOW()),
               projects_approval_status = COALESCE(NULLIF(TRIM(COALESCE(v_last_hist->>'projects_approval_status', '')), ''), 'APPROVED'),
               approved_projects_payload = CASE
                 WHEN v_last_hist ? 'approved_projects_payload'
                      AND jsonb_typeof(v_last_hist->'approved_projects_payload') <> 'null'
                 THEN v_last_hist->'approved_projects_payload'
                 ELSE v_acad.approved_projects_payload
               END,
               projects_reviewed_by = COALESCE(v_acad.projects_reviewed_by, v_caller.id),
               projects_reviewed_at = COALESCE(v_acad.projects_reviewed_at, NOW()),
               projects_review_remarks = COALESCE(NULLIF(v_remarks, ''), v_acad.projects_review_remarks),
               updated_at = NOW()
         WHERE id = v_acad.id;

        UPDATE public.student_semester_workflows
           SET final_ca_submitted = TRUE,
               final_ca_approved = TRUE,
               final_ca_snapshot_hash = v_live_ca_hash,
               sgi_submitted = TRUE,
               sgi_approved = TRUE,
               workflow_status = 'FINALIZED',
               finalized_at = NOW(),
               updated_at = NOW()
         WHERE id = v_wf.id;
      ELSE
        UPDATE public.student_semester_workflows
           SET final_ca_submitted = TRUE, final_ca_approved = TRUE, final_ca_snapshot_hash = v_live_ca_hash,
               sgi_submitted = FALSE, sgi_approved = FALSE, sgi_snapshot_hash = NULL,
               updated_at = NOW()
         WHERE id = v_wf.id;
      END IF;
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
        ROUND(COALESCE(AVG((final_ca_marks / COALESCE(NULLIF(final_ca_max_marks, 0), v_cfg.ca_max)) * 100.0), 0), 2)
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
  IF v_req.approval_type = 'FINAL_CA_GRADES' AND v_restored_legacy_sgi THEN
    v_audit_payload := v_audit_payload || jsonb_build_object('legacy_sgi_snapshot_restored', TRUE);
  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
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
    CASE
      WHEN v_decision = 'APPROVE' AND v_restored_legacy_sgi
        THEN 'Semester ' || v_wf.semester_no::text || ' FINAL CA GRADES was approved by ' || v_caller.name || ' and finalized using your preserved legacy SGI record.'
      WHEN v_decision = 'APPROVE'
        THEN 'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' was approved by ' || v_caller.name || '.'
      ELSE 'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' was returned. Remarks: ' || v_remarks
    END,
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
    'workflow_id', v_wf.id,
    'auto_finalized_legacy_sgi', v_restored_legacy_sgi
  );
END;
$$;

REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;

-- 6. Update reopen_student_semester_step (preserving 0039) to archive & clear final_ca_max_marks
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
        'final_ca_marks', s.final_ca_marks,
        'final_ca_max_marks', s.final_ca_max_marks,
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
       SET credit_status = 'REMOVED', final_ca_marks = NULL, final_ca_max_marks = NULL, grade = NULL, updated_at = NOW()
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
         final_ca_max_marks = CASE WHEN v_step IN ('CAT1', 'CAT2', 'CAT3', 'CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN NULL ELSE final_ca_max_marks END,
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

  IF v_step IN ('FINAL_CA_GRADES', 'SGI_CALCULATION') THEN
    SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = v_wf.id;

    IF v_wf.verification_approved THEN
      UPDATE public.student_semester_workflows
         SET verified_snapshot_hash = public.compute_workflow_verification_snapshot(v_wf)->>'snapshot_hash',
             updated_at = NOW()
       WHERE id = v_wf.id;

      SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = v_wf.id;
    END IF;

    IF v_step = 'SGI_CALCULATION' AND v_wf.final_ca_approved THEN
      UPDATE public.student_semester_workflows
         SET final_ca_snapshot_hash = public.compute_workflow_final_ca_hash(v_wf),
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;
  END IF;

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

REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;
