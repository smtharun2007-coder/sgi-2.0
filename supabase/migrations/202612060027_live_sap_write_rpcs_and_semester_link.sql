-- ============================================================================
-- SGI 2.0 — 0027: Live SAP Write RPCs Linked to Admin Institutional Semesters
-- Depends on 202612060001–202612060026 (forward-only migration).
-- ============================================================================

-- 1. Extend `public.sap_submissions` with Admin semester link & activity details
ALTER TABLE public.sap_submissions
  ADD COLUMN IF NOT EXISTS semester_id uuid REFERENCES public.semesters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS rule_id text,
  ADD COLUMN IF NOT EXISTS pacc_activity_type text,
  ADD COLUMN IF NOT EXISTS organizer_details text,
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS end_date date,
  ADD COLUMN IF NOT EXISTS is_multi_day boolean NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS duration_days integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS is_physical boolean NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS suggested_points numeric(6,2),
  ADD COLUMN IF NOT EXISTS claim_difference_reason text,
  ADD COLUMN IF NOT EXISTS clarification_response text,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_sap_sub_semester_id
  ON public.sap_submissions (semester_id, status);

-- 2. Student SAP Activity Submission RPC
--    Requires active student, assigned active mentor, valid Google Drive proof link,
--    and an OPEN semester created by Admin for the student's batch & semester.
CREATE OR REPLACE FUNCTION public.submit_student_sap_activity(
  p_semester_no integer,
  p_category_number integer,
  p_event_title text,
  p_description text,
  p_claimed_points numeric,
  p_proof_url text,
  p_rule_id text DEFAULT NULL,
  p_pacc_activity_type text DEFAULT NULL,
  p_organizer_details text DEFAULT NULL,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_is_multi_day boolean DEFAULT FALSE,
  p_is_physical boolean DEFAULT TRUE,
  p_suggested_points numeric DEFAULT NULL,
  p_claim_difference_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_sem_other public.semesters%ROWTYPE;
  v_title text := TRIM(COALESCE(p_event_title, ''));
  v_desc text := TRIM(COALESCE(p_description, ''));
  v_proof text := TRIM(COALESCE(p_proof_url, ''));
  v_claimed numeric(6,2) := ROUND(COALESCE(p_claimed_points, 0), 2);
  v_suggested numeric(6,2) := CASE WHEN p_suggested_points IS NOT NULL THEN ROUND(p_suggested_points, 2) ELSE NULL END;
  v_start date;
  v_end date;
  v_duration integer := 1;
  v_sub_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF TRIM(COALESCE(v_student.batch_no, '')) = '' OR UPPER(TRIM(v_student.batch_no)) = 'ALL' THEN
    RAISE EXCEPTION 'Your profile must be assigned to a batch before submitting SAP activities.';
  END IF;

  IF p_semester_no IS NULL OR p_semester_no < 1 OR p_semester_no > 8 THEN
    RAISE EXCEPTION 'Semester number must be between 1 and 8.';
  END IF;

  IF p_category_number IS NULL OR p_category_number < 1 OR p_category_number > 9 THEN
    RAISE EXCEPTION 'SAP category number must be between 1 and 9.';
  END IF;

  -- Link strictly to Admin-created OPEN semester for student's batch & department
  SELECT *
    INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student.batch_no))
     AND s.semester_no = p_semester_no
     AND (
       TRIM(COALESCE(v_student.department, '')) = ''
       OR UPPER(TRIM(s.department)) IN (UPPER(TRIM(v_student.department)), 'ALL')
     )
     AND s.status = 'OPEN'
   ORDER BY (UPPER(TRIM(s.department)) = UPPER(TRIM(COALESCE(v_student.department, '')))) DESC,
            s.updated_at DESC
   LIMIT 1;

  IF v_sem.id IS NULL THEN
    SELECT *
      INTO v_sem_other
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student.batch_no))
       AND s.semester_no = p_semester_no
       AND (
         TRIM(COALESCE(v_student.department, '')) = ''
         OR UPPER(TRIM(s.department)) IN (UPPER(TRIM(v_student.department)), 'ALL')
       )
     ORDER BY s.updated_at DESC
     LIMIT 1;

    IF v_sem_other.id IS NOT NULL THEN
      RAISE EXCEPTION 'Semester % for batch "%" is %. SAP submissions are closed.', p_semester_no, v_student.batch_no, v_sem_other.status;
    END IF;

    RAISE EXCEPTION 'Semester % has not been created by Admin for batch "%". Students cannot submit SAP activities until Admin creates and opens the semester.', p_semester_no, v_student.batch_no;
  END IF;

  IF v_student.assigned_mentor_id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor is required before submitting SAP activities.';
  END IF;

  SELECT * INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id
     AND role = 'mentor'
     AND account_status = 'Active';
  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor account is inactive or missing.';
  END IF;

  IF v_title = '' THEN
    RAISE EXCEPTION 'Event / Activity title is required.';
  END IF;

  IF v_desc = '' THEN
    RAISE EXCEPTION 'Activity description is required.';
  END IF;

  IF v_claimed < 0 OR v_claimed > 750 THEN
    RAISE EXCEPTION 'Claimed SAP points must be between 0 and 750.';
  END IF;

  IF p_category_number IN (2, 6) AND NOT COALESCE(p_is_physical, FALSE) THEN
    RAISE EXCEPTION 'Category % requires confirmed physical participation under KEC SAP rules.', p_category_number;
  END IF;

  IF v_proof !~* '^https://(drive|docs)\.google\.com/' THEN
    RAISE EXCEPTION 'Supporting proof must be a valid HTTPS Google Drive or Google Docs link.';
  END IF;

  IF p_category_number <> 9 AND v_suggested IS NOT NULL AND v_claimed <> v_suggested
     AND LENGTH(TRIM(COALESCE(p_claim_difference_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Explain why your claimed points differ from the suggested points (minimum 5 characters).';
  END IF;

  v_start := COALESCE(p_start_date, v_sem.start_date);
  v_end := CASE WHEN COALESCE(p_is_multi_day, FALSE) THEN COALESCE(p_end_date, v_start) ELSE v_start END;
  IF v_end < v_start THEN
    RAISE EXCEPTION 'Event end date cannot be earlier than start date.';
  END IF;
  v_duration := GREATEST(1, (v_end - v_start) + 1);

  INSERT INTO public.sap_submissions (
    student_id,
    student_roll,
    semester_id,
    academic_year,
    semester_no,
    category_number,
    event_title,
    description,
    rule_id,
    pacc_activity_type,
    organizer_details,
    start_date,
    end_date,
    is_multi_day,
    duration_days,
    is_physical,
    suggested_points,
    claimed_points,
    claim_difference_reason,
    proof_url,
    status,
    assigned_mentor
  ) VALUES (
    v_student.id,
    COALESCE(v_student.roll_no, v_student.identifier),
    v_sem.id,
    v_sem.academic_year_label,
    v_sem.semester_no,
    p_category_number,
    v_title,
    v_desc,
    NULLIF(TRIM(COALESCE(p_rule_id, '')), ''),
    NULLIF(TRIM(COALESCE(p_pacc_activity_type, '')), ''),
    NULLIF(TRIM(COALESCE(p_organizer_details, '')), ''),
    v_start,
    v_end,
    COALESCE(p_is_multi_day, FALSE),
    v_duration,
    COALESCE(p_is_physical, TRUE),
    v_suggested,
    v_claimed,
    NULLIF(TRIM(COALESCE(p_claim_difference_reason, '')), ''),
    v_proof,
    'PENDING',
    COALESCE(v_mentor.mentor_code, v_mentor.identifier)
  )
  RETURNING id INTO v_sub_id;

  PERFORM public.emit_workflow_notification(
    v_mentor.id,
    'mentor',
    'SAP_SUBMISSION',
    v_sub_id::text,
    'sap-sub:' || v_sub_id::text,
    'New SAP Activity Submission',
    v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') submitted "' || v_title || '" (' || v_claimed::text || ' pts) for Semester ' || v_sem.semester_no::text || '.',
    'SAP_SUBMISSION',
    '/mentor/sap'
  );

  RETURN jsonb_build_object(
    'id', v_sub_id,
    'semester_id', v_sem.id,
    'academic_year', v_sem.academic_year_label,
    'semester_no', v_sem.semester_no,
    'status', 'PENDING'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_sap_activity(
  integer, integer, text, text, numeric, text, text, text, text, date, date, boolean, boolean, numeric, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_student_sap_activity(
  integer, integer, text, text, numeric, text, text, text, text, date, date, boolean, boolean, numeric, text
) TO authenticated;

-- 3. Student Clarification Response RPC
CREATE OR REPLACE FUNCTION public.respond_sap_clarification(
  p_submission_id uuid,
  p_message text,
  p_updated_proof_url text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_sub public.sap_submissions%ROWTYPE;
  v_msg text := TRIM(COALESCE(p_message, ''));
  v_proof text := NULLIF(TRIM(COALESCE(p_updated_proof_url, '')), '');
  v_mentor_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  SELECT * INTO v_sub
    FROM public.sap_submissions
   WHERE id = p_submission_id
     AND student_id = v_student.id
   FOR UPDATE;

  IF v_sub.id IS NULL THEN
    RAISE EXCEPTION 'SAP submission not found.';
  END IF;
  IF v_sub.status <> 'CLARIFICATION_REQUESTED' THEN
    RAISE EXCEPTION 'Only submissions with CLARIFICATION_REQUESTED status can receive a clarification reply.';
  END IF;
  IF LENGTH(v_msg) < 3 THEN
    RAISE EXCEPTION 'Provide clarification details (minimum 3 characters).';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student.batch_no))
       AND s.semester_no = v_sub.semester_no
       AND s.status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Semester % for batch "%" is not OPEN; clarification submissions are closed.', v_sub.semester_no, v_student.batch_no;
  END IF;

  IF v_proof IS NOT NULL AND v_proof !~* '^https://(drive|docs)\.google\.com/' THEN
    RAISE EXCEPTION 'Updated proof must be a valid HTTPS Google Drive or Google Docs link.';
  END IF;

  UPDATE public.sap_submissions
     SET status = 'PENDING',
         clarification_response = v_msg,
         proof_url = COALESCE(v_proof, proof_url),
         updated_at = NOW()
   WHERE id = v_sub.id;

  v_mentor_id := v_student.assigned_mentor_id;
  IF v_mentor_id IS NOT NULL THEN
    PERFORM public.emit_workflow_notification(
      v_mentor_id,
      'mentor',
      'SAP_CLARIFICATION',
      v_sub.id::text,
      'sap-clar:' || v_sub.id::text || ':' || EXTRACT(EPOCH FROM NOW())::bigint::text,
      'SAP Clarification Submitted',
      v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') replied to your SAP clarification for "' || v_sub.event_title || '".',
      'SAP_SUBMISSION',
      '/mentor/sap'
    );
  END IF;

  RETURN jsonb_build_object('id', v_sub.id, 'status', 'PENDING');
END;
$$;

REVOKE ALL ON FUNCTION public.respond_sap_clarification(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.respond_sap_clarification(uuid, text, text)
  TO authenticated;

-- 4. Mentor / Admin SAP Decision RPC
CREATE OR REPLACE FUNCTION public.decide_sap_submission(
  p_submission_id uuid,
  p_decision text,
  p_awarded_points numeric DEFAULT 0,
  p_remarks text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sub public.sap_submissions%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_remarks text := TRIM(COALESCE(p_remarks, ''));
  v_awarded numeric(6,2) := ROUND(COALESCE(p_awarded_points, 0), 2);
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_sub FROM public.sap_submissions WHERE id = p_submission_id FOR UPDATE;
  IF v_sub.id IS NULL THEN
    RAISE EXCEPTION 'SAP submission not found.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_sub.student_id;
  IF v_caller.role = 'mentor' AND v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
    RAISE EXCEPTION 'Forbidden: Mentors may only review SAP submissions for their assigned students.';
  END IF;

  IF v_decision NOT IN ('APPROVED', 'REJECTED', 'CLARIFICATION_REQUESTED') THEN
    RAISE EXCEPTION 'Invalid SAP decision "%". Use APPROVED, REJECTED, or CLARIFICATION_REQUESTED.', v_decision;
  END IF;

  IF v_decision = 'APPROVED' THEN
    IF v_awarded < 0 OR v_awarded > 750 THEN
      RAISE EXCEPTION 'Awarded SAP points must be between 0 and 750.';
    END IF;
    IF (v_sub.category_number = 9 OR v_awarded <> v_sub.claimed_points) AND LENGTH(v_remarks) < 3 THEN
      RAISE EXCEPTION 'Provide remarks (minimum 3 characters) for PaCC manual awards or point overrides.';
    END IF;
  ELSE
    v_awarded := 0;
    IF LENGTH(v_remarks) < 3 THEN
      RAISE EXCEPTION 'Provide remarks (minimum 3 characters) when rejecting or requesting clarification.';
    END IF;
  END IF;

  UPDATE public.sap_submissions
     SET status = v_decision,
         awarded_points = CASE WHEN v_decision = 'APPROVED' THEN v_awarded ELSE NULL END,
         mentor_remarks = NULLIF(v_remarks, ''),
         reviewed_by = v_caller.id,
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_sub.id;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_identifier,
    actor_role,
    action,
    entity_type,
    entity_id,
    previous_value,
    updated_value,
    reason
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    'SAP_DECISION_' || v_decision,
    'SAP_SUBMISSION',
    v_sub.id::text,
    jsonb_build_object('status', v_sub.status, 'awarded_points', v_sub.awarded_points),
    jsonb_build_object('status', v_decision, 'awarded_points', CASE WHEN v_decision = 'APPROVED' THEN v_awarded ELSE NULL END),
    COALESCE(NULLIF(v_remarks, ''), 'SAP review decision')
  );

  PERFORM public.emit_workflow_notification(
    v_sub.student_id,
    'student',
    'SAP_REVIEW',
    v_sub.id::text,
    'sap-rev:' || v_sub.id::text || ':' || v_decision,
    'SAP Submission ' || INITCAP(REPLACE(LOWER(v_decision), '_', ' ')),
    '"' || v_sub.event_title || '" (Sem ' || v_sub.semester_no::text || ') was marked ' || REPLACE(v_decision, '_', ' ') || CASE WHEN v_decision = 'APPROVED' THEN ' with ' || v_awarded::text || ' pt(s).' ELSE '.' END,
    'SAP_REVIEW',
    '/achievements/sap'
  );

  RETURN jsonb_build_object(
    'id', v_sub.id,
    'status', v_decision,
    'awarded_points', CASE WHEN v_decision = 'APPROVED' THEN v_awarded ELSE NULL END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.decide_sap_submission(uuid, text, numeric, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_sap_submission(uuid, text, numeric, text)
  TO authenticated;
