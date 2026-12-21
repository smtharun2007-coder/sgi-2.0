-- ============================================================================
-- SGI 2.0 — 0042: Activity <-> Programme Linking, Session Date Constraints,
--                  and Strict Enrolled-Student-Only LEAP Access Gate
-- Depends on 202612060001–202612060041 (additive forward-only migration).
-- ============================================================================

-- 1. Structured event date range on leap_activities + link from leap_programmes
ALTER TABLE public.leap_activities
  ADD COLUMN IF NOT EXISTS start_date date,
  ADD COLUMN IF NOT EXISTS end_date date;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'chk_leap_activities_date_range'
       AND conrelid = 'public.leap_activities'::regclass
  ) THEN
    ALTER TABLE public.leap_activities
      ADD CONSTRAINT chk_leap_activities_date_range
      CHECK (start_date IS NULL OR end_date IS NULL OR end_date >= start_date);
  END IF;
END $$;

-- Backfill structured dates from existing event_date_label where YYYY-MM-DD or DD-MM-YYYY appears
UPDATE public.leap_activities a
   SET start_date = parsed.first_date,
       end_date = COALESCE(parsed.second_date, parsed.first_date)
  FROM (
    SELECT
      act.id,
      (
        SELECT CASE
          WHEN m[1] ~ '^\d{4}-\d{2}-\d{2}$' THEN to_date(m[1], 'YYYY-MM-DD')
          ELSE to_date(m[1], 'DD-MM-YYYY')
        END
        FROM regexp_matches(act.event_date_label, '(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})', 'g') WITH ORDINALITY AS t(m, ord)
        WHERE ord = 1
        LIMIT 1
      ) AS first_date,
      (
        SELECT CASE
          WHEN m[1] ~ '^\d{4}-\d{2}-\d{2}$' THEN to_date(m[1], 'YYYY-MM-DD')
          ELSE to_date(m[1], 'DD-MM-YYYY')
        END
        FROM regexp_matches(act.event_date_label, '(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})', 'g') WITH ORDINALITY AS t(m, ord)
        WHERE ord = 2
        LIMIT 1
      ) AS second_date
    FROM public.leap_activities act
  ) parsed
 WHERE a.id = parsed.id
   AND parsed.first_date IS NOT NULL
   AND a.start_date IS NULL;

