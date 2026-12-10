-- ============================================================================
-- SGI 2.0 — 0024: Batch Active Semester Sync, LEAP Student Notifications,
--                  and LEAP PACC Tier Allocation RPC
-- Depends on 202612060001–202612060023 (forward-only migration).
-- ============================================================================

-- 1. Persistent PACC Tier Column on `public.profiles`
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS leap_tier text;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS chk_profiles_leap_tier;

ALTER TABLE public.profiles
  ADD CONSTRAINT chk_profiles_leap_tier
  CHECK (leap_tier IS NULL OR leap_tier IN ('ELITE', 'SUPER', 'ADVANCE'));

CREATE INDEX IF NOT EXISTS idx_profiles_leap_tier
  ON public.profiles (role, batch_no, leap_tier)
  WHERE role = 'student';

-- 2. Sync Batch Active Semester (`OPEN`) to `public.batches` and Active Student Profiles
--    Note: `public.semesters.end_date` is tentative; closing happens ONLY via manual Admin update.
CREATE OR REPLACE FUNCTION public.tg_semesters_sync_batch_active()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch_norm text := UPPER(TRIM(COALESCE(NEW.batch_no, '')));
  v_highest_open integer;
BEGIN
  IF NEW.status = 'OPEN' AND v_batch_norm <> '' THEN
    SELECT COALESCE(MAX(s.semester_no), NEW.semester_no)
      INTO v_highest_open
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = v_batch_norm
       AND s.status = 'OPEN';

    UPDATE public.batches
       SET semester_no = v_highest_open,
           academic_year_id = COALESCE(NEW.academic_year_id, academic_year_id),
           academic_year_label = NEW.academic_year_label,
           updated_at = NOW()
     WHERE UPPER(TRIM(batch_no)) = v_batch_norm;

    UPDATE public.profiles
       SET current_semester = v_highest_open,
           updated_at = NOW()
     WHERE role = 'student'
       AND UPPER(TRIM(COALESCE(batch_no, ''))) = v_batch_norm;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_semesters_sync_batch_active()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_semesters_sync_batch_active ON public.semesters;
CREATE TRIGGER trg_semesters_sync_batch_active
  AFTER INSERT OR UPDATE OF status, semester_no, academic_year_label, batch_no
  ON public.semesters
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_semesters_sync_batch_active();

-- Backfill batches & active student profiles whose batch currently has an OPEN semester
DO $$
DECLARE
  v_rec record;
BEGIN
  FOR v_rec IN
    SELECT DISTINCT ON (UPPER(TRIM(s.batch_no)))
           UPPER(TRIM(s.batch_no)) AS batch_norm,
           s.semester_no,
           s.academic_year_id,
           s.academic_year_label
      FROM public.semesters s
     WHERE s.status = 'OPEN'
       AND TRIM(COALESCE(s.batch_no, '')) <> ''
     ORDER BY UPPER(TRIM(s.batch_no)), s.semester_no DESC, s.updated_at DESC
  LOOP
    UPDATE public.batches
       SET semester_no = v_rec.semester_no,
           academic_year_id = COALESCE(v_rec.academic_year_id, academic_year_id),
           academic_year_label = v_rec.academic_year_label,
           updated_at = NOW()
     WHERE UPPER(TRIM(batch_no)) = v_rec.batch_norm
       AND (semester_no IS DISTINCT FROM v_rec.semester_no OR academic_year_label IS DISTINCT FROM v_rec.academic_year_label);

    UPDATE public.profiles
       SET current_semester = v_rec.semester_no,
           updated_at = NOW()
     WHERE role = 'student'
       AND UPPER(TRIM(COALESCE(batch_no, ''))) = v_rec.batch_norm
       AND current_semester IS DISTINCT FROM v_rec.semester_no;
  END LOOP;
END $$;

