-- ============================================================================
-- SGI 2.0 — 0026: Strict Academic Year -> Batch -> Semester Hierarchy &
--                  SGI / SAP / Attendance Semester Creation Gating
-- Depends on 202612060001–202612060025 (forward-only migration).
-- ============================================================================

-- 1. Require Academic Year Before Creating or Updating Any Batch
CREATE OR REPLACE FUNCTION public.tg_enforce_batch_academic_year()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ay public.academic_years%ROWTYPE;
BEGIN
  IF NEW.academic_year_id IS NULL THEN
    RAISE EXCEPTION 'Academic Year is required before creating or updating a batch.';
  END IF;

  SELECT *
    INTO v_ay
    FROM public.academic_years
   WHERE id = NEW.academic_year_id;

  IF v_ay.id IS NULL THEN
    RAISE EXCEPTION 'Referenced Academic Year (%) does not exist. Create an Academic Year first.', NEW.academic_year_id;
  END IF;

  NEW.batch_no := UPPER(TRIM(COALESCE(NEW.batch_no, '')));
  IF NEW.batch_no = '' THEN
    RAISE EXCEPTION 'Batch identifier is required.';
  END IF;

  NEW.academic_year_label := v_ay.label;
  IF NEW.semester_no IS NULL OR NEW.semester_no < 1 OR NEW.semester_no > 8 THEN
    NEW.semester_no := 1;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_enforce_batch_academic_year()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_batch_academic_year ON public.batches;
CREATE TRIGGER trg_enforce_batch_academic_year
  BEFORE INSERT OR UPDATE OF batch_no, academic_year_id, academic_year_label
  ON public.batches
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enforce_batch_academic_year();

-- 2. Require Batch + Academic Year Link & Fetch Dates When Creating Semesters
--    Note: Closing a semester remains strictly manual by Admin; end_date is tentative.
CREATE OR REPLACE FUNCTION public.tg_enforce_semester_batch_link()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch_norm text := UPPER(TRIM(COALESCE(NEW.batch_no, '')));
  v_batch public.batches%ROWTYPE;
  v_ay public.academic_years%ROWTYPE;
BEGIN
  IF v_batch_norm = '' OR v_batch_norm = 'ALL' THEN
    RAISE EXCEPTION 'Batch must be selected before creating a semester.';
  END IF;

  SELECT *
    INTO v_batch
    FROM public.batches
   WHERE UPPER(TRIM(batch_no)) = v_batch_norm
   LIMIT 1;

  IF v_batch.id IS NULL THEN
    RAISE EXCEPTION 'Batch "%" does not exist. Create the Academic Year and Batch before provisioning a semester.', NEW.batch_no;
  END IF;

  IF COALESCE(NEW.academic_year_id, v_batch.academic_year_id) IS NOT NULL THEN
    SELECT *
      INTO v_ay
      FROM public.academic_years
     WHERE id = COALESCE(NEW.academic_year_id, v_batch.academic_year_id);
  ELSE
    SELECT *
      INTO v_ay
      FROM public.academic_years
     WHERE TRIM(label) = TRIM(COALESCE(NULLIF(NEW.academic_year_label, ''), v_batch.academic_year_label))
     LIMIT 1;
  END IF;

  IF v_ay.id IS NULL THEN
    RAISE EXCEPTION 'Linked Academic Year for batch "%" was not found. Create an Academic Year first.', v_batch.batch_no;
  END IF;

  NEW.batch_no := v_batch.batch_no;
  NEW.academic_year_id := v_ay.id;
  NEW.academic_year_label := v_ay.label;
  NEW.department := COALESCE(NULLIF(TRIM(COALESCE(NEW.department, '')), ''), v_batch.department);
  NEW.start_date := COALESCE(NEW.start_date, v_ay.start_date);
  NEW.end_date := COALESCE(NEW.end_date, v_ay.end_date);

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_enforce_semester_batch_link()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_semester_batch_link ON public.semesters;
CREATE TRIGGER trg_enforce_semester_batch_link
  BEFORE INSERT OR UPDATE OF batch_no, academic_year_id, academic_year_label, department, start_date, end_date
  ON public.semesters
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enforce_semester_batch_link();

