-- ============================================================================
-- SGI 2.0 — 0029: Live Attendance Weekly Timetable, Daily Alterations,
--                Calendar Rules (Holidays / Special Working Days) &
--                Mentor/Admin Correction Workflows
-- Depends on 202612060028_attendance_14h_autolock_and_admin_unlock.sql
-- ============================================================================

-- 1. Permanent Batch Weekly Timetable Slots (H1..H8, Mon..Sat)
CREATE TABLE IF NOT EXISTS public.attendance_weekly_timetable (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no      text NOT NULL,
  department    text NOT NULL,
  academic_year text NOT NULL,
  semester_no   integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  day_of_week   text NOT NULL CHECK (day_of_week IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat')),
  period_no     integer NOT NULL CHECK (period_no BETWEEN 1 AND 8),
  period_code   text NOT NULL,
  start_time    text NOT NULL,
  end_time      text NOT NULL,
  subject_code  text NOT NULL,
  subject_name  text NOT NULL,
  faculty_name  text NOT NULL DEFAULT '',
  room          text NOT NULL DEFAULT '',
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT NOW(),
  updated_at    timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_att_weekly_slot UNIQUE (batch_no, semester_no, day_of_week, period_no)
);

CREATE INDEX IF NOT EXISTS idx_att_weekly_batch_sem
  ON public.attendance_weekly_timetable (batch_no, semester_no, day_of_week, period_no);

-- 2. Daily Timetable Alterations (overlay on weekly schedule without mutating base template)
CREATE TABLE IF NOT EXISTS public.attendance_daily_alterations (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effective_date           date NOT NULL,
  academic_year            text NOT NULL,
  semester_no              integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  batch_no                 text NOT NULL,
  alteration_type          text NOT NULL CHECK (
    alteration_type IN (
      'PERIOD_CANCELLED',
      'SUBJECT_REPLACEMENT',
      'FACULTY_SUBSTITUTION',
      'PERIOD_EXCHANGE',
      'TIMING_ALTERATION',
      'COLLEGE_EVENT',
      'FULL_DAY_CANCELLED',
      'EXTRA_CLASS'
    )
  ),
  period_code              text NOT NULL,
  exchange_with_period_code text,
  revised_subject_code     text,
  revised_subject_name     text,
  revised_faculty_name     text,
  revised_start_time       text,
  revised_end_time         text,
  event_title              text,
  is_non_teaching_event    boolean NOT NULL DEFAULT FALSE,
  reason                   text NOT NULL,
  published_by             text NOT NULL,
  published_by_name        text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_alterations_lookup
  ON public.attendance_daily_alterations (batch_no, semester_no, effective_date DESC);

-- 3. Institutional Holidays & Special Working Days
CREATE TABLE IF NOT EXISTS public.attendance_calendar_rules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_kind    text NOT NULL CHECK (rule_kind IN ('HOLIDAY', 'SPECIAL_WORKING')),
  rule_date    date NOT NULL,
  name_reason  text NOT NULL,
  holiday_type text CHECK (holiday_type IS NULL OR holiday_type IN ('PLANNED_HOLIDAY', 'SPECIAL_HOLIDAY')),
  template_day text CHECK (template_day IS NULL OR template_day IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat')),
  batch_no     text,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_calendar_date
  ON public.attendance_calendar_rules (rule_date DESC, rule_kind);

-- Seed default Saturday/Sunday calendar rule in system_settings (readable via existing system_settings_read policy)
INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by)
VALUES (
  'attendance_calendar_config',
  'attendance',
  jsonb_build_object('sundayHoliday', TRUE, 'saturdayMode', 'HOLIDAY'),
  'system-migration-0029'
)
ON CONFLICT (setting_key) DO NOTHING;

-- 4. Exceptional Attendance Correction Requests (with immutable audit & original_status preservation)
CREATE TABLE IF NOT EXISTS public.attendance_correction_requests (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id              uuid NOT NULL REFERENCES public.attendance_sessions(id) ON DELETE CASCADE,
  student_id              uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll            text NOT NULL,
  student_name            text NOT NULL,
  batch_no                text NOT NULL,
  semester_no             integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  session_date            date NOT NULL,
  period_no               integer NOT NULL CHECK (period_no BETWEEN 1 AND 8),
  subject_code            text NOT NULL,
  previous_status         text NOT NULL CHECK (previous_status IN ('PRESENT', 'ABSENT', 'OD')),
  requested_status        text NOT NULL CHECK (requested_status IN ('PRESENT', 'ABSENT', 'OD')),
  reason                  text NOT NULL,
  requested_by_mentor_id  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  requested_by_identifier text NOT NULL,
  status                  text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  admin_remarks           text,
  reviewed_by_admin_id    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_by_identifier  text,
  reviewed_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_att_corrections_status_time
  ON public.attendance_correction_requests (status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_att_correction_pending_unique
  ON public.attendance_correction_requests (session_id, student_id)
  WHERE status = 'PENDING';

-- 5. Strict RLS & Privilege Revocation
ALTER TABLE public.attendance_weekly_timetable ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_daily_alterations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_calendar_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_correction_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.attendance_weekly_timetable FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.attendance_daily_alterations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.attendance_calendar_rules FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.attendance_correction_requests FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.attendance_weekly_timetable TO authenticated, service_role;
GRANT SELECT ON TABLE public.attendance_daily_alterations TO authenticated, service_role;
GRANT SELECT ON TABLE public.attendance_calendar_rules TO authenticated, service_role;
GRANT SELECT ON TABLE public.attendance_correction_requests TO authenticated, service_role;

DROP POLICY IF EXISTS att_weekly_select ON public.attendance_weekly_timetable;
CREATE POLICY att_weekly_select ON public.attendance_weekly_timetable
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'student'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.batch_no = attendance_weekly_timetable.batch_no)
    )
    OR (
      public.current_sgi_role() = 'mentor'
      AND (
        EXISTS (
          SELECT 1 FROM public.batches b
           WHERE b.batch_no = attendance_weekly_timetable.batch_no AND b.status = 'ACTIVE'
             AND b.assigned_mentor_code = (SELECT COALESCE(m.mentor_code, m.identifier) FROM public.profiles m WHERE m.id = auth.uid())
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles s
           WHERE s.batch_no = attendance_weekly_timetable.batch_no AND s.role = 'student' AND s.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS att_alterations_select ON public.attendance_daily_alterations;
CREATE POLICY att_alterations_select ON public.attendance_daily_alterations
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'student'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.batch_no = attendance_daily_alterations.batch_no)
    )
    OR (
      public.current_sgi_role() = 'mentor'
      AND (
        EXISTS (
          SELECT 1 FROM public.batches b
           WHERE b.batch_no = attendance_daily_alterations.batch_no AND b.status = 'ACTIVE'
             AND b.assigned_mentor_code = (SELECT COALESCE(m.mentor_code, m.identifier) FROM public.profiles m WHERE m.id = auth.uid())
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles s
           WHERE s.batch_no = attendance_daily_alterations.batch_no AND s.role = 'student' AND s.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS att_calendar_rules_select ON public.attendance_calendar_rules;
CREATE POLICY att_calendar_rules_select ON public.attendance_calendar_rules
  FOR SELECT TO authenticated
  USING (public.current_sgi_role() IS NOT NULL);

DROP POLICY IF EXISTS att_corrections_select ON public.attendance_correction_requests;
CREATE POLICY att_corrections_select ON public.attendance_correction_requests
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND requested_by_mentor_id = auth.uid()
    )
  );

-- 6. RPCs: Weekly Timetable Management (Mentor for assigned active batch / Admin)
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
    RAISE EXCEPTION 'Invalid day_of_week "%". Use Mon..Sat.', v_day;
  END IF;
  IF p_period_no NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Period must be between 1 and 8.';
  END IF;
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'Subject code and subject name are required.';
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

REVOKE ALL ON FUNCTION public.upsert_live_weekly_timetable_slot(text, text, text, integer, text, integer, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.upsert_live_weekly_timetable_slot(text, text, text, integer, text, integer, text, text, text, text, text, text) TO authenticated;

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

REVOKE ALL ON FUNCTION public.delete_live_weekly_timetable_slot(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_live_weekly_timetable_slot(uuid) TO authenticated;

-- 7. RPCs: Daily Timetable Alterations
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
    NULLIF(UPPER(TRIM(COALESCE(p_revised_subject_code, ''))), ''),
    NULLIF(TRIM(COALESCE(p_revised_subject_name, '')), ''),
    NULLIF(TRIM(COALESCE(p_revised_faculty_name, '')), ''),
    NULLIF(TRIM(COALESCE(p_revised_start_time, '')), ''),
    NULLIF(TRIM(COALESCE(p_revised_end_time, '')), ''),
    NULLIF(TRIM(COALESCE(p_event_title, '')), ''),
    (v_type = 'COLLEGE_EVENT'),
    v_reason,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    COALESCE(NULLIF(TRIM(v_caller.name), ''), v_caller.identifier)
  )
  RETURNING * INTO v_saved;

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

REVOKE ALL ON FUNCTION public.publish_live_attendance_alteration(text, text, integer, date, text, text, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.publish_live_attendance_alteration(text, text, integer, date, text, text, text, text, text, text, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_live_attendance_alteration(
  p_alteration_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_alt public.attendance_daily_alterations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_alt FROM public.attendance_daily_alterations WHERE id = p_alteration_id FOR UPDATE;
  IF v_alt.id IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_caller.role = 'mentor' AND NOT EXISTS (
    SELECT 1 FROM public.batches b
     WHERE UPPER(TRIM(b.batch_no)) = UPPER(TRIM(v_alt.batch_no)) AND b.status = 'ACTIVE'
       AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
            OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_alt.batch_no)) AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
  ) THEN
    RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_alt.batch_no;
  END IF;

  DELETE FROM public.attendance_daily_alterations WHERE id = v_alt.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_ALTERATION_DELETED', 'ATTENDANCE_ALTERATION', v_alt.id::text,
    'Removed daily timetable alteration',
    to_jsonb(v_alt)
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_live_attendance_alteration(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_live_attendance_alteration(uuid) TO authenticated;

-- 8. RPCs: Admin Calendar Rules & Working Day Settings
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
  v_kind text := UPPER(TRIM(COALESCE(p_rule_kind, '')));
  v_reason text := TRIM(COALESCE(p_name_reason, ''));
  v_batch text := NULLIF(UPPER(TRIM(COALESCE(p_batch_no, ''))), '');
  v_saved public.attendance_calendar_rules%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF v_kind NOT IN ('HOLIDAY', 'SPECIAL_WORKING') THEN
    RAISE EXCEPTION 'rule_kind must be HOLIDAY or SPECIAL_WORKING.';
  END IF;
  IF LENGTH(v_reason) < 3 THEN
    RAISE EXCEPTION 'Holiday / special working day description is required (min 3 characters).';
  END IF;
  IF v_kind = 'SPECIAL_WORKING' AND INITCAP(LOWER(TRIM(COALESCE(p_template_day, '')))) NOT IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat') THEN
    RAISE EXCEPTION 'template_day must be Mon..Sat for SPECIAL_WORKING rules.';
  END IF;

  INSERT INTO public.attendance_calendar_rules (
    rule_kind, rule_date, name_reason, holiday_type, template_day, batch_no, created_by
  ) VALUES (
    v_kind,
    p_rule_date,
    v_reason,
    CASE WHEN v_kind = 'HOLIDAY' THEN COALESCE(NULLIF(UPPER(TRIM(COALESCE(p_holiday_type, ''))), ''), 'PLANNED_HOLIDAY') ELSE NULL END,
    CASE WHEN v_kind = 'SPECIAL_WORKING' THEN INITCAP(LOWER(TRIM(p_template_day))) ELSE NULL END,
    CASE WHEN v_batch = 'ALL' THEN NULL ELSE v_batch END,
    COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text)
  )
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_admin.id, COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text), v_admin.role,
    'ATTENDANCE_CALENDAR_RULE_ADDED', 'ATTENDANCE_CALENDAR', v_saved.id::text,
    v_reason,
    to_jsonb(v_saved)
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_attendance_calendar_rule(text, date, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_attendance_calendar_rule(text, date, text, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_delete_attendance_calendar_rule(
  p_rule_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_rule public.attendance_calendar_rules%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  SELECT * INTO v_rule FROM public.attendance_calendar_rules WHERE id = p_rule_id FOR UPDATE;
  IF v_rule.id IS NULL THEN
    RETURN FALSE;
  END IF;

  DELETE FROM public.attendance_calendar_rules WHERE id = v_rule.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value
  ) VALUES (
    v_admin.id, COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text), v_admin.role,
    'ATTENDANCE_CALENDAR_RULE_DELETED', 'ATTENDANCE_CALENDAR', v_rule.id::text,
    'Removed calendar rule',
    to_jsonb(v_rule)
  );

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_attendance_calendar_rule(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_attendance_calendar_rule(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_upsert_attendance_calendar_settings(
  p_sunday_holiday boolean,
  p_saturday_mode text,
  p_reason text
)
RETURNS public.system_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_mode text := UPPER(TRIM(COALESCE(p_saturday_mode, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_saved public.system_settings%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;
  IF v_mode NOT IN ('HOLIDAY', 'WORKING') THEN
    RAISE EXCEPTION 'saturday_mode must be HOLIDAY or WORKING.';
  END IF;
  IF LENGTH(v_reason) < 3 THEN
    RAISE EXCEPTION 'Provide a reason (min 3 characters).';
  END IF;

  INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by, updated_at)
  VALUES (
    'attendance_calendar_config',
    'attendance',
    jsonb_build_object('sundayHoliday', COALESCE(p_sunday_holiday, TRUE), 'saturdayMode', v_mode),
    COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text),
    NOW()
  )
  ON CONFLICT (setting_key) DO UPDATE
    SET setting_value = EXCLUDED.setting_value,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_admin.id, COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text), v_admin.role,
    'ATTENDANCE_CALENDAR_CONFIG_UPDATED', 'ATTENDANCE_CALENDAR', 'attendance_calendar_config',
    v_reason,
    v_saved.setting_value
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_upsert_attendance_calendar_settings(boolean, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_attendance_calendar_settings(boolean, text, text) TO authenticated;

-- 9. RPCs: Mentor Exceptional Correction Requests & Admin Approval (Preserving original_status)
CREATE OR REPLACE FUNCTION public.mentor_submit_attendance_correction_request(
  p_session_id uuid,
  p_student_id uuid,
  p_requested_status text,
  p_reason text
)
RETURNS public.attendance_correction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sess public.attendance_sessions%ROWTYPE;
  v_rec public.attendance_records%ROWTYPE;
  v_stu public.profiles%ROWTYPE;
  v_req_status text := UPPER(TRIM(COALESCE(p_requested_status, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_saved public.attendance_correction_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_req_status NOT IN ('PRESENT', 'ABSENT', 'OD') THEN
    RAISE EXCEPTION 'Invalid requested_status "%".', v_req_status;
  END IF;
  IF LENGTH(v_reason) < 5 THEN
    RAISE EXCEPTION 'Provide a mandatory correction justification (minimum 5 characters).';
  END IF;

  SELECT * INTO v_sess FROM public.attendance_sessions WHERE id = p_session_id FOR UPDATE;
  IF v_sess.id IS NULL THEN
    RAISE EXCEPTION 'Attendance session not found.';
  END IF;

  SELECT * INTO v_stu FROM public.profiles WHERE id = p_student_id AND role = 'student';
  IF v_stu.id IS NULL THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  IF v_caller.role = 'mentor' AND v_stu.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
    RAISE EXCEPTION 'Forbidden: Mentor may only submit correction requests for assigned students.';
  END IF;

  SELECT * INTO v_rec
    FROM public.attendance_records
   WHERE session_id = p_session_id AND student_id = p_student_id;
  IF v_rec.id IS NULL THEN
    RAISE EXCEPTION 'No marked attendance record found for this student in the selected session.';
  END IF;
  IF v_rec.mark_status = v_req_status THEN
    RAISE EXCEPTION 'Student is already marked as % in this session.', v_req_status;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.attendance_correction_requests
     WHERE session_id = p_session_id AND student_id = p_student_id AND status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'A pending correction request already exists for this student and session.';
  END IF;

  INSERT INTO public.attendance_correction_requests (
    session_id, student_id, student_roll, student_name, batch_no, semester_no,
    session_date, period_no, subject_code, previous_status, requested_status, reason,
    requested_by_mentor_id, requested_by_identifier, status
  ) VALUES (
    v_sess.id, v_stu.id, COALESCE(v_stu.roll_no, v_stu.identifier), v_stu.name,
    v_sess.batch_no, v_sess.semester_no, v_sess.session_date, v_sess.period_no,
    v_sess.subject_code, v_rec.mark_status, v_req_status, v_reason,
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), 'PENDING'
  )
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_CORRECTION_REQUESTED', 'ATTENDANCE_CORRECTION', v_saved.id::text,
    v_reason,
    jsonb_build_object('session_id', v_sess.id, 'student_roll', v_saved.student_roll, 'from', v_rec.mark_status, 'to', v_req_status)
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_submit_attendance_correction_request(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_submit_attendance_correction_request(uuid, uuid, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_decide_attendance_correction(
  p_correction_id uuid,
  p_decision text,
  p_remarks text
)
RETURNS public.attendance_correction_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_req public.attendance_correction_requests%ROWTYPE;
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_remarks text := TRIM(COALESCE(p_remarks, ''));
  v_now timestamptz := NOW();
  v_saved public.attendance_correction_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF v_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Decision must be APPROVED or REJECTED.';
  END IF;
  IF LENGTH(v_remarks) < 5 THEN
    RAISE EXCEPTION 'Provide mandatory Admin remarks (minimum 5 characters).';
  END IF;

  SELECT * INTO v_req FROM public.attendance_correction_requests WHERE id = p_correction_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Correction request not found.';
  END IF;
  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Correction request is already %.', v_req.status;
  END IF;

  IF v_decision = 'APPROVED' THEN
    UPDATE public.attendance_records
       SET original_status = COALESCE(original_status, mark_status),
           mark_status = v_req.requested_status,
           correction_reason = v_req.reason || ' | Admin: ' || v_remarks,
           corrected_by = COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text),
           corrected_at = v_now,
           updated_at = v_now
     WHERE session_id = v_req.session_id
       AND student_id = v_req.student_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Attendance record no longer exists for this correction.';
    END IF;
  END IF;

  UPDATE public.attendance_correction_requests
     SET status = v_decision,
         admin_remarks = v_remarks,
         reviewed_by_admin_id = v_admin.id,
         reviewed_by_identifier = COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text),
         reviewed_at = v_now
   WHERE id = v_req.id
   RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_admin.id, COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text), v_admin.role,
    'ATTENDANCE_CORRECTION_DECIDED', 'ATTENDANCE_CORRECTION', v_saved.id::text,
    v_remarks,
    jsonb_build_object('status', v_req.previous_status, 'decision', 'PENDING'),
    jsonb_build_object('status', v_req.requested_status, 'decision', v_decision)
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_decide_attendance_correction(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_decide_attendance_correction(uuid, text, text) TO authenticated;

-- 10. Block attendance marking on explicit declared HOLIDAYs (unless overridden by SPECIAL_WORKING)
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

  SELECT name_reason INTO v_holiday_name
    FROM public.attendance_calendar_rules r
   WHERE r.rule_kind = 'HOLIDAY'
     AND r.rule_date = p_session_date
     AND (r.batch_no IS NULL OR UPPER(TRIM(r.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))))
     AND NOT EXISTS (
       SELECT 1 FROM public.attendance_calendar_rules sw
        WHERE sw.rule_kind = 'SPECIAL_WORKING'
          AND sw.rule_date = p_session_date
          AND (sw.batch_no IS NULL OR UPPER(TRIM(sw.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))))
     )
   LIMIT 1;
  IF v_holiday_name IS NOT NULL THEN
    RAISE EXCEPTION 'Attendance blocked: % is configured as a Holiday (%).', p_session_date, v_holiday_name;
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

REVOKE ALL ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  TO authenticated;
