-- ============================================================================
-- SGI 2.0 — 0022: LEAP Programmes, Activities/Events, Training Sessions,
--                  Session Attendance & Mock Tests (RLS + Audited RPCs)
-- Depends on 202612060001–202612060021 (additive forward-only migration).
-- ============================================================================

-- 1. Tables
CREATE TABLE IF NOT EXISTS public.leap_programmes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title            text NOT NULL,
  category         text NOT NULL CHECK (category IN ('Technical', 'Aptitude', 'Soft Skills', 'Placement', 'Other')),
  batch_no         text NOT NULL,
  coordinator_id   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  coordinator_name text NOT NULL,
  eligibility      text NOT NULL DEFAULT 'All Enrolled LEAP Students',
  status           text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'COMPLETED', 'ARCHIVED')),
  created_by       uuid NOT NULL REFERENCES auth.users(id),
  created_role     text NOT NULL CHECK (created_role IN ('mentor', 'admin')),
  created_at       timestamptz NOT NULL DEFAULT NOW(),
  updated_at       timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_programmes_batch
  ON public.leap_programmes (batch_no, status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.leap_training_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id   uuid REFERENCES public.leap_programmes(id) ON DELETE SET NULL,
  session_number integer NOT NULL CHECK (session_number >= 1),
  batch_no       text NOT NULL,
  track          text NOT NULL,
  title          text NOT NULL,
  session_date   date NOT NULL,
  time_label     text NOT NULL,
  venue          text NOT NULL DEFAULT 'LEAP Training Hall',
  status         text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'CONDUCTED', 'SUSPENDED', 'CANCELLED')),
  status_reason  text,
  created_by     uuid NOT NULL REFERENCES auth.users(id),
  created_role   text NOT NULL CHECK (created_role IN ('mentor', 'admin')),
  created_at     timestamptz NOT NULL DEFAULT NOW(),
  updated_at     timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_sessions_batch_date
  ON public.leap_training_sessions (batch_no, session_date DESC, session_number DESC);

