-- ============================================================================
-- SGI 2.0 — 0033: One-Time Weekly Timetable Lock per Semester, Admin-Approved
-- Weekly Timetable Edit Requests, Upfront Holiday Setup & Day-Order Overrides
-- ============================================================================

-- 1. Track one-time semester weekly timetable finalization/lock per (batch_no, semester_no)
CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable_locks (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no             text NOT NULL,
  department           text NOT NULL DEFAULT '',
  academic_year        text NOT NULL DEFAULT '',
  semester_no          integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  is_locked            boolean NOT NULL DEFAULT TRUE,
  slot_count           integer NOT NULL DEFAULT 0,
  holidays_configured  boolean NOT NULL DEFAULT TRUE,
  holiday_count        integer NOT NULL DEFAULT 0,
  locked_by_id         uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  locked_by_identifier text NOT NULL,
  locked_at            timestamptz NOT NULL DEFAULT NOW(),
  updated_at           timestamptz NOT NULL DEFAULT NOW(),
  UNIQUE (batch_no, semester_no)
);

CREATE INDEX IF NOT EXISTS idx_att_wt_locks_batch_sem
  ON public.attendance_weekly_timetable_locks (batch_no, semester_no, is_locked);

ALTER TABLE public.attendance_weekly_timetable_locks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS att_wt_locks_select_authenticated ON public.attendance_weekly_timetable_locks;
CREATE POLICY att_wt_locks_select_authenticated
  ON public.attendance_weekly_timetable_locks FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.attendance_weekly_timetable_locks FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.attendance_weekly_timetable_locks TO authenticated, service_role;