-- 3. Internal LEAP Student Notification Helper (never callable directly by clients)
CREATE OR REPLACE FUNCTION public.notify_leap_batch_students(
  p_batch_no text,
  p_actor_id uuid,
  p_actor_role text,
  p_title text,
  p_message text,
  p_related_id text,
  p_dedupe_prefix text
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch_norm text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_inserted integer := 0;
BEGIN
  INSERT INTO public.notifications (
    recipient_id,
    recipient_role,
    notification_type,
    related_record_id,
    dedupe_key,
    delivery_status,
    title,
    message_plain,
    category,
    target_path
  )
  SELECT
    s.id,
    'student',
    'LEAP Updates',
    p_related_id,
    p_dedupe_prefix || ':' || s.id::text,
    'DELIVERED',
    LEFT(COALESCE(NULLIF(TRIM(p_title), ''), 'LEAP Update'), 180),
    LEFT(COALESCE(NULLIF(TRIM(p_message), ''), 'Open LEAP Placement to view details.'), 360),
    'LEAP Updates',
    '/leap'
  FROM public.profiles s
  WHERE s.role = 'student'
    AND s.account_status = 'Active'
    AND (
      v_batch_norm = 'ALL'
      OR UPPER(TRIM(COALESCE(s.batch_no, ''))) = v_batch_norm
    )
    AND (
      p_actor_role = 'admin'
      OR s.assigned_mentor_id = p_actor_id
      OR EXISTS (
        SELECT 1
          FROM public.batches b
          JOIN public.profiles m ON m.id = p_actor_id
         WHERE UPPER(TRIM(b.batch_no)) = UPPER(TRIM(COALESCE(s.batch_no, '')))
           AND b.assigned_mentor_code = m.mentor_code
           AND b.status = 'ACTIVE'
      )
    )
  ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.notify_leap_batch_students(text, uuid, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 4. Audited LEAP PACC Tier Allocation RPC (Mentor for assigned cohort / Admin for any student)
CREATE OR REPLACE FUNCTION public.assign_leap_pacc_tier(
  p_student_id uuid,
  p_tier text DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_actor public.profiles%ROWTYPE;
  v_stu public.profiles%ROWTYPE;
  v_tier text := NULLIF(UPPER(TRIM(COALESCE(p_tier, ''))), '');
  v_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
  v_prev_tier text;
BEGIN
  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an active authorized Mentor or Admin may allocate LEAP PACC tiers.';
  END IF;

  IF p_student_id IS NULL THEN
    RAISE EXCEPTION 'Student id is required.';
  END IF;

  IF v_tier IS NOT NULL AND v_tier NOT IN ('ELITE', 'SUPER', 'ADVANCE') THEN
    RAISE EXCEPTION 'Invalid PACC tier (%). Must be ELITE, SUPER, ADVANCE, or NULL.', v_tier;
  END IF;

  IF v_reason IS NOT NULL AND char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Reason must be 500 characters or fewer.';
  END IF;

  SELECT * INTO v_stu
    FROM public.profiles
   WHERE id = p_student_id
     AND role = 'student'
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found.';
  END IF;

  IF v_role = 'mentor' AND v_stu.assigned_mentor_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Forbidden: Mentors can allocate PACC tiers only for assigned students.';
  END IF;

  v_prev_tier := v_stu.leap_tier;

  UPDATE public.profiles
     SET leap_tier = v_tier,
         updated_at = NOW()
   WHERE id = v_stu.id;

  SELECT * INTO v_actor FROM public.profiles WHERE id = v_uid;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, previous_value, updated_value, reason
  ) VALUES (
    'LEAP_PACC_TIER_ASSIGNED',
    'LEAP',
    COALESCE(v_stu.roll_no, v_stu.identifier, v_stu.id::text),
    v_uid,
    COALESCE(v_actor.mentor_code, v_actor.identifier, v_uid::text),
    v_role,
    jsonb_build_object('leap_tier', v_prev_tier),
    jsonb_build_object('leap_tier', v_tier, 'student_id', v_stu.id),
    COALESCE(v_reason, 'LEAP PACC tier updated')
  );

  INSERT INTO public.notifications (
    recipient_id,
    recipient_role,
    notification_type,
    related_record_id,
    dedupe_key,
    delivery_status,
    title,
    message_plain,
    category,
    target_path
  ) VALUES (
    v_stu.id,
    'student',
    'LEAP Updates',
    v_stu.id::text,
    'LEAP_PACC:' || v_stu.id::text || ':' || COALESCE(v_tier, 'UNASSIGNED') || ':' || gen_random_uuid()::text,
    'DELIVERED',
    CASE
      WHEN v_tier IS NULL THEN 'LEAP PACC Tier Cleared'
      ELSE 'LEAP PACC Tier Allocated: ' || v_tier
    END,
    CASE
      WHEN v_tier IS NULL THEN 'Your LEAP PACC placement tier allocation has been reset to Unassigned.'
      ELSE 'You have been allocated to the ' || v_tier || ' PACC tier in LEAP.'
    END,
    'LEAP Updates',
    '/leap'
  );

  RETURN jsonb_build_object(
    'student_id', v_stu.id,
    'roll_no', COALESCE(v_stu.roll_no, v_stu.identifier),
    'previous_tier', v_prev_tier,
    'leap_tier', v_tier
  );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_leap_pacc_tier(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assign_leap_pacc_tier(uuid, text, text)
  TO authenticated, service_role;

-- 5. Add LEAP Student Notifications to Activity, Window, Session & Decision RPCs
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

  PERFORM public.notify_leap_batch_students(
    v_act.batch_no,
    auth.uid(),
    v_role,
    'New LEAP ' || v_act.activity_type || ': ' || v_act.title,
    v_act.event_date_label || ' at ' || v_act.venue || '. Register before the deadline in LEAP.',
    v_act.id::text,
    'LEAP_ACT:' || v_act.id::text
  );

  RETURN v_act;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_leap_registration_window(
  p_title text,
  p_target_type text,
  p_activity_id text,
  p_batch_no text,
  p_opening_at timestamptz,
  p_closing_at timestamptz
)
RETURNS public.leap_registration_windows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows;
  v_title text := trim(COALESCE(p_title, ''));
  v_target_type text := UPPER(trim(COALESCE(p_target_type, '')));
  v_activity_id text := NULLIF(trim(COALESCE(p_activity_id, '')), '');
  v_batch text := trim(COALESCE(p_batch_no, ''));
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Window title must be between 3 and 200 characters.';
  END IF;
  IF v_target_type NOT IN ('ENROLLMENT', 'ACTIVITY') THEN
    RAISE EXCEPTION 'Target type must be ENROLLMENT or ACTIVITY.';
  END IF;
  IF v_activity_id IS NOT NULL AND char_length(v_activity_id) > 100 THEN
    RAISE EXCEPTION 'Activity identifier must be 100 characters or fewer.';
  END IF;
  IF p_opening_at IS NULL OR p_closing_at IS NULL OR p_closing_at <= p_opening_at THEN
    RAISE EXCEPTION 'Closing deadline must be after opening timestamp.';
  END IF;

  INSERT INTO public.leap_registration_windows (
    title, target_type, activity_id, batch_no, opening_at, closing_at, created_by, created_role
  ) VALUES (
    v_title,
    v_target_type,
    v_activity_id,
    v_batch,
    p_opening_at,
    p_closing_at,
    auth.uid(),
    v_role
  )
  RETURNING * INTO v_win;

  INSERT INTO public.leap_registration_audit_logs (
    window_id, action, actor_id, actor_role, previous_closing_at, new_closing_at, reason
  ) VALUES (
    v_win.id, 'CREATED', auth.uid(), v_role, NULL, p_closing_at, 'Registration window created.'
  );

  PERFORM public.notify_leap_batch_students(
    v_win.batch_no,
    auth.uid(),
    v_role,
    'LEAP ' || v_win.target_type || ' Window Open: ' || v_win.title,
    'Registration is configured for Batch ' || v_win.batch_no || '. Open LEAP Placement to submit before the deadline.',
    v_win.id::text,
    'LEAP_WIN_CREATED:' || v_win.id::text
  );

  RETURN v_win;
END;
$$;

CREATE OR REPLACE FUNCTION public.reopen_leap_registration_window(
  p_window_id uuid,
  p_new_closing_at timestamptz,
  p_reason text
)
RETURNS public.leap_registration_windows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows;
  v_prev_close timestamptz;
  v_reason text := trim(COALESCE(p_reason, ''));
BEGIN
  IF p_window_id IS NULL THEN
    RAISE EXCEPTION 'Window id is required.';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Audit reason (3-1000 chars) is required to reopen an expired or closed registration.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_win.batch_no);

  IF p_new_closing_at IS NULL OR p_new_closing_at <= NOW() OR p_new_closing_at <= v_win.opening_at THEN
    RAISE EXCEPTION 'New closing deadline must be in the future and after opening_at.';
  END IF;

  v_prev_close := v_win.closing_at;

  UPDATE public.leap_registration_windows
     SET closing_at = p_new_closing_at,
         manually_closed_at = NULL,
         manually_closed_by = NULL,
         reopened_count = reopened_count + 1
   WHERE id = p_window_id
   RETURNING * INTO v_win;

  INSERT INTO public.leap_registration_audit_logs (
    window_id, action, actor_id, actor_role, previous_closing_at, new_closing_at, reason
  ) VALUES (
    p_window_id, 'REOPENED', auth.uid(), v_role, v_prev_close, p_new_closing_at, v_reason
  );

  PERFORM public.notify_leap_batch_students(
    v_win.batch_no,
    auth.uid(),
    v_role,
    'LEAP Registration Window Reopened: ' || v_win.title,
    'Deadline extended for Batch ' || v_win.batch_no || '. Open LEAP Placement to submit or register.',
    v_win.id::text,
    'LEAP_WIN_REOPEN:' || v_win.id::text || ':' || v_win.reopened_count::text
  );

  RETURN v_win;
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

  PERFORM public.notify_leap_batch_students(
    v_row.batch_no,
    auth.uid(),
    v_role,
    'LEAP Session #' || v_row.session_number || ' Scheduled: ' || v_row.title,
    v_row.track || ' on ' || v_row.session_date::text || ' at ' || v_row.time_label || ' (' || v_row.venue || ').',
    v_row.id::text,
    'LEAP_SESS:' || v_row.id::text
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

  IF v_sess.status IN ('SUSPENDED', 'CANCELLED') THEN
    PERFORM public.notify_leap_batch_students(
      v_sess.batch_no,
      auth.uid(),
      v_role,
      'LEAP Session #' || v_sess.session_number || ' ' || v_sess.status || ': ' || v_sess.title,
      COALESCE(NULLIF(v_reason, ''), 'Check LEAP Training schedule for updated session status.'),
      v_sess.id::text,
      'LEAP_SESS_STATUS:' || v_sess.id::text || ':' || v_sess.status
    );
  END IF;

  RETURN v_sess;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_leap_modification(
  p_request_id uuid,
  p_decision text,
  p_remarks text
)
RETURNS public.leap_application_modification_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_req public.leap_application_modification_requests;
  v_app public.leap_applications;
  v_decision text := UPPER(trim(COALESCE(p_decision, '')));
  v_remarks text := NULLIF(trim(COALESCE(p_remarks, '')), '');
BEGIN
  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an active authorized Mentor or Admin may decide modification requests.';
  END IF;
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'Modification request id is required.';
  END IF;
  IF v_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Decision must be APPROVED or REJECTED.';
  END IF;
  IF v_remarks IS NOT NULL AND char_length(v_remarks) > 1000 THEN
    RAISE EXCEPTION 'Remarks must be 1000 characters or fewer.';
  END IF;
  IF v_decision = 'REJECTED' AND (v_remarks IS NULL OR char_length(v_remarks) < 3) THEN
    RAISE EXCEPTION 'Rejection remarks (3-1000 chars) are mandatory.';
  END IF;

  SELECT * INTO v_req FROM public.leap_application_modification_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.decision IS DISTINCT FROM 'PENDING' THEN
    RAISE EXCEPTION 'Pending modification request not found.';
  END IF;

  SELECT * INTO v_app FROM public.leap_applications WHERE id = v_req.application_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated LEAP application not found.';
  END IF;

  IF v_role = 'mentor'
     AND v_app.mentor_id IS DISTINCT FROM v_uid
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = v_app.student_id
          AND p.assigned_mentor_id = v_uid
     ) THEN
    RAISE EXCEPTION 'Mentors can review modification requests only for their assigned students.';
  END IF;

  UPDATE public.leap_application_modification_requests
     SET decision = v_decision,
         decided_by_mentor_id = v_uid,
         decision_date = NOW(),
         remarks = v_remarks
   WHERE id = p_request_id
   RETURNING * INTO v_req;

  BEGIN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    IF v_decision = 'APPROVED' THEN
      UPDATE public.leap_applications
         SET lifecycle_state = 'APPROVED',
             is_locked = FALSE,
             editable_fields_unlocked = v_req.allowed_fields,
             reviewed_by = v_uid,
             reviewed_at = NOW(),
             mentor_remarks = v_remarks,
             updated_at = NOW()
       WHERE id = v_app.id;
    ELSE
      UPDATE public.leap_applications
         SET lifecycle_state = 'REJECTED',
             is_locked = TRUE,
             editable_fields_unlocked = ARRAY[]::text[],
             reviewed_by = v_uid,
             reviewed_at = NOW(),
             mentor_remarks = v_remarks,
             updated_at = NOW()
       WHERE id = v_app.id;
    END IF;
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    RAISE;
  END;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_app.id,
    v_uid,
    v_role,
    CASE WHEN v_decision = 'APPROVED' THEN 'MOD_APPROVED' ELSE 'MOD_REJECTED' END,
    v_decision,
    v_req.original_values,
    v_remarks
  );

  INSERT INTO public.notifications (
    recipient_id,
    recipient_role,
    notification_type,
    related_record_id,
    dedupe_key,
    delivery_status,
    title,
    message_plain,
    category,
    target_path
  ) VALUES (
    v_app.student_id,
    'student',
    'LEAP Updates',
    v_req.id::text,
    'LEAP_MOD_DECISION:' || v_req.id::text,
    'DELIVERED',
    CASE
      WHEN v_decision = 'APPROVED' THEN 'LEAP Modification Approved'
      ELSE 'LEAP Modification Rejected'
    END,
    COALESCE(v_remarks, 'Your LEAP application modification request was marked ' || v_decision || '.'),
    'LEAP Updates',
    '/leap'
  )
  ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  RETURN v_req;
END;
$$;

CREATE OR REPLACE FUNCTION public.decide_leap_enrollment(
  p_application_id uuid,
  p_decision text,
  p_remarks text DEFAULT NULL
)
RETURNS public.leap_applications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_app public.leap_applications;
  v_updated public.leap_applications;
  v_decision text := UPPER(trim(COALESCE(p_decision, '')));
  v_remarks text := NULLIF(trim(COALESCE(p_remarks, '')), '');
BEGIN
  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an active authorized Mentor or Admin may decide LEAP enrollment applications.';
  END IF;
  IF p_application_id IS NULL THEN
    RAISE EXCEPTION 'LEAP application id is required.';
  END IF;
  IF v_decision NOT IN ('ACCEPTED', 'REJECTED') THEN
    RAISE EXCEPTION 'Enrollment decision must be ACCEPTED or REJECTED.';
  END IF;
  IF v_remarks IS NOT NULL AND char_length(v_remarks) > 1000 THEN
    RAISE EXCEPTION 'Remarks must be 1000 characters or fewer.';
  END IF;
  IF v_decision = 'REJECTED' AND (v_remarks IS NULL OR char_length(v_remarks) < 3) THEN
    RAISE EXCEPTION 'Remarks (3-1000 chars) are mandatory when rejecting a LEAP enrollment.';
  END IF;

  SELECT * INTO v_app FROM public.leap_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP application not found.';
  END IF;

  IF v_role = 'mentor'
     AND v_app.mentor_id IS DISTINCT FROM v_uid
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = v_app.student_id
          AND p.assigned_mentor_id = v_uid
     ) THEN
    RAISE EXCEPTION 'Mentors can review LEAP enrollments only for their assigned students.';
  END IF;

  IF v_app.lifecycle_state IS NULL OR v_app.lifecycle_state = 'DRAFT' OR v_app.enrollment_decision = 'NOT_SUBMITTED' THEN
    RAISE EXCEPTION 'Student must submit the LEAP application before enrollment review.';
  END IF;
  IF v_app.willing IS DISTINCT FROM 'YES' OR v_app.enrollment_decision = 'NOT_WILLING' THEN
    RAISE EXCEPTION 'Cannot approve or reject a NOT_WILLING LEAP declaration.';
  END IF;

  BEGIN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    UPDATE public.leap_applications
       SET enrollment_decision = v_decision,
           reviewed_by = v_uid,
           reviewed_at = NOW(),
           mentor_remarks = v_remarks,
           updated_at = NOW()
     WHERE id = v_app.id
     RETURNING * INTO v_updated;
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    RAISE;
  END;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_updated.id,
    v_uid,
    v_role,
    CASE WHEN v_decision = 'ACCEPTED' THEN 'ENROLLMENT_ACCEPTED' ELSE 'ENROLLMENT_REJECTED' END,
    v_updated.lifecycle_state,
    jsonb_build_object(
      'enrollmentDecision', v_updated.enrollment_decision,
      'willing', v_updated.willing,
      'leetcodeUrl', v_updated.leetcode_url,
      'hackerrankUrl', v_updated.hackerrank_url
    ),
    v_remarks
  );

  INSERT INTO public.notifications (
    recipient_id,
    recipient_role,
    notification_type,
    related_record_id,
    dedupe_key,
    delivery_status,
    title,
    message_plain,
    category,
    target_path
  ) VALUES (
    v_updated.student_id,
    'student',
    'LEAP Updates',
    v_updated.id::text,
    'LEAP_ENROLL:' || v_updated.id::text || ':' || v_decision,
    'DELIVERED',
    CASE
      WHEN v_decision = 'ACCEPTED' THEN 'LEAP Enrollment Accepted'
      ELSE 'LEAP Enrollment Rejected'
    END,
    COALESCE(v_remarks, 'Your LEAP enrollment application has been marked ' || v_decision || '.'),
    'LEAP Updates',
    '/leap'
  )
  ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;

  RETURN v_updated;
END;
$$;

-- 6. Re-affirm Execute Privileges on Updated Functions
REVOKE ALL ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_registration_window(text, text, text, text, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_registration_window(text, text, text, text, timestamptz, timestamptz)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reopen_leap_registration_window(uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_leap_registration_window(uuid, timestamptz, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.update_leap_training_session_status(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_leap_training_session_status(uuid, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.decide_leap_modification(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_modification(uuid, text, text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.decide_leap_enrollment(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_enrollment(uuid, text, text)
  TO authenticated, service_role;