CREATE TABLE IF NOT EXISTS public.leap_session_attendance (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id  uuid NOT NULL REFERENCES public.leap_training_sessions(id) ON DELETE CASCADE,
  student_id  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  mark_status text NOT NULL CHECK (mark_status IN ('PRESENT', 'ABSENT')),
  marked_by   uuid REFERENCES auth.users(id),
  marked_at   timestamptz NOT NULL DEFAULT NOW(),
  updated_at  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leap_session_student UNIQUE (session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_leap_session_att_student
  ON public.leap_session_attendance (student_id, session_id);

CREATE TABLE IF NOT EXISTS public.leap_activities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  window_id        uuid NOT NULL UNIQUE REFERENCES public.leap_registration_windows(id) ON DELETE CASCADE,
  activity_code    text NOT NULL UNIQUE,
  title            text NOT NULL,
  activity_type    text NOT NULL CHECK (activity_type IN ('TRAINING', 'MEETING', 'WORKSHOP', 'OTHER')),
  batch_no         text NOT NULL,
  event_date_label text NOT NULL,
  venue            text NOT NULL,
  description      text NOT NULL DEFAULT '',
  created_by       uuid NOT NULL REFERENCES auth.users(id),
  created_role     text NOT NULL CHECK (created_role IN ('mentor', 'admin')),
  created_at       timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_activities_batch
  ON public.leap_activities (batch_no, created_at DESC);

CREATE TABLE IF NOT EXISTS public.leap_mock_tests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title        text NOT NULL,
  batch_no     text NOT NULL,
  test_date    date NOT NULL,
  duration     text NOT NULL DEFAULT '90 mins',
  max_marks    integer NOT NULL DEFAULT 100 CHECK (max_marks BETWEEN 1 AND 500),
  status       text NOT NULL DEFAULT 'UPCOMING' CHECK (status IN ('UPCOMING', 'DRAFT', 'PUBLISHED', 'COMPLETED')),
  created_by   uuid NOT NULL REFERENCES auth.users(id),
  created_role text NOT NULL CHECK (created_role IN ('mentor', 'admin')),
  created_at   timestamptz NOT NULL DEFAULT NOW(),
  updated_at   timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_mock_tests_batch
  ON public.leap_mock_tests (batch_no, test_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.leap_mock_test_results (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id      uuid NOT NULL REFERENCES public.leap_mock_tests(id) ON DELETE CASCADE,
  student_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  scored_marks numeric(6,2) CHECK (scored_marks IS NULL OR scored_marks >= 0),
  is_absent    boolean NOT NULL DEFAULT FALSE,
  remarks      text,
  graded_by    uuid REFERENCES auth.users(id),
  graded_at    timestamptz NOT NULL DEFAULT NOW(),
  updated_at   timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leap_mock_test_student UNIQUE (test_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_leap_mock_results_student
  ON public.leap_mock_test_results (student_id, test_id);

-- 2. RLS & Least-Privilege Table Grants (RPC-only writes)
ALTER TABLE public.leap_programmes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_training_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_session_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_mock_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_mock_test_results ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.leap_programmes,
  public.leap_training_sessions,
  public.leap_session_attendance,
  public.leap_activities,
  public.leap_mock_tests,
  public.leap_mock_test_results
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  public.leap_programmes,
  public.leap_training_sessions,
  public.leap_session_attendance,
  public.leap_activities,
  public.leap_mock_tests,
  public.leap_mock_test_results
TO authenticated;

-- 3. Read Visibility Helper & Policies
CREATE OR REPLACE FUNCTION public.can_view_leap_batch_item(p_batch_no text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_clean_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_stu_batch text;
BEGIN
  IF v_uid IS NULL OR v_role IS NULL THEN
    RETURN FALSE;
  END IF;

  IF v_role = 'admin' THEN
    RETURN TRUE;
  END IF;

  IF v_clean_batch = 'ALL' THEN
    RETURN TRUE;
  END IF;

  IF v_role = 'student' THEN
    SELECT UPPER(TRIM(COALESCE(p.batch_no, '')))
      INTO v_stu_batch
      FROM public.profiles p
     WHERE p.id = v_uid
       AND p.account_status = 'Active';
    RETURN v_stu_batch IS NOT NULL AND v_stu_batch <> '' AND v_stu_batch = v_clean_batch;
  END IF;

  IF v_role = 'mentor' THEN
    RETURN EXISTS (
      SELECT 1
        FROM public.batches b
        JOIN public.profiles m ON m.id = v_uid
       WHERE UPPER(TRIM(b.batch_no)) = v_clean_batch
         AND b.assigned_mentor_code = m.mentor_code
         AND b.status = 'ACTIVE'
    ) OR EXISTS (
      SELECT 1
        FROM public.profiles s
       WHERE UPPER(TRIM(s.batch_no)) = v_clean_batch
         AND s.role = 'student'
         AND s.assigned_mentor_id = v_uid
    );
  END IF;

  RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION public.can_view_leap_batch_item(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_view_leap_batch_item(text)
  TO authenticated, service_role;

DROP POLICY IF EXISTS leap_programmes_select ON public.leap_programmes;
CREATE POLICY leap_programmes_select ON public.leap_programmes
  FOR SELECT TO authenticated
  USING (public.can_view_leap_batch_item(batch_no));

DROP POLICY IF EXISTS leap_sessions_select ON public.leap_training_sessions;
CREATE POLICY leap_sessions_select ON public.leap_training_sessions
  FOR SELECT TO authenticated
  USING (public.can_view_leap_batch_item(batch_no));

DROP POLICY IF EXISTS leap_activities_select ON public.leap_activities;
CREATE POLICY leap_activities_select ON public.leap_activities
  FOR SELECT TO authenticated
  USING (public.can_view_leap_batch_item(batch_no));

DROP POLICY IF EXISTS leap_mock_tests_select ON public.leap_mock_tests;
CREATE POLICY leap_mock_tests_select ON public.leap_mock_tests
  FOR SELECT TO authenticated
  USING (public.can_view_leap_batch_item(batch_no));

DROP POLICY IF EXISTS leap_session_att_select ON public.leap_session_attendance;
CREATE POLICY leap_session_att_select ON public.leap_session_attendance
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = leap_session_attendance.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS leap_mock_results_select ON public.leap_mock_test_results;
CREATE POLICY leap_mock_results_select ON public.leap_mock_test_results
  FOR SELECT TO authenticated
  USING (
    (
      student_id = auth.uid()
      AND public.current_sgi_role() = 'student'
      AND EXISTS (
        SELECT 1
          FROM public.leap_mock_tests t
         WHERE t.id = leap_mock_test_results.test_id
           AND t.status IN ('PUBLISHED', 'COMPLETED')
      )
    )
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = leap_mock_test_results.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

-- 4. Audited RPCs for LEAP Programmes, Activities/Events, Sessions, Attendance & Mock Tests
CREATE OR REPLACE FUNCTION public.create_leap_programme(
  p_title text,
  p_category text,
  p_batch_no text,
  p_eligibility text DEFAULT NULL
)
RETURNS public.leap_programmes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_cat text := TRIM(COALESCE(p_category, 'Technical'));
  v_batch text := TRIM(COALESCE(p_batch_no, ''));
  v_elig text := COALESCE(NULLIF(TRIM(COALESCE(p_eligibility, '')), ''), 'All Enrolled LEAP Students');
  v_row public.leap_programmes;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Programme title must be between 3 and 200 characters.';
  END IF;
  IF v_cat NOT IN ('Technical', 'Aptitude', 'Soft Skills', 'Placement', 'Other') THEN
    RAISE EXCEPTION 'Invalid programme category (%).', v_cat;
  END IF;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.leap_programmes (
    title, category, batch_no, coordinator_id, coordinator_name, eligibility, created_by, created_role
  ) VALUES (
    v_title,
    v_cat,
    v_batch,
    v_actor.id,
    COALESCE(v_actor.name, v_actor.identifier, 'Coordinator'),
    v_elig,
    auth.uid(),
    v_role
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_PROGRAMME_CREATED',
    'LEAP',
    v_row.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object('title', v_row.title, 'category', v_row.category, 'batch_no', v_row.batch_no),
    'LEAP training programme created'
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_leap_training_session(
  p_title text,
  p_track text,
  p_batch_no text,
  p_session_date date,
  p_time_label text,
  p_venue text DEFAULT NULL,
  p_programme_id uuid DEFAULT NULL
)
RETURNS public.leap_training_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_track text := COALESCE(NULLIF(TRIM(COALESCE(p_track, '')), ''), 'General Track');
  v_batch text := TRIM(COALESCE(p_batch_no, ''));
  v_time text := COALESCE(NULLIF(TRIM(COALESCE(p_time_label, '')), ''), '03:30 PM');
  v_venue text := COALESCE(NULLIF(TRIM(COALESCE(p_venue, '')), ''), 'LEAP Training Hall');
  v_next_num integer := 1;
  v_row public.leap_training_sessions;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Session title must be between 3 and 200 characters.';
  END IF;
  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'Session date is required.';
  END IF;

  -- Serialize session numbering per batch within transaction
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('leap_session:' || UPPER(v_batch)));

  SELECT COALESCE(MAX(s.session_number), 0) + 1
    INTO v_next_num
    FROM public.leap_training_sessions s
   WHERE UPPER(TRIM(s.batch_no)) = UPPER(v_batch);

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.leap_training_sessions (
    programme_id, session_number, batch_no, track, title, session_date, time_label, venue, status, created_by, created_role
  ) VALUES (
    p_programme_id, v_next_num, v_batch, v_track, v_title, p_session_date, v_time, v_venue, 'SCHEDULED', auth.uid(), v_role
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_SESSION_SCHEDULED',
    'LEAP',
    v_row.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object(
      'session_number', v_row.session_number,
      'title', v_row.title,
      'batch_no', v_row.batch_no,
      'session_date', v_row.session_date
    ),
    'LEAP training session scheduled'
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_leap_training_session_status(
  p_session_id uuid,
  p_status text,
  p_reason text DEFAULT NULL
)
RETURNS public.leap_training_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_sess public.leap_training_sessions;
  v_status text := UPPER(TRIM(COALESCE(p_status, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
BEGIN
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Session ID is required.';
  END IF;
  IF v_status NOT IN ('SCHEDULED', 'CONDUCTED', 'SUSPENDED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Invalid session status (%).', v_status;
  END IF;

  SELECT * INTO v_sess
    FROM public.leap_training_sessions
   WHERE id = p_session_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP training session not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_sess.batch_no);

  IF v_status IN ('SUSPENDED', 'CANCELLED') AND char_length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Provide a reason (minimum 3 characters) to suspend or cancel a LEAP session.';
  END IF;

  UPDATE public.leap_training_sessions
     SET status = v_status,
         status_reason = NULLIF(v_reason, ''),
         updated_at = NOW()
   WHERE id = v_sess.id
   RETURNING * INTO v_sess;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_SESSION_STATUS_UPDATED',
    'LEAP',
    v_sess.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object('status', v_sess.status, 'batch_no', v_sess.batch_no),
    COALESCE(NULLIF(v_reason, ''), 'LEAP session status updated')
  );

  RETURN v_sess;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_leap_session_attendance(
  p_session_id uuid,
  p_records jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_sess public.leap_training_sessions;
  v_entry jsonb;
  v_stu_id uuid;
  v_mark text;
  v_stu public.profiles%ROWTYPE;
  v_saved integer := 0;
  v_present integer := 0;
  v_absent integer := 0;
BEGIN
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'Session ID is required.';
  END IF;
  IF p_records IS NULL OR jsonb_typeof(p_records) <> 'array' OR jsonb_array_length(p_records) = 0 THEN
    RAISE EXCEPTION 'At least one student attendance entry is required.';
  END IF;

  SELECT * INTO v_sess
    FROM public.leap_training_sessions
   WHERE id = p_session_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP training session not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_sess.batch_no);

  IF v_sess.status IN ('SUSPENDED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Cannot mark attendance for a % LEAP session.', v_sess.status;
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_records) LOOP
    v_stu_id := NULLIF(TRIM(COALESCE(v_entry ->> 'student_id', '')), '')::uuid;
    v_mark := UPPER(TRIM(COALESCE(v_entry ->> 'mark_status', '')));

    IF v_stu_id IS NULL OR v_mark NOT IN ('PRESENT', 'ABSENT') THEN
      RAISE EXCEPTION 'Each LEAP attendance entry requires valid student_id and PRESENT/ABSENT status.';
    END IF;

    SELECT * INTO v_stu
      FROM public.profiles
     WHERE id = v_stu_id
       AND role = 'student'
       AND account_status = 'Active';

    IF v_stu.id IS NULL THEN
      RAISE EXCEPTION 'Student % is not an Active student account.', v_stu_id;
    END IF;

    IF UPPER(TRIM(v_sess.batch_no)) <> 'ALL'
       AND UPPER(TRIM(COALESCE(v_stu.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_sess.batch_no)) THEN
      RAISE EXCEPTION 'Student % belongs to batch %, not session batch %.',
        v_stu.identifier, COALESCE(v_stu.batch_no, 'unknown'), v_sess.batch_no;
    END IF;

    IF v_role = 'mentor' AND v_stu.assigned_mentor_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Forbidden: Mentors can only mark LEAP attendance for their assigned students.';
    END IF;

    INSERT INTO public.leap_session_attendance (
      session_id, student_id, mark_status, marked_by, marked_at, updated_at
    ) VALUES (
      v_sess.id, v_stu.id, v_mark, auth.uid(), NOW(), NOW()
    )
    ON CONFLICT (session_id, student_id) DO UPDATE
    SET mark_status = EXCLUDED.mark_status,
        marked_by = EXCLUDED.marked_by,
        marked_at = NOW(),
        updated_at = NOW();

    v_saved := v_saved + 1;
    IF v_mark = 'PRESENT' THEN
      v_present := v_present + 1;
    ELSE
      v_absent := v_absent + 1;
    END IF;
  END LOOP;

  UPDATE public.leap_training_sessions
     SET status = 'CONDUCTED',
         updated_at = NOW()
   WHERE id = v_sess.id;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_SESSION_ATTENDANCE_SAVED',
    'LEAP',
    v_sess.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object(
      'session_number', v_sess.session_number,
      'batch_no', v_sess.batch_no,
      'saved_count', v_saved,
      'present_count', v_present,
      'absent_count', v_absent
    ),
    'LEAP session attendance saved'
  );

  RETURN jsonb_build_object(
    'session_id', v_sess.id,
    'saved_count', v_saved,
    'present_count', v_present,
    'absent_count', v_absent,
    'status', 'CONDUCTED'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_leap_activity_with_window(
  p_title text,
  p_activity_type text,
  p_batch_no text,
  p_event_date_label text,
  p_venue text,
  p_description text,
  p_opening_at timestamptz,
  p_closing_at timestamptz
)
RETURNS public.leap_activities
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_type text := UPPER(TRIM(COALESCE(p_activity_type, 'TRAINING')));
  v_batch text := TRIM(COALESCE(p_batch_no, ''));
  v_date_label text := TRIM(COALESCE(p_event_date_label, ''));
  v_venue text := TRIM(COALESCE(p_venue, ''));
  v_desc text := TRIM(COALESCE(p_description, ''));
  v_code text := 'ACT-' || UPPER(REPLACE(LEFT(gen_random_uuid()::text, 8), '-', ''));
  v_win public.leap_registration_windows;
  v_act public.leap_activities;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Activity title must be between 3 and 200 characters.';
  END IF;
  IF v_type NOT IN ('TRAINING', 'MEETING', 'WORKSHOP', 'OTHER') THEN
    RAISE EXCEPTION 'Activity type must be TRAINING, MEETING, WORKSHOP, or OTHER.';
  END IF;
  IF char_length(v_date_label) < 2 OR char_length(v_date_label) > 120 THEN
    RAISE EXCEPTION 'Event date & time label is required.';
  END IF;
  IF char_length(v_venue) < 2 OR char_length(v_venue) > 200 THEN
    RAISE EXCEPTION 'Activity venue is required.';
  END IF;
  IF p_opening_at IS NULL OR p_closing_at IS NULL OR p_closing_at <= p_opening_at THEN
    RAISE EXCEPTION 'Closing deadline must be after opening timestamp.';
  END IF;

  INSERT INTO public.leap_registration_windows (
    title, target_type, activity_id, batch_no, opening_at, closing_at, created_by, created_role
  ) VALUES (
    v_title, 'ACTIVITY', v_code, v_batch, p_opening_at, p_closing_at, auth.uid(), v_role
  )
  RETURNING * INTO v_win;

  INSERT INTO public.leap_registration_audit_logs (
    window_id, action, actor_id, actor_role, previous_closing_at, new_closing_at, reason
  ) VALUES (
    v_win.id, 'CREATED', auth.uid(), v_role, NULL, p_closing_at, 'Activity registration window created.'
  );

  INSERT INTO public.leap_activities (
    window_id, activity_code, title, activity_type, batch_no, event_date_label, venue, description, created_by, created_role
  ) VALUES (
    v_win.id, v_code, v_title, v_type, v_batch, v_date_label, v_venue, v_desc, auth.uid(), v_role
  )
  RETURNING * INTO v_act;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_ACTIVITY_CREATED',
    'LEAP',
    v_act.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object(
      'activity_code', v_act.activity_code,
      'title', v_act.title,
      'activity_type', v_act.activity_type,
      'batch_no', v_act.batch_no,
      'window_id', v_win.id
    ),
    'LEAP activity event and registration deadline published'
  );

  RETURN v_act;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_leap_mock_test(
  p_title text,
  p_batch_no text,
  p_test_date date,
  p_max_marks integer DEFAULT 100,
  p_duration text DEFAULT NULL
)
RETURNS public.leap_mock_tests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_batch text := TRIM(COALESCE(p_batch_no, ''));
  v_duration text := COALESCE(NULLIF(TRIM(COALESCE(p_duration, '')), ''), '90 mins');
  v_max integer := COALESCE(p_max_marks, 100);
  v_row public.leap_mock_tests;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Mock test title must be between 3 and 200 characters.';
  END IF;
  IF p_test_date IS NULL THEN
    RAISE EXCEPTION 'Test date is required.';
  END IF;
  IF v_max < 1 OR v_max > 500 THEN
    RAISE EXCEPTION 'Max marks must be between 1 and 500.';
  END IF;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.leap_mock_tests (
    title, batch_no, test_date, duration, max_marks, status, created_by, created_role
  ) VALUES (
    v_title, v_batch, p_test_date, v_duration, v_max, 'UPCOMING', auth.uid(), v_role
  )
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_MOCK_TEST_CREATED',
    'LEAP',
    v_row.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object('title', v_row.title, 'batch_no', v_row.batch_no, 'max_marks', v_row.max_marks),
    'LEAP mock test created'
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.save_leap_mock_test_results(
  p_test_id uuid,
  p_publish_state text,
  p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_test public.leap_mock_tests;
  v_pub text := UPPER(TRIM(COALESCE(p_publish_state, 'DRAFT')));
  v_entry jsonb;
  v_stu_id uuid;
  v_absent boolean;
  v_score numeric(6,2);
  v_remarks text;
  v_stu public.profiles%ROWTYPE;
  v_saved integer := 0;
BEGIN
  IF p_test_id IS NULL THEN
    RAISE EXCEPTION 'Test ID is required.';
  END IF;
  IF v_pub NOT IN ('DRAFT', 'PUBLISHED') THEN
    RAISE EXCEPTION 'Publish state must be DRAFT or PUBLISHED.';
  END IF;
  IF p_entries IS NULL OR jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) = 0 THEN
    RAISE EXCEPTION 'At least one student result entry is required.';
  END IF;

  SELECT * INTO v_test
    FROM public.leap_mock_tests
   WHERE id = p_test_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP mock test not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_test.batch_no);

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries) LOOP
    v_stu_id := NULLIF(TRIM(COALESCE(v_entry ->> 'student_id', '')), '')::uuid;
    v_absent := COALESCE((v_entry ->> 'is_absent')::boolean, FALSE);
    v_remarks := NULLIF(TRIM(COALESCE(v_entry ->> 'remarks', '')), '');

    IF v_stu_id IS NULL THEN
      RAISE EXCEPTION 'Each mock test entry requires a valid student_id.';
    END IF;

    IF v_absent THEN
      v_score := NULL;
    ELSE
      IF NULLIF(TRIM(COALESCE(v_entry ->> 'scored_marks', '')), '') IS NULL THEN
        RAISE EXCEPTION 'Non-absent student % requires scored_marks.', v_stu_id;
      END IF;
      v_score := ROUND((v_entry ->> 'scored_marks')::numeric, 2);
      IF v_score < 0 OR v_score > v_test.max_marks THEN
        RAISE EXCEPTION 'Marks (%) must be between 0 and max marks (%).', v_score, v_test.max_marks;
      END IF;
    END IF;

    SELECT * INTO v_stu
      FROM public.profiles
     WHERE id = v_stu_id
       AND role = 'student'
       AND account_status = 'Active';

    IF v_stu.id IS NULL THEN
      RAISE EXCEPTION 'Student % is not an Active student account.', v_stu_id;
    END IF;

    IF UPPER(TRIM(v_test.batch_no)) <> 'ALL'
       AND UPPER(TRIM(COALESCE(v_stu.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_test.batch_no)) THEN
      RAISE EXCEPTION 'Student % belongs to batch %, not test batch %.',
        v_stu.identifier, COALESCE(v_stu.batch_no, 'unknown'), v_test.batch_no;
    END IF;

    IF v_role = 'mentor' AND v_stu.assigned_mentor_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'Forbidden: Mentors can only enter LEAP test marks for their assigned students.';
    END IF;

    INSERT INTO public.leap_mock_test_results (
      test_id, student_id, scored_marks, is_absent, remarks, graded_by, graded_at, updated_at
    ) VALUES (
      v_test.id, v_stu.id, v_score, v_absent, v_remarks, auth.uid(), NOW(), NOW()
    )
    ON CONFLICT (test_id, student_id) DO UPDATE
    SET scored_marks = EXCLUDED.scored_marks,
        is_absent = EXCLUDED.is_absent,
        remarks = EXCLUDED.remarks,
        graded_by = EXCLUDED.graded_by,
        graded_at = NOW(),
        updated_at = NOW();

    v_saved := v_saved + 1;
  END LOOP;

  UPDATE public.leap_mock_tests
     SET status = v_pub,
         updated_at = NOW()
   WHERE id = v_test.id;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    'LEAP_MOCK_RESULTS_SAVED',
    'LEAP',
    v_test.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object('status', v_pub, 'saved_count', v_saved, 'batch_no', v_test.batch_no),
    'LEAP mock test marks saved'
  );

  RETURN jsonb_build_object('test_id', v_test.id, 'status', v_pub, 'saved_count', v_saved);
END;
$$;

-- 5. Exclusive RPC Privileges
REVOKE ALL ON FUNCTION public.create_leap_programme(text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_programme(text, text, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_leap_training_session_status(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_leap_training_session_status(uuid, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_leap_session_attendance(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_leap_session_attendance(uuid, jsonb)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_mock_test(text, text, date, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_mock_test(text, text, date, integer, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_leap_mock_test_results(uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_leap_mock_test_results(uuid, text, jsonb)
  TO authenticated, service_role;
