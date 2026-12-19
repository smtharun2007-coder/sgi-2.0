-- ============================================================================
-- Migration 0037: Fixed Internal / Non-Internal Flag on Subject Catalog & Default Ordering
-- ============================================================================
-- 1. Adds is_internal boolean NOT NULL DEFAULT TRUE on public.subjects so Admin
--    can explicitly fix each subject as INTERNAL (TRUE) or NON INTERNAL (FALSE).
-- 2. Updates parse_semester_registration_subjects so institutional catalog
--    subjects inherit/enforce Admin's is_internal value and return subjects sorted
--    Internal first (credits DESC, code ASC), then Non-Internal (credits DESC, code ASC).
-- 3. Updates decide_academic_approval fallback catalog insert to read
--    public.subjects.is_internal instead of hardcoding TRUE, while preserving all
--    0036 legacy auto-finalization and 0023 subject materialization behavior.
-- ============================================================================

ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS is_internal boolean NOT NULL DEFAULT TRUE;

UPDATE public.subjects
   SET is_internal = FALSE
 WHERE LOWER(TRIM(subject_type)) = 'lab';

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
  v_catalog_is_internal boolean;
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

        IF EXISTS (
          SELECT 1
            FROM public.subjects subj
           WHERE UPPER(TRIM(subj.code)) = v_code
             AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
             AND subj.semester_no = p_semester_no
             AND (
               UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
               OR UPPER(TRIM(subj.batch_no)) = 'ALL'
             )
             AND COALESCE(subj.attendance_only, FALSE) = TRUE
        ) THEN
          RAISE EXCEPTION 'Subject % is attendance-only and cannot be registered for academic mark calculations.', v_code;
        END IF;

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

        v_subject_id := NULL;
        v_catalog_is_internal := NULL;

        SELECT subj.id, COALESCE(subj.is_internal, subj.subject_type <> 'Lab')
          INTO v_subject_id, v_catalog_is_internal
          FROM public.subjects subj
         WHERE subj.is_active = TRUE
           AND COALESCE(subj.attendance_only, FALSE) = FALSE
           AND UPPER(TRIM(subj.code)) = v_code
           AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
           AND subj.semester_no = p_semester_no
           AND (
             UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
             OR UPPER(TRIM(subj.batch_no)) = 'ALL'
           )
         ORDER BY CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))) THEN 0 ELSE 1 END, subj.id
         LIMIT 1;

        IF v_subject_id IS NOT NULL AND v_catalog_is_internal IS NOT NULL THEN
          v_is_internal := v_catalog_is_internal;
        END IF;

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

      SELECT COALESCE(
        jsonb_agg(
          item
          ORDER BY
            COALESCE((item->>'is_internal')::boolean, TRUE) DESC,
            COALESCE((item->>'credits')::integer, 0) DESC,
            UPPER(TRIM(COALESCE(item->>'code', ''))) ASC
        ),
        '[]'::jsonb
      )
      INTO v_result
      FROM jsonb_array_elements(v_result) AS item;

      RETURN v_result;
    END IF;
  END IF;

  -- Default: resolve strictly from active academic subjects (never attendance_only)
  FOR v_catalog_row IN
    SELECT *
      FROM (
        SELECT DISTINCT ON (UPPER(TRIM(subj.code)))
          subj.id AS subject_id,
          UPPER(TRIM(subj.code)) AS code,
          subj.full_name,
          subj.short_name,
          subj.subject_type,
          subj.credits,
          COALESCE(subj.is_internal, subj.subject_type <> 'Lab') AS is_internal
        FROM public.subjects subj
        WHERE subj.is_active = TRUE
          AND COALESCE(subj.attendance_only, FALSE) = FALSE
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
      ) cat
     ORDER BY
       cat.is_internal DESC,
       cat.credits DESC,
       cat.code ASC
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
         AND v_acad.approval_status = 'PENDING'
         AND v_acad.sgi_grade = 'PENDING'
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
        SELECT ROUND(COALESCE(AVG((final_ca_marks / v_cfg.ca_max) * 100.0), 0), 2)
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