-- 2. Weekly timetable edit requests (Mentor proposes UPSERT/DELETE after lock; Admin approves)
CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable_change_requests (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no               text NOT NULL,
  department             text NOT NULL DEFAULT '',
  academic_year          text NOT NULL DEFAULT '',
  semester_no            integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  action_type            text NOT NULL CHECK (action_type IN ('UPSERT', 'DELETE')),
  target_slot_id         uuid REFERENCES public.attendance_weekly_timetable(id) ON DELETE SET NULL,
  day_of_week            text NOT NULL CHECK (day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat')),
  period_no              integer NOT NULL CHECK (period_no BETWEEN 1 AND 7),
  start_time             text NOT NULL DEFAULT '',
  end_time               text NOT NULL DEFAULT '',
  subject_code           text NOT NULL DEFAULT '',
  subject_name           text NOT NULL DEFAULT '',
  faculty_name           text NOT NULL DEFAULT '',
  room                   text NOT NULL DEFAULT '',
  reason                 text NOT NULL,
  requested_by_id        uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  requested_by_identifier text NOT NULL,
  status                 text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  admin_remarks          text,
  reviewed_by_admin_id   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_by_identifier text,
  reviewed_at            timestamptz,
  created_at             timestamptz NOT NULL DEFAULT NOW(),
  updated_at             timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_wt_change_requests_status
  ON public.attendance_weekly_timetable_change_requests (status, batch_no, semester_no, created_at DESC);

ALTER TABLE public.attendance_weekly_timetable_change_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS att_wt_change_req_select_authenticated ON public.attendance_weekly_timetable_change_requests;
CREATE POLICY att_wt_change_req_select_authenticated
  ON public.attendance_weekly_timetable_change_requests FOR SELECT
  TO authenticated
  USING (true);

REVOKE ALL ON TABLE public.attendance_weekly_timetable_change_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.attendance_weekly_timetable_change_requests TO authenticated, service_role;

-- 3. Finalize (one-time lock) weekly timetable for a batch & semester
DROP FUNCTION IF EXISTS public.finalize_live_weekly_timetable(text, integer);
CREATE OR REPLACE FUNCTION public.finalize_live_weekly_timetable(
  p_batch_no text,
  p_semester_no integer,
  p_confirm_no_holidays boolean DEFAULT FALSE
)
RETURNS public.attendance_weekly_timetable_locks
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_slot_count integer := 0;
  v_holiday_count integer := 0;
  v_lock public.attendance_weekly_timetable_locks%ROWTYPE;
  v_actor text;
  v_admin RECORD;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = '' OR v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
    END IF;
  END IF;

  IF p_semester_no NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Semester must be between 1 and 8.';
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'Cannot finalize timetable: No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  SELECT COUNT(*) INTO v_slot_count
    FROM public.attendance_weekly_timetable t
   WHERE UPPER(TRIM(t.batch_no)) = v_batch
     AND t.semester_no = p_semester_no;

  IF v_slot_count <= 0 THEN
    RAISE EXCEPTION 'Add at least one Mon–Sat weekly timetable period before finalizing this semester.';
  END IF;

  SELECT COUNT(*) INTO v_holiday_count
    FROM public.attendance_calendar_rules r
   WHERE r.rule_kind = 'HOLIDAY'
     AND (r.batch_no IS NULL OR UPPER(TRIM(r.batch_no)) = v_batch);

  IF v_holiday_count <= 0 AND NOT COALESCE(p_confirm_no_holidays, FALSE) THEN
    RAISE EXCEPTION 'Configure planned holiday dates for this semester (or explicitly confirm 0 holidays) before finalizing.';
  END IF;

  v_actor := COALESCE(NULLIF(TRIM(v_caller.mentor_code), ''), v_caller.identifier);

  INSERT INTO public.attendance_weekly_timetable_locks (
    batch_no, department, academic_year, semester_no, is_locked, slot_count,
    holidays_configured, holiday_count,
    locked_by_id, locked_by_identifier, locked_at, updated_at
  ) VALUES (
    v_batch, COALESCE(v_sem.department, ''), COALESCE(v_sem.academic_year_label, ''),
    p_semester_no, TRUE, v_slot_count,
    TRUE, v_holiday_count,
    v_caller.id, v_actor, NOW(), NOW()
  )
  ON CONFLICT (batch_no, semester_no) DO UPDATE
    SET is_locked = TRUE,
        slot_count = EXCLUDED.slot_count,
        holidays_configured = TRUE,
        holiday_count = EXCLUDED.holiday_count,
        locked_by_id = EXCLUDED.locked_by_id,
        locked_by_identifier = EXCLUDED.locked_by_identifier,
        locked_at = NOW(),
        updated_at = NOW()
  RETURNING * INTO v_lock;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, v_actor, v_caller.role,
    'ATTENDANCE_TIMETABLE_FINALIZED', 'ATTENDANCE_TIMETABLE_LOCK', v_lock.id::text,
    'Finalized weekly timetable once for ' || v_batch || ' Sem ' || p_semester_no::text,
    jsonb_build_object('batch_no', v_batch, 'semester_no', p_semester_no, 'slot_count', v_slot_count, 'is_locked', TRUE)
  );

  FOR v_admin IN
    SELECT id FROM public.profiles WHERE role = 'admin' AND account_status = 'Active'
  LOOP
    PERFORM public.emit_workflow_notification(
      v_admin.id,
      'admin',
      'Attendance',
      v_lock.id::text,
      'tt_finalized_' || v_lock.id::text || '_' || v_admin.id::text,
      'Weekly Timetable Finalized — ' || v_batch || ' Sem ' || p_semester_no::text,
      'Mentor ' || v_actor || ' finalized the semester weekly timetable (' || v_slot_count::text || ' slots). Future changes require Admin approval.',
      'Attendance',
      '/admin/attendance'
    );
  END LOOP;

  RETURN v_lock;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_live_weekly_timetable(text, integer, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finalize_live_weekly_timetable(text, integer, boolean) TO authenticated;

-- 4. Update upsert_live_weekly_timetable_slot to block Mentor edits once locked
CREATE OR REPLACE FUNCTION public.upsert_live_weekly_timetable_slot(
  p_batch_no text,
  p_department text,
  p_academic_year text,
  p_semester_no integer,
  p_day_of_week text,
  p_period_no integer,
  p_start_time text,
  p_end_time text,
  p_subject_code text,
  p_subject_name text,
  p_faculty_name text DEFAULT '',
  p_room text DEFAULT ''
)
RETURNS public.attendance_weekly_timetable
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_saved public.attendance_weekly_timetable%ROWTYPE;
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_day text := INITCAP(LOWER(TRIM(COALESCE(p_day_of_week, ''))));
  v_code text := UPPER(TRIM(COALESCE(p_subject_code, '')));
  v_name text := TRIM(COALESCE(p_subject_name, ''));
  v_period_code text;
  v_is_locked boolean := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
    END IF;
  END IF;

  IF p_semester_no NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Semester must be between 1 and 8.';
  END IF;
  IF v_day NOT IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat') THEN
    RAISE EXCEPTION 'Invalid day_of_week "%". Use Mon..Sat for weekly timetable.', v_day;
  END IF;
  IF p_period_no NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'Weekly timetable supports H1 to H7 only (period 1–7). Use Extra Hours for H8–H10 on specific dates.';
  END IF;
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'Subject code and subject name are required.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.attendance_weekly_timetable_locks l
     WHERE UPPER(TRIM(l.batch_no)) = v_batch
       AND l.semester_no = p_semester_no
       AND l.is_locked = TRUE
  ) INTO v_is_locked;

  IF v_is_locked AND v_caller.role <> 'admin' THEN
    RAISE EXCEPTION 'Weekly timetable is locked for batch "%" semester %. Submit a Weekly Timetable Edit Request for Admin approval.', v_batch, p_semester_no;
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'Timetable blocked: No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  v_period_code := 'H' || p_period_no::text;

  INSERT INTO public.attendance_weekly_timetable (
    batch_no, department, academic_year, semester_no, day_of_week, period_no,
    period_code, start_time, end_time, subject_code, subject_name, faculty_name, room,
    created_by, created_at, updated_at
  ) VALUES (
    v_batch,
    COALESCE(NULLIF(TRIM(COALESCE(p_department, '')), ''), v_sem.department),
    COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), p_academic_year),
    p_semester_no,
    v_day,
    p_period_no,
    v_period_code,
    COALESCE(NULLIF(TRIM(COALESCE(p_start_time, '')), ''), '09:00'),
    COALESCE(NULLIF(TRIM(COALESCE(p_end_time, '')), ''), '09:50'),
    v_code,
    v_name,
    TRIM(COALESCE(p_faculty_name, '')),
    TRIM(COALESCE(p_room, '')),
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    NOW(),
    NOW()
  )
  ON CONFLICT (batch_no, semester_no, day_of_week, period_no) DO UPDATE
    SET department = EXCLUDED.department,
        academic_year = EXCLUDED.academic_year,
        start_time = EXCLUDED.start_time,
        end_time = EXCLUDED.end_time,
        subject_code = EXCLUDED.subject_code,
        subject_name = EXCLUDED.subject_name,
        faculty_name = EXCLUDED.faculty_name,
        room = EXCLUDED.room,
        updated_at = NOW()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_TIMETABLE_UPDATED', 'ATTENDANCE_TIMETABLE', v_saved.id::text,
    v_batch || ' ' || v_day || ' ' || v_period_code,
    jsonb_build_object('batch_no', v_batch, 'semester_no', p_semester_no, 'day', v_day, 'period', v_period_code, 'subject_code', v_code)
  );

  RETURN v_saved;