ALTER TABLE public.leap_programmes
  ADD COLUMN IF NOT EXISTS activity_id uuid REFERENCES public.leap_activities(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_leap_programmes_activity_id
  ON public.leap_programmes (activity_id);

-- 2. Enrollment check & Enrolled-only Notification Helpers
CREATE OR REPLACE FUNCTION public.is_student_leap_enrolled(p_student_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.leap_applications a
     WHERE a.student_id = p_student_id
       AND a.willing = 'YES'
       AND a.enrollment_decision = 'ACCEPTED'
  );
$$;

REVOKE ALL ON FUNCTION public.is_student_leap_enrolled(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_student_leap_enrolled(uuid)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.notify_leap_enrolled_batch_students(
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
    AND public.is_student_leap_enrolled(s.id)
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

REVOKE ALL ON FUNCTION public.notify_leap_enrolled_batch_students(text, uuid, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3. Update create_leap_programme to accept optional linked p_activity_id
DROP FUNCTION IF EXISTS public.create_leap_programme(text, text, text, text);

CREATE OR REPLACE FUNCTION public.create_leap_programme(
  p_title text,
  p_category text,
  p_batch_no text,
  p_eligibility text DEFAULT NULL,
  p_activity_id uuid DEFAULT NULL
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
  v_act public.leap_activities;
  v_row public.leap_programmes;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Programme title must be between 3 and 200 characters.';
  END IF;
  IF v_cat NOT IN ('Technical', 'Aptitude', 'Soft Skills', 'Placement', 'Other') THEN
    RAISE EXCEPTION 'Invalid programme category (%).', v_cat;
  END IF;

  IF p_activity_id IS NOT NULL THEN
    SELECT * INTO v_act FROM public.leap_activities WHERE id = p_activity_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked LEAP activity not found.';
    END IF;
    IF UPPER(TRIM(v_act.batch_no)) <> 'ALL'
       AND UPPER(TRIM(v_batch)) <> 'ALL'
       AND UPPER(TRIM(v_act.batch_no)) IS DISTINCT FROM UPPER(TRIM(v_batch)) THEN
      RAISE EXCEPTION 'Activity batch (%) does not match programme batch (%).', v_act.batch_no, v_batch;
    END IF;
  END IF;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.leap_programmes (
    title, category, batch_no, coordinator_id, coordinator_name, eligibility, activity_id, created_by, created_role
  ) VALUES (
    v_title,
    v_cat,
    v_batch,
    v_actor.id,
    COALESCE(v_actor.name, v_actor.identifier, 'Coordinator'),
    v_elig,
    p_activity_id,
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
    jsonb_build_object(
      'title', v_row.title,
      'category', v_row.category,
      'batch_no', v_row.batch_no,
      'activity_id', v_row.activity_id
    ),
    'LEAP training programme created'
  );

  RETURN v_row;
END;
$$;

-- 4. Link / Unlink Activity <-> Training Programme RPC
CREATE OR REPLACE FUNCTION public.link_leap_programme_activity(
  p_programme_id uuid,
  p_activity_id uuid DEFAULT NULL
)
RETURNS public.leap_programmes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_actor public.profiles%ROWTYPE;
  v_prog public.leap_programmes;
  v_act public.leap_activities;
BEGIN
  IF p_programme_id IS NULL THEN
    RAISE EXCEPTION 'Programme ID is required.';
  END IF;

  SELECT * INTO v_prog
    FROM public.leap_programmes
   WHERE id = p_programme_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP training programme not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_prog.batch_no);

  IF p_activity_id IS NOT NULL THEN
    SELECT * INTO v_act FROM public.leap_activities WHERE id = p_activity_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target LEAP activity not found.';
    END IF;
    IF UPPER(TRIM(v_act.batch_no)) <> 'ALL'
       AND UPPER(TRIM(v_prog.batch_no)) <> 'ALL'
       AND UPPER(TRIM(v_act.batch_no)) IS DISTINCT FROM UPPER(TRIM(v_prog.batch_no)) THEN
      RAISE EXCEPTION 'Activity batch (%) does not match programme batch (%).', v_act.batch_no, v_prog.batch_no;
    END IF;
  END IF;

  UPDATE public.leap_programmes
     SET activity_id = p_activity_id,
         updated_at = NOW()
   WHERE id = v_prog.id
   RETURNING * INTO v_prog;

  SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, updated_value, reason
  ) VALUES (
    CASE WHEN p_activity_id IS NULL THEN 'LEAP_PROGRAMME_ACTIVITY_UNLINKED' ELSE 'LEAP_PROGRAMME_ACTIVITY_LINKED' END,
    'LEAP',
    v_prog.id::text,
    auth.uid(),
    COALESCE(v_actor.mentor_code, v_actor.identifier, auth.uid()::text),
    v_role,
    jsonb_build_object('programme_id', v_prog.id, 'activity_id', p_activity_id),
    CASE WHEN p_activity_id IS NULL THEN 'Unlinked activity from LEAP programme' ELSE 'Linked LEAP activity to training programme' END
  );

  RETURN v_prog;
END;
$$;

-- 5. Update create_leap_activity_with_window with start_date, end_date, optional p_programme_id,
--    and enrolled-only notifications
DROP FUNCTION IF EXISTS public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz);

CREATE OR REPLACE FUNCTION public.create_leap_activity_with_window(
  p_title text,
  p_activity_type text,
  p_batch_no text,
  p_event_date_label text,
  p_venue text,
  p_description text,
  p_opening_at timestamptz,
  p_closing_at timestamptz,
  p_start_date date DEFAULT NULL,
  p_end_date date DEFAULT NULL,
  p_programme_id uuid DEFAULT NULL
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
  v_start_date date := p_start_date;
  v_end_date date := COALESCE(p_end_date, p_start_date);
  v_code text := 'ACT-' || UPPER(REPLACE(LEFT(gen_random_uuid()::text, 8), '-', ''));
  v_win public.leap_registration_windows;
  v_act public.leap_activities;
  v_prog public.leap_programmes;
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

  -- Fallback parse from event_date_label when p_start_date omitted
  IF v_start_date IS NULL THEN
    SELECT CASE
      WHEN m[1] ~ '^\d{4}-\d{2}-\d{2}$' THEN to_date(m[1], 'YYYY-MM-DD')
      ELSE to_date(m[1], 'DD-MM-YYYY')
    END
    INTO v_start_date
    FROM regexp_matches(v_date_label, '(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})', 'g') WITH ORDINALITY AS t(m, ord)
    WHERE ord = 1
    LIMIT 1;

    IF v_end_date IS NULL THEN
      SELECT CASE
        WHEN m[1] ~ '^\d{4}-\d{2}-\d{2}$' THEN to_date(m[1], 'YYYY-MM-DD')
        ELSE to_date(m[1], 'DD-MM-YYYY')
      END
      INTO v_end_date
      FROM regexp_matches(v_date_label, '(\d{4}-\d{2}-\d{2}|\d{2}-\d{2}-\d{4})', 'g') WITH ORDINALITY AS t(m, ord)
      WHERE ord = 2
      LIMIT 1;
    END IF;
    v_end_date := COALESCE(v_end_date, v_start_date);
  END IF;

  IF v_start_date IS NOT NULL AND v_end_date IS NOT NULL AND v_end_date < v_start_date THEN
    RAISE EXCEPTION 'Activity end date (%) cannot be before start date (%).',
      to_char(v_end_date, 'DD-MM-YYYY'), to_char(v_start_date, 'DD-MM-YYYY');
  END IF;

  IF p_programme_id IS NOT NULL THEN
    SELECT * INTO v_prog FROM public.leap_programmes WHERE id = p_programme_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target training programme not found.';
    END IF;
    IF UPPER(TRIM(v_prog.batch_no)) <> 'ALL'
       AND UPPER(TRIM(v_batch)) <> 'ALL'
       AND UPPER(TRIM(v_prog.batch_no)) IS DISTINCT FROM UPPER(TRIM(v_batch)) THEN
      RAISE EXCEPTION 'Programme batch (%) does not match activity batch (%).', v_prog.batch_no, v_batch;
    END IF;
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
    window_id, activity_code, title, activity_type, batch_no, event_date_label, start_date, end_date, venue, description, created_by, created_role
  ) VALUES (
    v_win.id, v_code, v_title, v_type, v_batch, v_date_label, v_start_date, v_end_date, v_venue, v_desc, auth.uid(), v_role
  )
  RETURNING * INTO v_act;

  IF p_programme_id IS NOT NULL THEN
    UPDATE public.leap_programmes
       SET activity_id = v_act.id,
           updated_at = NOW()
     WHERE id = p_programme_id;
  END IF;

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
      'start_date', v_act.start_date,
      'end_date', v_act.end_date,
      'programme_id', p_programme_id,
      'window_id', v_win.id
    ),
    'LEAP activity event and registration deadline published'
  );

  PERFORM public.notify_leap_enrolled_batch_students(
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

-- 6. Enforce linked activity date bounds on create_leap_training_session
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
  v_prog public.leap_programmes;
  v_act public.leap_activities;
  v_act_end date;
  v_row public.leap_training_sessions;
BEGIN
  v_role := public.assert_leap_window_authority(v_batch);

  IF char_length(v_title) < 3 OR char_length(v_title) > 200 THEN
    RAISE EXCEPTION 'Session title must be between 3 and 200 characters.';
  END IF;
  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'Session date is required.';
  END IF;

  IF p_programme_id IS NOT NULL THEN
    SELECT * INTO v_prog
      FROM public.leap_programmes
     WHERE id = p_programme_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected LEAP programme not found.';
    END IF;
    IF UPPER(TRIM(v_prog.batch_no)) <> 'ALL'
       AND UPPER(TRIM(v_batch)) <> 'ALL'
       AND UPPER(TRIM(v_prog.batch_no)) IS DISTINCT FROM UPPER(TRIM(v_batch)) THEN
      RAISE EXCEPTION 'Session batch (%) does not match programme batch (%).', v_batch, v_prog.batch_no;
    END IF;

    IF v_prog.activity_id IS NOT NULL THEN
      SELECT * INTO v_act FROM public.leap_activities WHERE id = v_prog.activity_id;
      IF FOUND AND v_act.start_date IS NOT NULL THEN
        v_act_end := COALESCE(v_act.end_date, v_act.start_date);
        IF p_session_date < v_act.start_date OR p_session_date > v_act_end THEN
          RAISE EXCEPTION 'Session date (%) must be within linked activity "%" dates (% to %).',
            to_char(p_session_date, 'DD-MM-YYYY'),
            v_act.title,
            to_char(v_act.start_date, 'DD-MM-YYYY'),
            to_char(v_act_end, 'DD-MM-YYYY');
        END IF;
      END IF;
    END IF;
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
      'session_date', v_row.session_date,
      'programme_id', p_programme_id
    ),
    'LEAP training session scheduled'
  );

  PERFORM public.notify_leap_enrolled_batch_students(
    v_row.batch_no,
    auth.uid(),
    v_role,
    'LEAP Session #' || v_row.session_number || ' Scheduled: ' || v_row.title,
    v_row.track || ' on ' || to_char(v_row.session_date, 'DD-MM-YYYY') || ' at ' || v_row.time_label || ' (' || v_row.venue || ').',
    v_row.id::text,
    'LEAP_SESS:' || v_row.id::text
  );

  RETURN v_row;