-- 3. Gate SGI Semester Registration (`register_student_semester`):
--    Require an existing OPEN row in `public.semesters` for the student's batch & semester.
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
  v_sem public.semesters%ROWTYPE;
  v_sem_other public.semesters%ROWTYPE;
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

  IF TRIM(COALESCE(v_student.batch_no, '')) = '' OR UPPER(TRIM(v_student.batch_no)) = 'ALL' THEN
    RAISE EXCEPTION 'Your student profile is not assigned to an institutional batch yet.';
  END IF;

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
      RAISE EXCEPTION 'Semester % for batch % is %. SGI semester registration is closed.', p_semester_no, v_student.batch_no, v_sem_other.status;
    END IF;

    RAISE EXCEPTION 'Semester % has not been created by Admin for batch %. SGI semester registration is unavailable until Admin creates and opens the semester.', p_semester_no, v_student.batch_no;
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

  v_year_label := COALESCE(NULLIF(TRIM(v_sem.academic_year_label), ''), v_year_label, '2026-2027');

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

-- 4. Gate Attendance Session Marking (`mentor_mark_attendance_session`):
--    Require an existing OPEN row in `public.semesters` for (p_batch_no, p_semester_no).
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
  v_sem public.semesters%ROWTYPE;
  v_sem_other public.semesters%ROWTYPE;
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

  SELECT *
    INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;

  IF v_sem.id IS NULL THEN
    SELECT *
      INTO v_sem_other
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
       AND s.semester_no = p_semester_no
     ORDER BY s.updated_at DESC
     LIMIT 1;

    IF v_sem_other.id IS NOT NULL THEN
      RAISE EXCEPTION 'Attendance blocked: Semester % for batch "%" is %. Reopen the semester manually to record attendance.', p_semester_no, p_batch_no, v_sem_other.status;
    END IF;

    RAISE EXCEPTION 'Attendance blocked: Semester % has not been created by Admin for batch "%". Create and open the semester first.', p_semester_no, p_batch_no;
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
      p_batch_no,
      COALESCE(NULLIF(TRIM(COALESCE(p_department, '')), ''), v_sem.department),
      COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), p_academic_year),
      p_semester_no,
      p_session_date,
      p_period_no,
      p_half_day_slot,
      p_subject_code,
      'CONDUCTED',
      COALESCE(v_caller.mentor_code, v_caller.identifier),
      v_effective_locked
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
    jsonb_build_object('batch_no', p_batch_no, 'semester_no', p_semester_no, 'locked', v_effective_locked, 'marked_count', v_marked_count)
  );

  RETURN jsonb_build_object('session_id', v_session_id, 'marked_count', v_marked_count, 'locked', v_effective_locked);
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  TO authenticated;

-- 5. Gate Student OD Requests & SAP Submissions Against Created OPEN Batch Semesters
CREATE OR REPLACE FUNCTION public.tg_enforce_od_request_open_semester()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_student FROM public.profiles WHERE id = NEW.student_id;
  IF v_student.id IS NULL OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Active student profile required for OD submission.';
  END IF;

  IF TRIM(COALESCE(v_student.batch_no, '')) = '' OR UPPER(TRIM(v_student.batch_no)) = 'ALL' THEN
    RAISE EXCEPTION 'Student batch is not assigned; OD attendance requests cannot be submitted.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student.batch_no))
       AND s.status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'No OPEN semester has been created by Admin for batch "%". Attendance/OD requests are unavailable until a semester is created and OPEN.', v_student.batch_no;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_enforce_od_request_open_semester()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_od_request_open_semester ON public.od_requests;
CREATE TRIGGER trg_enforce_od_request_open_semester
  BEFORE INSERT
  ON public.od_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enforce_od_request_open_semester();

CREATE OR REPLACE FUNCTION public.tg_enforce_sap_open_semester()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_student FROM public.profiles WHERE id = NEW.student_id;
  IF v_student.id IS NULL OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Active student profile required for SAP submission.';
  END IF;

  IF TRIM(COALESCE(v_student.batch_no, '')) = '' OR UPPER(TRIM(v_student.batch_no)) = 'ALL' THEN
    RAISE EXCEPTION 'Student batch is not assigned; SAP requests cannot be submitted.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_student.batch_no))
       AND s.semester_no = NEW.semester_no
       AND s.status = 'OPEN'
  ) THEN
    RAISE EXCEPTION 'Semester % has not been created and opened by Admin for batch "%". Students cannot submit SAP requests yet.', NEW.semester_no, v_student.batch_no;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_enforce_sap_open_semester()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_enforce_sap_open_semester ON public.sap_submissions;
CREATE TRIGGER trg_enforce_sap_open_semester
  BEFORE INSERT
  ON public.sap_submissions
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enforce_sap_open_semester();