END;
$$;

-- 5. Update delete_live_weekly_timetable_slot to block Mentor deletions once locked
CREATE OR REPLACE FUNCTION public.delete_live_weekly_timetable_slot(
  p_slot_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_slot public.attendance_weekly_timetable%ROWTYPE;
  v_is_locked boolean := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_slot FROM public.attendance_weekly_timetable WHERE id = p_slot_id FOR UPDATE;
  IF v_slot.id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_caller.role = 'mentor' AND NOT EXISTS (
    SELECT 1 FROM public.batches b
     WHERE UPPER(TRIM(b.batch_no)) = UPPER(TRIM(v_slot.batch_no)) AND b.status = 'ACTIVE'
       AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
            OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_slot.batch_no)) AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
  ) THEN
    RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_slot.batch_no;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.attendance_weekly_timetable_locks l
     WHERE UPPER(TRIM(l.batch_no)) = UPPER(TRIM(v_slot.batch_no))
       AND l.semester_no = v_slot.semester_no
       AND l.is_locked = TRUE
  ) INTO v_is_locked;

  IF v_is_locked AND v_caller.role <> 'admin' THEN
    RAISE EXCEPTION 'Weekly timetable is locked for batch "%" semester %. Submit a Weekly Timetable Edit Request for Admin approval.', v_slot.batch_no, v_slot.semester_no;
  END IF;

  DELETE FROM public.attendance_weekly_timetable WHERE id = v_slot.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_TIMETABLE_DELETED', 'ATTENDANCE_TIMETABLE', v_slot.id::text,
    'Removed timetable slot',
    to_jsonb(v_slot)
  );

  RETURN TRUE;
END;
$$;