END;
$$;

-- 7. Enforce LEAP enrollment gate on register_leap_activity, save_leap_session_attendance,
--    save_leap_mock_test_results, and Willing:NO modification re-submit ordering
CREATE OR REPLACE FUNCTION public.register_leap_activity(
  p_window_id uuid,
  p_activity_id text
)
RETURNS public.leap_activity_registrations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student public.profiles%ROWTYPE;
  v_win public.leap_registration_windows%ROWTYPE;
  v_app public.leap_applications%ROWTYPE;
  v_activity_id text := TRIM(COALESCE(p_activity_id, ''));
  v_reg public.leap_activity_registrations%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR public.current_sgi_role() IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only active authenticated students may register for LEAP activities.';
  END IF;
  IF p_window_id IS NULL OR v_activity_id = '' THEN
    RAISE EXCEPTION 'window_id and activity_id are required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  IF v_student.id IS NULL OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Active student profile required.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF v_win.id IS NULL THEN RAISE EXCEPTION 'Activity registration window not found.'; END IF;
  IF v_win.target_type <> 'ACTIVITY' THEN
    RAISE EXCEPTION 'Selected window is not an ACTIVITY registration window.';
  END IF;
  IF NULLIF(TRIM(COALESCE(v_win.activity_id, '')), '') IS NOT NULL
     AND TRIM(v_win.activity_id) IS DISTINCT FROM v_activity_id THEN
    RAISE EXCEPTION 'Activity ID does not belong to this registration window.';
  END IF;
  IF UPPER(TRIM(COALESCE(v_win.batch_no, ''))) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_win.batch_no)) THEN
    RAISE EXCEPTION 'Activity registration window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;
  IF public.leap_window_effective_status(v_win) <> 'OPEN' THEN
    RAISE EXCEPTION 'Registration period ended — deadline enforcement triggered.';
  END IF;

  -- Strictly gate LEAP activity registration to enrolled LEAP students (Willing: YES & ACCEPTED)
  SELECT * INTO v_app
    FROM public.leap_applications a
   WHERE a.student_id = v_uid
   ORDER BY a.updated_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only enrolled LEAP students can register for LEAP activities. Submit your LEAP enrollment application first.';
  END IF;
  IF v_app.willing IS DISTINCT FROM 'YES' OR v_app.enrollment_decision = 'NOT_WILLING' THEN
    RAISE EXCEPTION 'Students who opted out of LEAP (Willing: No) cannot register for LEAP activities.';
  END IF;
  IF v_app.enrollment_decision = 'REJECTED' THEN
    RAISE EXCEPTION 'Your LEAP enrollment was not accepted; LEAP activity registration is restricted.';
  END IF;
  IF v_app.enrollment_decision IS DISTINCT FROM 'ACCEPTED' THEN
    RAISE EXCEPTION 'Your LEAP enrollment must be Accepted by your Mentor before registering for LEAP activities.';
  END IF;

  INSERT INTO public.leap_activity_registrations (activity_id, window_id, student_id)
  VALUES (v_activity_id, p_window_id, v_uid)
  RETURNING * INTO v_reg;

  RETURN v_reg;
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

    IF NOT public.is_student_leap_enrolled(v_stu.id) THEN
      RAISE EXCEPTION 'Student % is not enrolled in LEAP (Willing: Yes & Accepted required for session attendance).',
        COALESCE(v_stu.roll_no, v_stu.identifier, v_stu.id::text);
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

    IF NOT public.is_student_leap_enrolled(v_stu.id) THEN
      RAISE EXCEPTION 'Student % is not enrolled in LEAP (Willing: Yes & Accepted required).',
        COALESCE(v_stu.roll_no, v_stu.identifier, v_stu.id::text);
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

