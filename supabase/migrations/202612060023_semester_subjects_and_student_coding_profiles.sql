-- ============================================================================
-- Migration 0023: Semester Registration Subjects Integrity, Unapproved Workflow
--                 Cleanup & Student Coding Profile Connect/Disconnect RPCs
--
-- Depends on 202612060001 - 202612060022 (forward-only; historical files untouched).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Validate & Resolve Semester Registration Subjects Helper
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.parse_semester_registration_subjects(
  p_subjects jsonb,
  p_department text,
  p_batch_no text,
  p_semester_no integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_elem jsonb;
  v_code text;
  v_full_name text;
  v_short_name text;
  v_raw_type text;
  v_subject_type text;
  v_credits integer;
  v_is_internal boolean;
  v_subject_id uuid;
  v_seen_codes text[] := ARRAY[]::text[];
  v_result jsonb := '[]'::jsonb;
  v_catalog_row record;
BEGIN
  IF p_subjects IS NOT NULL THEN
    IF jsonb_typeof(p_subjects) <> 'array' THEN
      RAISE EXCEPTION 'Semester registration subjects payload must be a JSON array.';
    END IF;

    IF jsonb_array_length(p_subjects) > 30 THEN
      RAISE EXCEPTION 'At most 30 subjects can be registered per semester.';
    END IF;

    IF jsonb_array_length(p_subjects) > 0 THEN
      FOR v_elem IN SELECT value FROM jsonb_array_elements(p_subjects)
      LOOP
        IF jsonb_typeof(v_elem) <> 'object' THEN
          RAISE EXCEPTION 'Each semester subject entry must be a JSON object.';
        END IF;

        v_code := UPPER(TRIM(COALESCE(v_elem->>'code', '')));
        v_full_name := TRIM(COALESCE(v_elem->>'full_name', v_elem->>'name', ''));
        v_short_name := NULLIF(TRIM(COALESCE(v_elem->>'short_name', '')), '');
        IF v_short_name IS NULL THEN
          v_short_name := LEFT(v_full_name, 16);
        END IF;

        IF v_code = '' OR LENGTH(v_code) > 32 THEN
          RAISE EXCEPTION 'Every semester subject requires a valid subject code (1-32 characters).';
        END IF;
        IF v_full_name = '' OR LENGTH(v_full_name) > 160 THEN
          RAISE EXCEPTION 'Every semester subject (%) requires a valid subject name.', v_code;
        END IF;
        IF v_code = ANY(v_seen_codes) THEN
          RAISE EXCEPTION 'Duplicate subject code (%) in semester registration.', v_code;
        END IF;
        v_seen_codes := array_append(v_seen_codes, v_code);

        v_raw_type := LOWER(TRIM(COALESCE(v_elem->>'subject_type', v_elem->>'subjectType', 'theory')));
        v_subject_type := CASE v_raw_type
          WHEN 'lab' THEN 'Lab'
          WHEN 'integrated' THEN 'Integrated'
          WHEN 'elective' THEN 'Elective'
          ELSE 'Theory'
        END;

        BEGIN
          v_credits := FLOOR(public.parse_safe_json_numeric(v_elem, 'credits', 'Subject credits'))::integer;
        EXCEPTION
          WHEN OTHERS THEN
            RAISE EXCEPTION 'Invalid credits for subject %: %', v_code, SQLERRM;
        END;
        IF v_credits < 0 OR v_credits > 10 THEN
          RAISE EXCEPTION 'Credits for subject % must be between 0 and 10.', v_code;
        END IF;

        v_is_internal := COALESCE(
          CASE
            WHEN jsonb_typeof(v_elem->'is_internal') = 'boolean' THEN (v_elem->>'is_internal')::boolean
            WHEN jsonb_typeof(v_elem->'isInternal') = 'boolean' THEN (v_elem->>'isInternal')::boolean
            ELSE TRUE
          END,
          TRUE
        );

        SELECT subj.id
          INTO v_subject_id
          FROM public.subjects subj
         WHERE subj.is_active = TRUE
           AND UPPER(TRIM(subj.code)) = v_code
           AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
           AND subj.semester_no = p_semester_no
           AND (
             UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
             OR UPPER(TRIM(subj.batch_no)) = 'ALL'
           )
         ORDER BY CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))) THEN 0 ELSE 1 END, subj.id
         LIMIT 1;

        v_result := v_result || jsonb_build_array(
          jsonb_build_object(
            'subject_id', v_subject_id,
            'code', v_code,
            'full_name', v_full_name,
            'short_name', v_short_name,
            'subject_type', v_subject_type,
            'credits', v_credits,
            'is_internal', v_is_internal
          )
        );
      END LOOP;

      RETURN v_result;
    END IF;
  END IF;

  -- Default: resolve from active institutional curriculum catalog (public.subjects)
  FOR v_catalog_row IN
    SELECT DISTINCT ON (UPPER(TRIM(subj.code)))
      subj.id AS subject_id,
      UPPER(TRIM(subj.code)) AS code,
      subj.full_name,
      subj.short_name,
      subj.subject_type,
      subj.credits,
      TRUE AS is_internal
    FROM public.subjects subj
    WHERE subj.is_active = TRUE
      AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
      AND subj.semester_no = p_semester_no
      AND (
        UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
        OR UPPER(TRIM(subj.batch_no)) = 'ALL'
      )
    ORDER BY
      UPPER(TRIM(subj.code)),
      CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))) THEN 0 ELSE 1 END,
      subj.id
  LOOP
    v_result := v_result || jsonb_build_array(
      jsonb_build_object(
        'subject_id', v_catalog_row.subject_id,
        'code', v_catalog_row.code,
        'full_name', v_catalog_row.full_name,
        'short_name', v_catalog_row.short_name,
        'subject_type', v_catalog_row.subject_type,
        'credits', v_catalog_row.credits,
        'is_internal', v_catalog_row.is_internal
      )
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.parse_semester_registration_subjects(jsonb, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. Semester Registration RPC: Attach & Validate Subjects (Drop 3-arg overload)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.register_student_semester(integer, text, text);

CREATE OR REPLACE FUNCTION public.register_student_semester(
  p_semester_no integer,
  p_academic_year_label text DEFAULT NULL,
  p_remarks text DEFAULT NULL,
  p_subjects jsonb DEFAULT NULL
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
  v_subjects_payload jsonb;
  v_empty_active_recovery boolean := FALSE;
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

  v_subjects_payload := public.parse_semester_registration_subjects(
    p_subjects,
    v_student.department,
    v_student.batch_no,
    p_semester_no
  );

  IF jsonb_typeof(v_subjects_payload) <> 'array' OR jsonb_array_length(v_subjects_payload) = 0 THEN
    RAISE EXCEPTION 'At least one semester subject is required before submitting registration for Mentor approval.';
  END IF;

  SELECT *
    INTO v_wf
    FROM public.student_semester_workflows
   WHERE student_id = v_student.id
     AND semester_no = p_semester_no
   FOR UPDATE;

  IF v_wf.id IS NOT NULL THEN
    -- Recover cleanly if an earlier workflow was approved with 0 subjects and no downstream progress
    v_empty_active_recovery := (
      v_wf.workflow_status = 'ACTIVE'
      AND NOT EXISTS (
        SELECT 1 FROM public.student_subject_records s
         WHERE s.workflow_id = v_wf.id AND s.credit_status <> 'REMOVED'
      )
      AND NOT v_wf.cat1_saved
      AND NOT v_wf.cat2_saved
      AND NOT v_wf.cat3_saved
      AND NOT v_wf.credit_subjects_submitted
      AND NOT v_wf.credit_subjects_approved
      AND NOT v_wf.verification_submitted
      AND NOT v_wf.verification_approved
      AND NOT v_wf.final_ca_submitted
      AND NOT v_wf.final_ca_approved
      AND NOT v_wf.sgi_submitted
      AND NOT v_wf.sgi_approved
    );

    IF v_wf.workflow_status <> 'REJECTED' AND NOT v_empty_active_recovery THEN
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
      'year_label', v_student.year_label,
      'rule_version', v_rule.version_number,
      'cat1_max_marks', v_rule.cat1_max_marks,
      'cat2_max_marks', v_rule.cat2_max_marks,
      'cat3_max_marks', v_rule.cat3_max_marks,
      'ca_max_marks', v_rule.ca_max_marks,
      'resubmitted', v_resubmitted,
      'subjects', v_subjects_payload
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
    v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') submitted Semester ' || p_semester_no::text || ' registration (' || jsonb_array_length(v_subjects_payload)::text || ' subject(s)).',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf_id,
    'request_id', v_req_id,
    'workflow_status', 'PENDING_REGISTRATION_APPROVAL',
    'rule_version', v_rule.version_number,
    'resubmitted', v_resubmitted,
    'subject_count', jsonb_array_length(v_subjects_payload)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_student_semester(integer, text, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_student_semester(integer, text, text, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Update decide_academic_approval: Materialize Submitted Subjects & Fail
--    Closed if Zero Subjects Exist on SEMESTER_REGISTRATION Approval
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
        -- Fallback: load from public.subjects catalog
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

REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Delete Unapproved / Stuck-Empty Unstarted Semester Registration Workflow
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_unapproved_semester_workflow(
  p_workflow_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status = 'FINALIZED'
     OR v_wf.cat1_saved
     OR v_wf.cat2_saved
     OR v_wf.cat3_saved
     OR v_wf.credit_subjects_submitted
     OR v_wf.credit_subjects_approved
     OR v_wf.verification_submitted
     OR v_wf.verification_approved
     OR v_wf.final_ca_submitted
     OR v_wf.final_ca_approved
     OR v_wf.sgi_submitted
     OR v_wf.sgi_approved THEN
    RAISE EXCEPTION 'Only unstarted semester registrations can be deleted.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.student_subject_records s
     WHERE s.workflow_id = v_wf.id AND s.credit_status <> 'REMOVED'
  ) THEN
    RAISE EXCEPTION 'Semester with registered subjects cannot be deleted directly.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.student_academics sa
     WHERE sa.student_id = v_wf.student_id AND sa.semester_no = v_wf.semester_no
  ) THEN
    RAISE EXCEPTION 'Semester with academic history cannot be deleted.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.student_semester_documents doc
     WHERE doc.workflow_id = v_wf.id
  ) THEN
    RAISE EXCEPTION 'Semester with uploaded documents cannot be deleted.';
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    auth.uid(),
    v_wf.roll_no,
    'student',
    'ACADEMIC_SEMESTER_REGISTRATION_DELETED',
    'SEMESTER_WORKFLOW',
    v_wf.id::text,
    'Student deleted unstarted semester registration workflow',
    jsonb_build_object('semester_no', v_wf.semester_no, 'previous_status', v_wf.workflow_status)
  );

  DELETE FROM public.student_semester_workflows WHERE id = v_wf.id;

  RETURN jsonb_build_object('ok', TRUE, 'workflow_id', v_wf.id, 'semester_no', v_wf.semester_no);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_unapproved_semester_workflow(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_unapproved_semester_workflow(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Student Coding Profiles Connect & Disconnect RPCs
--    (Preserves direct table SELECT-only client security for snapshot integrity)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.connect_student_coding_profile(
  p_platform text,
  p_profile_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_platform text := TRIM(COALESCE(p_platform, ''));
  v_raw_url text := TRIM(COALESCE(p_profile_url, ''));
  v_after_host text;
  v_host text;
  v_path text;
  v_segments text[];
  v_username text;
  v_canonical_url text;
  v_row public.coding_profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_platform NOT IN ('LeetCode', 'HackerRank', 'GitHub') THEN
    RAISE EXCEPTION 'Unsupported coding platform "%".', v_platform;
  END IF;

  IF v_raw_url = '' THEN
    RAISE EXCEPTION 'Enter your % profile URL.', v_platform;
  END IF;
  IF v_raw_url ~ '\s' THEN
    RAISE EXCEPTION '% profile URL cannot contain spaces.', v_platform;
  END IF;
  IF v_raw_url ~* '(token=|access_token=|password=|cookie=)' THEN
    RAISE EXCEPTION 'Do not include access tokens, passwords, or credentials in your profile URL.';
  END IF;
  IF v_raw_url !~* '^https://' THEN
    RAISE EXCEPTION 'Only HTTPS % profile URLs are permitted.', v_platform;
  END IF;

  v_after_host := regexp_replace(v_raw_url, '^https://', '', 'i');
  v_after_host := split_part(split_part(v_after_host, '?', 1), '#', 1);
  v_host := LOWER(regexp_replace(split_part(v_after_host, '/', 1), '^www\.', ''));
  v_path := regexp_replace(substring(v_after_host from length(split_part(v_after_host, '/', 1)) + 2), '^/+|/+$', '', 'g');
  v_segments := CASE WHEN v_path = '' THEN ARRAY[]::text[] ELSE string_to_array(v_path, '/') END;

  IF v_platform = 'LeetCode' THEN
    IF v_host <> 'leetcode.com' THEN
      RAISE EXCEPTION 'LeetCode profile URL must belong to leetcode.com.';
    END IF;
    IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'u' THEN
      v_username := v_segments[2];
    ELSIF array_length(v_segments, 1) = 1 THEN
      v_username := v_segments[1];
    ELSE
      RAISE EXCEPTION 'Use a valid LeetCode profile URL such as https://leetcode.com/u/your_username/.';
    END IF;

    IF LOWER(v_username) = ANY(ARRAY['problems','problemset','explore','contest','discuss','interview','playground','submissions','accounts','login','signup','graphql','api'])
       OR v_username !~ '^[A-Za-z0-9_-]{2,40}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported LeetCode username in profile URL.';
    END IF;
    v_canonical_url := 'https://leetcode.com/u/' || v_username || '/';

  ELSIF v_platform = 'HackerRank' THEN
    IF v_host <> 'hackerrank.com' THEN
      RAISE EXCEPTION 'HackerRank profile URL must belong to hackerrank.com.';
    END IF;
    IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'profile' THEN
      v_username := v_segments[2];
    ELSIF array_length(v_segments, 1) = 1 THEN
      v_username := v_segments[1];
    ELSE
      RAISE EXCEPTION 'Use a valid HackerRank profile URL such as https://www.hackerrank.com/profile/your_username.';
    END IF;

    IF LOWER(v_username) = ANY(ARRAY['domains','contests','challenges','skills-verification','auth','login','signup','dashboard','apply','jobs','rest'])
       OR v_username !~ '^[A-Za-z0-9_.-]{2,40}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported HackerRank username in profile URL.';
    END IF;
    v_canonical_url := 'https://www.hackerrank.com/profile/' || v_username;

  ELSE
    IF v_host <> 'github.com' THEN
      RAISE EXCEPTION 'GitHub profile URL must belong to github.com.';
    END IF;
    IF array_length(v_segments, 1) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'Provide your GitHub profile URL (https://github.com/your-username), not a repository URL.';
    END IF;
    v_username := v_segments[1];
    IF LOWER(v_username) = ANY(ARRAY['settings','features','explore','topics','trending','collections','events','sponsors','marketplace','notifications','issues','pulls','new','orgs','login','signup','join','pricing','security','about'])
       OR v_username !~ '^[a-zA-Z0-9]([a-zA-Z0-9]|-[a-zA-Z0-9]){0,38}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported GitHub username in profile URL.';
    END IF;
    v_canonical_url := 'https://github.com/' || v_username;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.coding_profiles cp
     WHERE cp.platform = v_platform
       AND LOWER(cp.username) = LOWER(v_username)
       AND cp.student_id <> v_student.id
  ) THEN
    RAISE EXCEPTION 'This % handle (@%) is already linked to another student account.', v_platform, v_username;
  END IF;

  INSERT INTO public.coding_profiles (
    student_id, student_roll, platform, profile_url, username,
    sync_status, snapshot_data, last_attempted_sync_at, last_successful_sync_at,
    next_scheduled_sync_at, last_error, updated_at
  ) VALUES (
    v_student.id,
    COALESCE(v_student.roll_no, v_student.identifier),
    v_platform,
    v_canonical_url,
    v_username,
    'Connected',
    NULL,
    NULL,
    NULL,
    NOW() + interval '24 hours',
    NULL,
    NOW()
  )
  ON CONFLICT (student_id, platform) DO UPDATE
  SET student_roll = EXCLUDED.student_roll,
      profile_url = EXCLUDED.profile_url,
      username = EXCLUDED.username,
      sync_status = 'Connected',
      snapshot_data = NULL,
      last_attempted_sync_at = NULL,
      last_successful_sync_at = NULL,
      next_scheduled_sync_at = NOW() + interval '24 hours',
      last_error = NULL,
      updated_at = NOW()
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_student.id,
    COALESCE(v_student.roll_no, v_student.identifier),
    'student',
    'CODING_PROFILE_CONNECTED',
    'CODING_PROFILE',
    v_row.id::text,
    v_platform || ' URL connected by student',
    jsonb_build_object('platform', v_platform, 'username', v_username, 'profile_url', v_canonical_url)
  );

  RETURN to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.connect_student_coding_profile(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.connect_student_coding_profile(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.disconnect_student_coding_profile(
  p_platform text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_platform text := TRIM(COALESCE(p_platform, ''));
  v_deleted integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_platform NOT IN ('LeetCode', 'HackerRank', 'GitHub') THEN
    RAISE EXCEPTION 'Unsupported coding platform "%".', v_platform;
  END IF;

  DELETE FROM public.coding_profiles
   WHERE student_id = v_student.id
     AND platform = v_platform;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted > 0 THEN
    INSERT INTO public.audit_logs (
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
    ) VALUES (
      v_student.id,
      COALESCE(v_student.roll_no, v_student.identifier),
      'student',
      'CODING_PROFILE_DISCONNECTED',
      'CODING_PROFILE',
      v_student.id::text || ':' || v_platform,
      v_platform || ' URL disconnected by student',
      jsonb_build_object('platform', v_platform)
    );
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'platform', v_platform, 'removed', v_deleted > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.disconnect_student_coding_profile(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.disconnect_student_coding_profile(text) TO authenticated;