-- 6. Mentor submits Weekly Timetable Change Request (UPSERT / DELETE) when locked
CREATE OR REPLACE FUNCTION public.mentor_request_weekly_timetable_change(
  p_batch_no text,
  p_department text,
  p_academic_year text,
  p_semester_no integer,
  p_action_type text,
  p_target_slot_id uuid,
  p_day_of_week text,
  p_period_no integer,
  p_start_time text,
  p_end_time text,
  p_subject_code text,
  p_subject_name text,
  p_faculty_name text DEFAULT '',
  p_room text DEFAULT '',
  p_reason text DEFAULT ''
)
RETURNS public.attendance_weekly_timetable_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_action text := UPPER(TRIM(COALESCE(p_action_type, '')));
  v_day text := INITCAP(LOWER(TRIM(COALESCE(p_day_of_week, ''))));
  v_code text := UPPER(TRIM(COALESCE(p_subject_code, '')));
  v_name text := TRIM(COALESCE(p_subject_name, ''));
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_req public.attendance_weekly_timetable_change_requests%ROWTYPE;
  v_actor text;
  v_admin RECORD;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = '' OR v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
    END IF;
  END IF;

  IF p_semester_no NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'Semester must be between 1 and 8.'; END IF;
  IF v_action NOT IN ('UPSERT', 'DELETE') THEN RAISE EXCEPTION 'Invalid action_type "%". Use UPSERT or DELETE.', v_action; END IF;
  IF v_day NOT IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat') THEN RAISE EXCEPTION 'Invalid day_of_week "%".', v_day; END IF;
  IF p_period_no NOT BETWEEN 1 AND 7 THEN RAISE EXCEPTION 'Weekly timetable requests apply to H1–H7 only.'; END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'Reason is required for Admin timetable change approval.'; END IF;
  IF v_action = 'UPSERT' AND (v_code = '' OR v_name = '') THEN
    RAISE EXCEPTION 'Subject code and subject name are required for UPSERT requests.';
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  v_actor := COALESCE(NULLIF(TRIM(v_caller.mentor_code), ''), v_caller.identifier);

  INSERT INTO public.attendance_weekly_timetable_change_requests (
    batch_no, department, academic_year, semester_no, action_type, target_slot_id,
    day_of_week, period_no, start_time, end_time, subject_code, subject_name,
    faculty_name, room, reason, requested_by_id, requested_by_identifier, status
  ) VALUES (
    v_batch,
    COALESCE(NULLIF(TRIM(COALESCE(p_department, '')), ''), COALESCE(v_sem.department, '')),
    COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), COALESCE(p_academic_year, '')),
    p_semester_no,
    v_action,
    p_target_slot_id,
    v_day,
    p_period_no,
    COALESCE(NULLIF(TRIM(COALESCE(p_start_time, '')), ''), '09:00'),
    COALESCE(NULLIF(TRIM(COALESCE(p_end_time, '')), ''), '09:50'),
    v_code,
    v_name,
    TRIM(COALESCE(p_faculty_name, '')),
    TRIM(COALESCE(p_room, '')),
    v_reason,
    v_caller.id,
    v_actor,
    'PENDING'
  )
  RETURNING * INTO v_req;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, v_actor, v_caller.role,
    'WEEKLY_TIMETABLE_CHANGE_REQUESTED', 'ATTENDANCE_TIMETABLE_CHANGE_REQUEST', v_req.id::text,
    v_reason,
    to_jsonb(v_req)
  );

  FOR v_admin IN
    SELECT id FROM public.profiles WHERE role = 'admin' AND account_status = 'Active'
  LOOP
    PERFORM public.emit_workflow_notification(
      v_admin.id,
      'admin',
      'Attendance',
      v_req.id::text,
      'wt_req_' || v_req.id::text || '_' || v_admin.id::text,
      'Timetable Edit Approval Needed — ' || v_batch || ' ' || v_day || ' H' || p_period_no::text,
      'Mentor ' || v_actor || ' requested a ' || v_action || ' on Sem ' || p_semester_no::text || ' (' || v_day || ' H' || p_period_no::text || '): ' || v_reason,
      'Attendance',
      '/admin/attendance'
    );
  END LOOP;

  RETURN v_req;
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_request_weekly_timetable_change(text, text, text, integer, text, uuid, text, integer, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_request_weekly_timetable_change(text, text, text, integer, text, uuid, text, integer, text, text, text, text, text, text, text) TO authenticated;

-- 7. Admin approves/rejects Weekly Timetable Change Request atomically
CREATE OR REPLACE FUNCTION public.admin_decide_weekly_timetable_change_request(
  p_request_id uuid,
  p_decision text,
  p_remarks text DEFAULT ''
)
RETURNS public.attendance_weekly_timetable_change_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_req public.attendance_weekly_timetable_change_requests%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_dec text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_actor text;
  v_period_code text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.account_status <> 'Active' OR v_admin.role <> 'admin' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required to decide weekly timetable edit requests.';
  END IF;

  IF v_dec NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Invalid decision "%". Use APPROVED or REJECTED.', v_dec;
  END IF;

  SELECT * INTO v_req
    FROM public.attendance_weekly_timetable_change_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Weekly timetable edit request "%" not found.', p_request_id;
  END IF;
  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Request already decided (%).', v_req.status;
  END IF;

  v_actor := COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text);

  IF v_dec = 'APPROVED' THEN
    SELECT * INTO v_sem
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_req.batch_no))
       AND s.semester_no = v_req.semester_no
       AND s.status = 'OPEN'
     ORDER BY s.updated_at DESC
     LIMIT 1;
    IF v_sem.id IS NULL THEN
      RAISE EXCEPTION 'Cannot approve: No OPEN semester exists for batch "%" semester %.', v_req.batch_no, v_req.semester_no;
    END IF;

    IF v_req.action_type = 'DELETE' THEN
      DELETE FROM public.attendance_weekly_timetable
       WHERE (v_req.target_slot_id IS NOT NULL AND id = v_req.target_slot_id)
          OR (UPPER(TRIM(batch_no)) = UPPER(TRIM(v_req.batch_no))
              AND semester_no = v_req.semester_no
              AND day_of_week = v_req.day_of_week
              AND period_no = v_req.period_no);
    ELSE
      v_period_code := 'H' || v_req.period_no::text;
      INSERT INTO public.attendance_weekly_timetable (
        batch_no, department, academic_year, semester_no, day_of_week, period_no,
        period_code, start_time, end_time, subject_code, subject_name, faculty_name, room,
        created_by, created_at, updated_at
      ) VALUES (
        UPPER(TRIM(v_req.batch_no)),
        COALESCE(NULLIF(TRIM(v_req.department), ''), v_sem.department),
        COALESCE(NULLIF(TRIM(v_sem.academic_year_label), ''), v_req.academic_year),
        v_req.semester_no,
        v_req.day_of_week,
        v_req.period_no,
        v_period_code,
        COALESCE(NULLIF(TRIM(v_req.start_time), ''), '09:00'),
        COALESCE(NULLIF(TRIM(v_req.end_time), ''), '09:50'),
        UPPER(TRIM(v_req.subject_code)),
        TRIM(v_req.subject_name),
        TRIM(COALESCE(v_req.faculty_name, '')),
        TRIM(COALESCE(v_req.room, '')),
        v_req.requested_by_identifier,
        NOW(),
        NOW()
      )
      ON CONFLICT (batch_no, semester_no, day_of_week, period_no) DO UPDATE
        SET department = EXCLUDED.department,
            academic_year = EXCLUDED.academic_year,
            start_time = EXCLUDED.start_time,
            end_time = EXCLUDED.end_time,
            subject_code = EXCLUDED.subject_code,
            subject_name = EXCLUDED.subject_name,
            faculty_name = EXCLUDED.faculty_name,
            room = EXCLUDED.room,
            updated_at = NOW();
    END IF;
  END IF;

  UPDATE public.attendance_weekly_timetable_change_requests
     SET status = v_dec,
         admin_remarks = NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
         reviewed_by_admin_id = v_admin.id,
         reviewed_by_identifier = v_actor,
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id
   RETURNING * INTO v_req;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_admin.id, v_actor, v_admin.role,
    'WEEKLY_TIMETABLE_CHANGE_' || v_dec, 'ATTENDANCE_TIMETABLE_CHANGE_REQUEST', v_req.id::text,
    COALESCE(NULLIF(TRIM(COALESCE(p_remarks, '')), ''), v_req.reason),
    to_jsonb(v_req)
  );

  IF v_req.requested_by_id IS NOT NULL THEN
    PERFORM public.emit_workflow_notification(
      v_req.requested_by_id,
      'mentor',
      'Attendance',
      v_req.id::text,
      'wt_decided_' || v_req.id::text || '_' || v_dec,
      'Weekly Timetable Edit ' || v_dec || ' — ' || v_req.batch_no || ' ' || v_req.day_of_week || ' H' || v_req.period_no::text,
      'Admin ' || v_actor || ' ' || LOWER(v_dec) || ' your weekly timetable edit request for ' || v_req.batch_no || ' Sem ' || v_req.semester_no::text || '.',
      'Attendance',
      '/mentor/attendance'
    );
  END IF;

  RETURN v_req;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_decide_weekly_timetable_change_request(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_decide_weekly_timetable_change_request(uuid, text, text) TO authenticated;

-- 8. Mentor & Admin Calendar Rules (Planned Holidays during setup + Holiday->Working / Day-Order Override)
CREATE OR REPLACE FUNCTION public.mentor_or_admin_save_calendar_day_rule(
  p_rule_kind text,
  p_rule_date date,
  p_name_reason text,
  p_holiday_type text DEFAULT 'PLANNED_HOLIDAY',
  p_template_day text DEFAULT NULL,
  p_batch_no text DEFAULT NULL
)
RETURNS public.attendance_calendar_rules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_kind text := UPPER(TRIM(COALESCE(p_rule_kind, '')));
  v_reason text := TRIM(COALESCE(p_name_reason, ''));
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, 'ALL')));
  v_template text := INITCAP(LOWER(TRIM(COALESCE(p_template_day, ''))));
  v_saved public.attendance_calendar_rules%ROWTYPE;
  v_actor text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = '' OR v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor can only configure holidays or day-order overrides for their assigned batch.';
    END IF;
  END IF;

  IF p_rule_date IS NULL THEN RAISE EXCEPTION 'Rule date is required.'; END IF;
  IF v_kind NOT IN ('HOLIDAY', 'SPECIAL_WORKING') THEN
    RAISE EXCEPTION 'Invalid rule_kind "%". Use HOLIDAY or SPECIAL_WORKING.', v_kind;
  END IF;
  IF v_reason = '' THEN RAISE EXCEPTION 'Holiday name / override reason is required.'; END IF;
  IF v_kind = 'SPECIAL_WORKING' AND v_template NOT IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat') THEN
    RAISE EXCEPTION 'Day-order override / special working day requires template_day Mon..Sat.';
  END IF;

  v_actor := COALESCE(NULLIF(TRIM(v_caller.mentor_code), ''), v_caller.identifier);

  -- Replace any conflicting same-date rule for this exact batch scope cleanly
  DELETE FROM public.attendance_calendar_rules
   WHERE rule_date = p_rule_date
     AND (
       (v_batch = 'ALL' AND batch_no IS NULL)
       OR UPPER(TRIM(COALESCE(batch_no, ''))) = v_batch
     );

  INSERT INTO public.attendance_calendar_rules (
    rule_kind, rule_date, name_reason, holiday_type, template_day, batch_no, created_by
  ) VALUES (
    v_kind,
    p_rule_date,
    v_reason,
    CASE WHEN v_kind = 'HOLIDAY' THEN COALESCE(NULLIF(UPPER(TRIM(COALESCE(p_holiday_type, ''))), ''), 'PLANNED_HOLIDAY') ELSE NULL END,
    CASE WHEN v_kind = 'SPECIAL_WORKING' THEN v_template ELSE NULL END,
    CASE WHEN v_batch = 'ALL' OR v_batch = '' THEN NULL ELSE v_batch END,
    v_actor
  )
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, v_actor, v_caller.role,
    'ATTENDANCE_CALENDAR_RULE_SAVED', 'ATTENDANCE_CALENDAR', v_saved.id::text,
    v_reason,
    jsonb_build_object(
      'rule_kind', v_kind,
      'rule_date', p_rule_date,
      'template_day', CASE WHEN v_kind = 'SPECIAL_WORKING' THEN v_template ELSE NULL END,
      'batch_no', CASE WHEN v_batch = 'ALL' THEN NULL ELSE v_batch END
    )
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_or_admin_save_calendar_day_rule(text, date, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_or_admin_save_calendar_day_rule(text, date, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.mentor_or_admin_delete_calendar_day_rule(
  p_rule_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_rule public.attendance_calendar_rules%ROWTYPE;
  v_actor text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_rule FROM public.attendance_calendar_rules WHERE id = p_rule_id FOR UPDATE;
  IF v_rule.id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_rule.batch_no IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = UPPER(TRIM(v_rule.batch_no)) AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_rule.batch_no)) AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor cannot delete global or unassigned-batch calendar rules.';
    END IF;
  END IF;

  DELETE FROM public.attendance_calendar_rules WHERE id = v_rule.id;

  v_actor := COALESCE(NULLIF(TRIM(v_caller.mentor_code), ''), v_caller.identifier);
  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value
  ) VALUES (
    v_caller.id, v_actor, v_caller.role,
    'ATTENDANCE_CALENDAR_RULE_DELETED', 'ATTENDANCE_CALENDAR', v_rule.id::text,
    v_rule.name_reason,
    to_jsonb(v_rule)
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_or_admin_delete_calendar_day_rule(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_or_admin_delete_calendar_day_rule(uuid) TO authenticated;

-- Keep admin_upsert_attendance_calendar_rule delegating cleanly to mentor_or_admin_save_calendar_day_rule
-- (with Admin-only check preserved) so Holiday -> Special Working Day conversion replaces conflicting rules cleanly.
CREATE OR REPLACE FUNCTION public.admin_upsert_attendance_calendar_rule(
  p_rule_kind text,
  p_rule_date date,
  p_name_reason text,
  p_holiday_type text DEFAULT 'PLANNED_HOLIDAY',
  p_template_day text DEFAULT NULL,
  p_batch_no text DEFAULT NULL
)
RETURNS public.attendance_calendar_rules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.account_status <> 'Active' OR v_admin.role <> 'admin' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  RETURN public.mentor_or_admin_save_calendar_day_rule(
    p_rule_kind,
    p_rule_date,
    p_name_reason,
    p_holiday_type,
    p_template_day,
    p_batch_no
  );
END;
$$;

-- 9. Require finalized Weekly Timetable & Holiday setup before any attendance marking,
--    and block Suspended (CANCELLED) sessions while allowing College Function sessions.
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
  v_holiday_name text;
  v_suspend_reason text;
  v_session_id uuid;
  v_entry jsonb;
  v_student_id uuid;
  v_seen_student_ids uuid[] := '{}'::uuid[];
  v_mark_status text;
  v_student public.profiles%ROWTYPE;
  v_marked_count integer := 0;
  v_effective_locked boolean := FALSE;
  v_now timestamptz := NOW();
  v_auto_lock_at timestamptz;
  v_batch_clean text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_period_code text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF p_period_no IS NULL OR p_period_no NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'Period number must be between 1 (H1) and 10 (H10).';
  END IF;
  v_period_code := 'H' || p_period_no::text;

  IF v_caller.role = 'mentor' THEN
    IF v_batch_clean = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch_clean AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch_clean AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', p_batch_no;
    END IF;
  END IF;

  SELECT *
    INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch_clean
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;

  IF v_sem.id IS NULL THEN
    SELECT *
      INTO v_sem_other
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = v_batch_clean
       AND s.semester_no = p_semester_no
     ORDER BY s.updated_at DESC
     LIMIT 1;

    IF v_sem_other.id IS NOT NULL THEN
      RAISE EXCEPTION 'Attendance blocked: Semester % for batch "%" is %. Reopen the semester manually to record attendance.', p_semester_no, p_batch_no, v_sem_other.status;
    END IF;

    RAISE EXCEPTION 'Attendance blocked: Semester % has not been created by Admin for batch "%". Create and open the semester first.', p_semester_no, p_batch_no;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.attendance_weekly_timetable t
     WHERE UPPER(TRIM(t.batch_no)) = v_batch_clean
       AND t.semester_no = p_semester_no
  ) OR NOT EXISTS (
    SELECT 1 FROM public.attendance_weekly_timetable_locks l
     WHERE UPPER(TRIM(l.batch_no)) = v_batch_clean
       AND l.semester_no = p_semester_no
       AND l.is_locked = TRUE
       AND l.holidays_configured = TRUE
  ) THEN
    RAISE EXCEPTION 'Attendance blocked: Create and finalize both the Weekly Timetable and Planned Holiday Dates for batch "%" semester % before marking attendance.', p_batch_no, p_semester_no;
  END IF;

  SELECT a.reason INTO v_suspend_reason
    FROM public.attendance_daily_alterations a
   WHERE UPPER(TRIM(a.batch_no)) = v_batch_clean
     AND a.effective_date = p_session_date
     AND (
       a.alteration_type = 'FULL_DAY_CANCELLED'
       OR (a.alteration_type = 'PERIOD_CANCELLED' AND UPPER(TRIM(a.period_code)) = v_period_code)
     )
   ORDER BY a.created_at DESC
   LIMIT 1;
  IF v_suspend_reason IS NOT NULL THEN
    RAISE EXCEPTION 'Attendance blocked: % % is marked Suspended / Not Held (%).', p_session_date, v_period_code, v_suspend_reason;
  END IF;

  SELECT name_reason INTO v_holiday_name
    FROM public.attendance_calendar_rules r
   WHERE r.rule_kind = 'HOLIDAY'
     AND r.rule_date = p_session_date
     AND (r.batch_no IS NULL OR UPPER(TRIM(r.batch_no)) = v_batch_clean)
     AND NOT EXISTS (
       SELECT 1 FROM public.attendance_calendar_rules sw
        WHERE sw.rule_kind = 'SPECIAL_WORKING'
          AND sw.rule_date = p_session_date
          AND (sw.batch_no IS NULL OR UPPER(TRIM(sw.batch_no)) = v_batch_clean)
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.attendance_daily_alterations a
        WHERE UPPER(TRIM(a.batch_no)) = v_batch_clean
          AND a.effective_date = p_session_date
          AND a.alteration_type IN ('EXTRA_CLASS', 'COLLEGE_EVENT')
     )
   LIMIT 1;
  IF v_holiday_name IS NOT NULL THEN
    RAISE EXCEPTION 'Attendance blocked: % is configured as a Holiday (%).', p_session_date, v_holiday_name;
  END IF;

  SELECT * INTO v_sess
    FROM public.attendance_sessions
   WHERE batch_no = p_batch_no AND semester_no = p_semester_no AND session_date = p_session_date AND period_no = p_period_no
   FOR UPDATE;

  IF v_sess.id IS NOT NULL AND v_sess.locked = FALSE AND v_sess.auto_lock_at IS NOT NULL AND v_now >= v_sess.auto_lock_at THEN
    UPDATE public.attendance_sessions
       SET locked = TRUE,
           updated_at = v_now
     WHERE id = v_sess.id;
    v_sess.locked := TRUE;

    INSERT INTO public.audit_logs (
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
    ) VALUES (
      NULL, 'AUTO_14H_LOCK', 'system', 'ATTENDANCE_SESSION_AUTO_LOCKED', 'ATTENDANCE_SESSION', v_sess.id::text,
      'Automatically locked 14 hours after attendance marking',
      jsonb_build_object('locked', TRUE, 'auto_locked_at', v_now)
    );
  END IF;

  IF v_sess.id IS NOT NULL AND v_sess.locked = TRUE AND v_caller.role <> 'admin' THEN
    RAISE EXCEPTION 'Attendance session is locked and cannot be modified by Mentors. Contact Admin to unlock.';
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
    v_auto_lock_at := CASE WHEN v_effective_locked THEN NULL ELSE v_now + interval '14 hours' END;
    INSERT INTO public.attendance_sessions (
      batch_no, department, academic_year, semester_no, session_date, period_no,
      half_day_slot, subject_code, status, marked_by_mentor, locked, auto_lock_at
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
      v_effective_locked,
      v_auto_lock_at
    )
    RETURNING id INTO v_session_id;
  ELSE
    v_session_id := v_sess.id;
    v_effective_locked := COALESCE(v_sess.locked, FALSE) OR COALESCE(p_lock_session, FALSE);
    v_auto_lock_at := CASE
      WHEN v_effective_locked THEN NULL
      ELSE COALESCE(v_sess.auto_lock_at, v_now + interval '14 hours')
    END;
    UPDATE public.attendance_sessions
       SET status = 'CONDUCTED',
           subject_code = COALESCE(NULLIF(TRIM(COALESCE(p_subject_code, '')), ''), subject_code),
           marked_by_mentor = COALESCE(v_caller.mentor_code, v_caller.identifier),
           locked = v_effective_locked,
           auto_lock_at = v_auto_lock_at,
           updated_at = v_now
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
    VALUES (v_session_id, v_student.id, COALESCE(v_student.roll_no, v_student.identifier), v_mark_status, v_now)
    ON CONFLICT (session_id, student_id) DO UPDATE
      SET mark_status = EXCLUDED.mark_status, updated_at = v_now;
    v_marked_count := v_marked_count + 1;
  END LOOP;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_SESSION_MARKED', 'ATTENDANCE_SESSION', v_session_id::text,
    'Marked ' || v_marked_count::text || ' records',
    jsonb_build_object(
      'batch_no', p_batch_no,
      'semester_no', p_semester_no,
      'locked', v_effective_locked,
      'auto_lock_at', v_auto_lock_at,
      'marked_count', v_marked_count
    )
  );

  RETURN jsonb_build_object(
    'session_id', v_session_id,
    'marked_count', v_marked_count,
    'locked', v_effective_locked,
    'auto_lock_at', v_auto_lock_at
  );