-- Fix submit_leap_application modification case where an ACCEPTED student switches willing -> NO
CREATE OR REPLACE FUNCTION public.submit_leap_application(
  p_window_id uuid,
  p_willing text,
  p_mentor_id uuid,
  p_leetcode_url text,
  p_hackerrank_url text,
  p_declaration boolean
)
RETURNS public.leap_applications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_student public.profiles;
  v_mentor public.profiles;
  v_win public.leap_registration_windows;
  v_status text;
  v_existing public.leap_applications;
  v_result public.leap_applications;
  v_is_approved_mod boolean := FALSE;
  v_willing text := UPPER(trim(COALESCE(p_willing, '')));
  v_leetcode text := trim(COALESCE(p_leetcode_url, ''));
  v_hackerrank text := trim(COALESCE(p_hackerrank_url, ''));
  v_declaration boolean := COALESCE(p_declaration, FALSE);
  v_win_batch text;
BEGIN
  IF v_uid IS NULL OR v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only active authenticated students may submit LEAP applications.';
  END IF;
  IF p_window_id IS NULL THEN
    RAISE EXCEPTION 'LEAP registration window id is required.';
  END IF;
  IF v_willing NOT IN ('YES', 'NO') THEN
    RAISE EXCEPTION 'Willingness must be YES or NO.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Student profile must be active.';
  END IF;

  IF v_student.assigned_mentor_id IS NULL THEN
    RAISE EXCEPTION 'An assigned active Mentor is required before submitting LEAP enrollment.';
  END IF;
  IF p_mentor_id IS NOT NULL AND p_mentor_id IS DISTINCT FROM v_student.assigned_mentor_id THEN
    RAISE EXCEPTION 'Forbidden: You cannot target an unassigned mentor.';
  END IF;

  SELECT * INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id AND role = 'mentor' AND account_status = 'Active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assigned Mentor must be an active Mentor profile.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LEAP registration window not found.'; END IF;
  IF v_win.target_type <> 'ENROLLMENT' THEN
    RAISE EXCEPTION 'LEAP application submission requires an ENROLLMENT registration window.';
  END IF;

  v_win_batch := trim(COALESCE(v_win.batch_no, ''));
  IF v_win_batch = '' THEN RAISE EXCEPTION 'Registration window batch configuration is invalid.'; END IF;
  IF UPPER(v_win_batch) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(v_win_batch) THEN
    RAISE EXCEPTION 'Registration window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Registration period is % (deadline enforcement triggered).', COALESCE(v_status, 'CLOSED');
  END IF;

  IF char_length(v_leetcode) > 512 OR char_length(v_hackerrank) > 512 THEN
    RAISE EXCEPTION 'Profile URLs must be 512 characters or fewer.';
  END IF;

  IF v_willing = 'YES' THEN
    IF v_declaration IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Declaration acceptance is mandatory.';
    END IF;
    IF v_leetcode !~* '^https?://([a-z0-9-]+\.)*leetcode\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid LeetCode profile URL.';
    END IF;
    IF v_hackerrank !~* '^https?://([a-z0-9-]+\.)*hackerrank\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid HackerRank profile URL.';
    END IF;
  END IF;

  SELECT * INTO v_existing FROM public.leap_applications
   WHERE student_id = v_uid AND window_id = p_window_id FOR UPDATE;

  IF FOUND THEN
    v_is_approved_mod := (
      v_existing.lifecycle_state = 'APPROVED'
      AND COALESCE(array_length(v_existing.editable_fields_unlocked, 1), 0) > 0
    );
    IF v_existing.is_locked IS TRUE AND NOT v_is_approved_mod THEN
      RAISE EXCEPTION 'Application is LOCKED and cannot be modified without Mentor approval.';
    END IF;
    IF v_is_approved_mod THEN
      IF NOT ('willing' = ANY(v_existing.editable_fields_unlocked)) AND v_willing IS DISTINCT FROM v_existing.willing THEN
        RAISE EXCEPTION 'Field "willing" was not approved for modification.';
      END IF;
      IF NOT ('leetcodeUrl' = ANY(v_existing.editable_fields_unlocked)) AND v_leetcode IS DISTINCT FROM v_existing.leetcode_url THEN
        RAISE EXCEPTION 'Field "leetcodeUrl" was not approved for modification.';
      END IF;
      IF NOT ('hackerrankUrl' = ANY(v_existing.editable_fields_unlocked)) AND v_hackerrank IS DISTINCT FROM v_existing.hackerrank_url THEN
        RAISE EXCEPTION 'Field "hackerrankUrl" was not approved for modification.';
      END IF;
    END IF;

    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    UPDATE public.leap_applications
       SET willing = v_willing,
           mentor_id = v_student.assigned_mentor_id,
           leetcode_url = CASE WHEN v_willing = 'YES' THEN v_leetcode ELSE '' END,
           hackerrank_url = CASE WHEN v_willing = 'YES' THEN v_hackerrank ELSE '' END,
           declaration_accepted = CASE WHEN v_willing = 'YES' THEN TRUE ELSE FALSE END,
           lifecycle_state = 'LOCKED',
           is_locked = TRUE,
           editable_fields_unlocked = ARRAY[]::text[],
           enrollment_decision = CASE
             WHEN v_willing = 'NO' THEN 'NOT_WILLING'
             WHEN v_existing.enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED'
             ELSE 'PENDING'
           END,
           submitted_at = NOW(),
           updated_at = NOW()
     WHERE id = v_existing.id
     RETURNING * INTO v_result;
  ELSE
    INSERT INTO public.leap_applications (
      student_id, student_roll, mentor_id, window_id, willing,
      leetcode_url, hackerrank_url, declaration_accepted,
      lifecycle_state, is_locked, enrollment_decision, submitted_at
    ) VALUES (
      v_uid, v_student.identifier, v_student.assigned_mentor_id, p_window_id, v_willing,
      CASE WHEN v_willing = 'YES' THEN v_leetcode ELSE '' END,
      CASE WHEN v_willing = 'YES' THEN v_hackerrank ELSE '' END,
      CASE WHEN v_willing = 'YES' THEN TRUE ELSE FALSE END,
      'LOCKED', TRUE,
      CASE WHEN v_willing = 'YES' THEN 'PENDING' ELSE 'NOT_WILLING' END,
      NOW()
    )
    RETURNING * INTO v_result;
  END IF;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_result.id,
    v_uid,
    'student',
    CASE WHEN v_is_approved_mod THEN 'MODIFIED_AND_RELOCKED' ELSE 'SUBMITTED_LOCKED' END,
    'LOCKED',
    jsonb_build_object(
      'willing', v_result.willing,
      'mentorId', v_result.mentor_id,
      'leetcodeUrl', v_result.leetcode_url,
      'hackerrankUrl', v_result.hackerrank_url
    ),
    CASE WHEN v_is_approved_mod THEN 'Applied Mentor-approved changes and re-locked.' ELSE 'Initial LEAP application submitted and locked.' END
  );

  RETURN v_result;
END;
$$;

-- 8. Exclusive Least-Privilege RPC Grants
REVOKE ALL ON FUNCTION public.create_leap_programme(text, text, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_programme(text, text, text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.link_leap_programme_activity(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.link_leap_programme_activity(uuid, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz, date, date, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_activity_with_window(text, text, text, text, text, text, timestamptz, timestamptz, date, date, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_training_session(text, text, text, date, text, text, uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.register_leap_activity(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.register_leap_activity(uuid, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.save_leap_session_attendance(uuid, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_leap_session_attendance(uuid, jsonb)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.save_leap_mock_test_results(uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_leap_mock_test_results(uuid, text, jsonb)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean)
  TO authenticated;