END;
$$;

-- 10. Sync Suspended (CANCELLED) and College Function (COLLEGE_FUNCTION) alterations with attendance_sessions
CREATE OR REPLACE FUNCTION public.publish_live_attendance_alteration(
  p_batch_no text,
  p_academic_year text,
  p_semester_no integer,
  p_effective_date date,
  p_alteration_type text,
  p_period_code text,
  p_reason text,
  p_exchange_with_period_code text DEFAULT NULL,
  p_revised_subject_code text DEFAULT NULL,
  p_revised_subject_name text DEFAULT NULL,
  p_revised_faculty_name text DEFAULT NULL,
  p_revised_start_time text DEFAULT NULL,
  p_revised_end_time text DEFAULT NULL,
  p_event_title text DEFAULT NULL
)
RETURNS public.attendance_daily_alterations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_saved public.attendance_daily_alterations%ROWTYPE;
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_type text := UPPER(TRIM(COALESCE(p_alteration_type, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_period text := CASE WHEN v_type = 'FULL_DAY_CANCELLED' THEN 'ALL' ELSE UPPER(TRIM(COALESCE(p_period_code, ''))) END;
  v_period_num integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
    END IF;
  END IF;

  IF v_type NOT IN ('PERIOD_CANCELLED', 'SUBJECT_REPLACEMENT', 'FACULTY_SUBSTITUTION', 'PERIOD_EXCHANGE', 'TIMING_ALTERATION', 'COLLEGE_EVENT', 'FULL_DAY_CANCELLED', 'EXTRA_CLASS') THEN
    RAISE EXCEPTION 'Invalid alteration_type "%".', v_type;
  END IF;
  IF LENGTH(v_reason) < 5 THEN
    RAISE EXCEPTION 'Provide a mandatory alteration reason (minimum 5 characters).';
  END IF;
  IF v_period = '' THEN
    RAISE EXCEPTION 'period_code is required.';
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'Alteration blocked: No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  INSERT INTO public.attendance_daily_alterations (
    effective_date, academic_year, semester_no, batch_no, alteration_type, period_code,
    exchange_with_period_code, revised_subject_code, revised_subject_name, revised_faculty_name,
    revised_start_time, revised_end_time, event_title, is_non_teaching_event, reason,
    published_by, published_by_name
  ) VALUES (
    p_effective_date,
    COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), p_academic_year),
    p_semester_no,
    v_batch,
    v_type,
    v_period,
    NULLIF(UPPER(TRIM(COALESCE(p_exchange_with_period_code, ''))), ''),
    CASE WHEN v_type = 'COLLEGE_EVENT' THEN 'COLLEGE_FUNCTION' ELSE NULLIF(UPPER(TRIM(COALESCE(p_revised_subject_code, ''))), '') END,
    CASE WHEN v_type = 'COLLEGE_EVENT' THEN 'College Function' ELSE NULLIF(TRIM(COALESCE(p_revised_subject_name, '')), '') END,
    NULLIF(TRIM(COALESCE(p_revised_faculty_name, '')), ''),
    NULLIF(TRIM(COALESCE(p_revised_start_time, '')), ''),
    NULLIF(TRIM(COALESCE(p_revised_end_time, '')), ''),
    CASE WHEN v_type = 'COLLEGE_EVENT' THEN COALESCE(NULLIF(TRIM(COALESCE(p_event_title, '')), ''), 'College Function') ELSE NULLIF(TRIM(COALESCE(p_event_title, '')), '') END,
    (v_type = 'COLLEGE_EVENT'),
    v_reason,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    COALESCE(NULLIF(TRIM(v_caller.name), ''), v_caller.identifier)
  )
  RETURNING * INTO v_saved;

  IF v_period ~ '^H[0-9]+$' THEN
    v_period_num := SUBSTRING(v_period FROM 2)::integer;
  ELSE
    v_period_num := NULL;
  END IF;

  IF v_type IN ('PERIOD_CANCELLED', 'FULL_DAY_CANCELLED') THEN
    UPDATE public.attendance_sessions
       SET status = 'CANCELLED',
           updated_at = NOW()
     WHERE UPPER(TRIM(batch_no)) = v_batch
       AND semester_no = p_semester_no
       AND session_date = p_effective_date
       AND (v_type = 'FULL_DAY_CANCELLED' OR v_period = 'ALL' OR (v_period_num IS NOT NULL AND period_no = v_period_num));
  ELSIF v_type = 'COLLEGE_EVENT' THEN
    UPDATE public.attendance_sessions
       SET subject_code = 'COLLEGE_FUNCTION',
           status = 'CONDUCTED',
           updated_at = NOW()
     WHERE UPPER(TRIM(batch_no)) = v_batch
       AND semester_no = p_semester_no
       AND session_date = p_effective_date
       AND (v_period = 'ALL' OR (v_period_num IS NOT NULL AND period_no = v_period_num));
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_ALTERATION_PUBLISHED', 'ATTENDANCE_ALTERATION', v_saved.id::text,
    v_reason,
    jsonb_build_object('batch_no', v_batch, 'effective_date', p_effective_date, 'type', v_type, 'period_code', v_period)
  );

  RETURN v_saved;
END;
$$;

-- 11. Half-day attendance SQL helper with H1->H2 / H5->H6 fallback when anchor period is Suspended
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

  WITH effective_half_days AS (
    SELECT DISTINCT ON (
      s.session_date,
      CASE
        WHEN UPPER(TRIM(COALESCE(s.half_day_slot, ''))) LIKE 'AM%'
          OR (UPPER(TRIM(COALESCE(s.half_day_slot, ''))) NOT LIKE 'PM%' AND s.period_no <= 4)
        THEN 'MORNING'
        ELSE 'AFTERNOON'
      END
    )
      s.session_date,
      UPPER(TRIM(r.mark_status)) AS mark_status
    FROM public.attendance_sessions s
    JOIN public.attendance_records r
      ON r.session_id = s.id
     AND r.student_id = p_student_id
    WHERE UPPER(TRIM(s.batch_no)) = v_batch_clean
      AND s.semester_no = p_semester_no
      AND UPPER(TRIM(s.status)) = 'CONDUCTED'
      AND UPPER(TRIM(r.mark_status)) IN ('PRESENT', 'OD', 'ABSENT')
    ORDER BY
      s.session_date,
      CASE
        WHEN UPPER(TRIM(COALESCE(s.half_day_slot, ''))) LIKE 'AM%'
          OR (UPPER(TRIM(COALESCE(s.half_day_slot, ''))) NOT LIKE 'PM%' AND s.period_no <= 4)
        THEN 'MORNING'
        ELSE 'AFTERNOON'
      END,
      CASE
        WHEN UPPER(TRIM(COALESCE(s.half_day_slot, ''))) IN ('AM_H1', 'PM_H5') THEN 0
        ELSE 1
      END ASC,
      s.period_no ASC
  )
  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE mark_status IN ('PRESENT', 'OD'))::integer
  INTO v_conducted, v_attended
  FROM effective_half_days;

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
