-- ============================================================================
-- SGI 2.0 — 0035: Mentor Calendar Events & Custom Portal Types (No Defaults)
-- Depends on 202612060001–202612060034 (forward-only migration).
-- Enables Mentors and Admins to:
--   1. Create and delete multi-date custom calendar events in Supabase.
--   2. Manage (save & delete) custom Announcement & Calendar Event types
--      per author without hardcoded default type lock-in.
-- ============================================================================

-- 1. Saved Custom Category Types (Announcements & Calendar Events)
CREATE TABLE IF NOT EXISTS public.custom_portal_types (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope       text NOT NULL CHECK (scope IN ('ANNOUNCEMENT', 'CALENDAR_EVENT')),
  type_name   text NOT NULL,
  badge_color text NOT NULL DEFAULT '#2563eb',
  owner_id    uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_custom_portal_types_name_len CHECK (LENGTH(TRIM(type_name)) BETWEEN 1 AND 80),
  CONSTRAINT chk_custom_portal_types_color CHECK (badge_color ~ '^#[0-9A-Fa-f]{6}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_custom_portal_types_owner_scope_name
  ON public.custom_portal_types (owner_id, scope, LOWER(TRIM(type_name)));

CREATE INDEX IF NOT EXISTS idx_custom_portal_types_owner_scope
  ON public.custom_portal_types (owner_id, scope, created_at);

ALTER TABLE public.custom_portal_types ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.custom_portal_types FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.custom_portal_types TO authenticated;

DROP POLICY IF EXISTS custom_portal_types_select_own ON public.custom_portal_types;
CREATE POLICY custom_portal_types_select_own ON public.custom_portal_types
  FOR SELECT TO authenticated
  USING (
    owner_id = auth.uid()
    AND public.current_sgi_role() IN ('mentor', 'admin')
  );

-- 2. Save / Update Custom Portal Type RPC
CREATE OR REPLACE FUNCTION public.save_custom_portal_type(
  p_scope text,
  p_type_name text,
  p_badge_color text DEFAULT '#2563eb'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_scope text := UPPER(TRIM(COALESCE(p_scope, '')));
  v_name text := TRIM(COALESCE(p_type_name, ''));
  v_color text := COALESCE(NULLIF(TRIM(COALESCE(p_badge_color, '')), ''), '#2563eb');
  v_saved public.custom_portal_types%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT * INTO v_actor FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin account required.';
  END IF;

  IF v_scope NOT IN ('ANNOUNCEMENT', 'CALENDAR_EVENT') THEN
    RAISE EXCEPTION 'Invalid custom type scope "%".', v_scope;
  END IF;

  IF v_name = '' OR LENGTH(v_name) > 80 THEN
    RAISE EXCEPTION 'Type name is required and must be at most 80 characters.';
  END IF;

  IF v_color !~ '^#[0-9A-Fa-f]{6}$' THEN
    v_color := '#2563eb';
  END IF;

  INSERT INTO public.custom_portal_types (
    scope,
    type_name,
    badge_color,
    owner_id
  ) VALUES (
    v_scope,
    v_name,
    v_color,
    v_uid
  )
  ON CONFLICT (owner_id, scope, LOWER(TRIM(type_name)))
  DO UPDATE SET
    type_name = EXCLUDED.type_name,
    badge_color = EXCLUDED.badge_color
  RETURNING * INTO v_saved;

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'scope', v_saved.scope,
    'type_name', v_saved.type_name,
    'badge_color', v_saved.badge_color
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_custom_portal_type(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_custom_portal_type(text, text, text)
  TO authenticated;

-- 3. Delete Custom Portal Type RPC (Preserves historical announcements & events)
CREATE OR REPLACE FUNCTION public.delete_custom_portal_type(
  p_scope text,
  p_type_name text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_scope text := UPPER(TRIM(COALESCE(p_scope, '')));
  v_name text := TRIM(COALESCE(p_type_name, ''));
  v_deleted integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT * INTO v_actor FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin account required.';
  END IF;

  IF v_scope NOT IN ('ANNOUNCEMENT', 'CALENDAR_EVENT') THEN
    RAISE EXCEPTION 'Invalid custom type scope "%".', v_scope;
  END IF;

  IF v_name = '' THEN
    RAISE EXCEPTION 'Type name is required to delete.';
  END IF;

  WITH deleted_rows AS (
    DELETE FROM public.custom_portal_types c
     WHERE c.owner_id = v_uid
       AND c.scope = v_scope
       AND LOWER(TRIM(c.type_name)) = LOWER(v_name)
    RETURNING c.id
  )
  SELECT COUNT(*)::integer INTO v_deleted FROM deleted_rows;

  RETURN jsonb_build_object(
    'deleted_count', COALESCE(v_deleted, 0),
    'type_name', v_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_custom_portal_type(text, text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.delete_custom_portal_type(text, text)
  TO authenticated;

-- 4. Mentor / Institutional Custom Calendar Events Table
CREATE TABLE IF NOT EXISTS public.mentor_calendar_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_date  date NOT NULL,
  title       text NOT NULL,
  event_type  text NOT NULL,
  badge_color text NOT NULL DEFAULT '#2563eb',
  description text NOT NULL DEFAULT '',
  author_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('mentor', 'admin')),
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mentor_calendar_events_title_len CHECK (LENGTH(TRIM(title)) BETWEEN 1 AND 160),
  CONSTRAINT chk_mentor_calendar_events_type_len CHECK (LENGTH(TRIM(event_type)) BETWEEN 1 AND 80),
  CONSTRAINT chk_mentor_calendar_events_color CHECK (badge_color ~ '^#[0-9A-Fa-f]{6}$')
);

CREATE INDEX IF NOT EXISTS idx_mentor_calendar_events_date
  ON public.mentor_calendar_events (event_date, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mentor_calendar_events_author_date
  ON public.mentor_calendar_events (author_id, event_date);

ALTER TABLE public.mentor_calendar_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mentor_calendar_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.mentor_calendar_events TO authenticated;

DROP POLICY IF EXISTS mentor_calendar_events_select ON public.mentor_calendar_events;
CREATE POLICY mentor_calendar_events_select ON public.mentor_calendar_events
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (author_id = auth.uid() AND public.current_sgi_role() = 'mentor')
    OR (author_role = 'admin' AND public.current_sgi_role() IN ('mentor', 'student'))
    OR (
      public.current_sgi_role() = 'student'
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = auth.uid()
           AND p.account_status = 'Active'
           AND p.assigned_mentor_id = mentor_calendar_events.author_id
      )
    )
  );

-- 5. Create Multi-Date Calendar Events RPC + Consolidated Student Notification + Audit Log
CREATE OR REPLACE FUNCTION public.create_mentor_calendar_events(
  p_dates date[],
  p_title text,
  p_event_type text,
  p_badge_color text DEFAULT '#2563eb',
  p_description text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_type text := TRIM(COALESCE(p_event_type, ''));
  v_color text := COALESCE(NULLIF(TRIM(COALESCE(p_badge_color, '')), ''), '#2563eb');
  v_desc text := LEFT(TRIM(COALESCE(p_description, '')), 1000);
  v_unique_dates date[];
  v_created_rows jsonb := '[]'::jsonb;
  v_created_count integer := 0;
  v_batch_key uuid := gen_random_uuid();
  v_notif_rows jsonb := '[]'::jsonb;
  v_dispatched integer := 0;
  v_first_date date;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin account required to add calendar events.';
  END IF;

  IF v_title = '' OR LENGTH(v_title) > 160 THEN
    RAISE EXCEPTION 'Event title is required and must be at most 160 characters.';
  END IF;

  IF v_type = '' OR LENGTH(v_type) > 80 THEN
    RAISE EXCEPTION 'Event type is required and must be at most 80 characters.';
  END IF;

  IF v_color !~ '^#[0-9A-Fa-f]{6}$' THEN
    v_color := '#2563eb';
  END IF;

  SELECT COALESCE(array_agg(d ORDER BY d), ARRAY[]::date[])
    INTO v_unique_dates
    FROM (
      SELECT DISTINCT x AS d
        FROM unnest(COALESCE(p_dates, ARRAY[]::date[])) AS x
       WHERE x IS NOT NULL
    ) sub;

  IF COALESCE(array_length(v_unique_dates, 1), 0) = 0 THEN
    RAISE EXCEPTION 'Select at least one valid date for the calendar event.';
  END IF;

  IF array_length(v_unique_dates, 1) > 62 THEN
    RAISE EXCEPTION 'At most 62 dates can be added in a single calendar operation.';
  END IF;

  v_first_date := v_unique_dates[1];

  WITH inserted AS (
    INSERT INTO public.mentor_calendar_events (
      event_date,
      title,
      event_type,
      badge_color,
      description,
      author_id,
      author_role
    )
    SELECT
      d,
      v_title,
      v_type,
      v_color,
      v_desc,
      v_uid,
      v_actor.role
    FROM unnest(v_unique_dates) AS d
    RETURNING
      id,
      event_date,
      title,
      event_type,
      badge_color,
      description,
      author_id,
      author_role,
      created_at
  )
  SELECT
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', i.id,
          'event_date', i.event_date,
          'title', i.title,
          'event_type', i.event_type,
          'badge_color', i.badge_color,
          'description', i.description,
          'author_id', i.author_id,
          'author_role', i.author_role,
          'created_at', i.created_at
        )
        ORDER BY i.event_date
      ),
      '[]'::jsonb
    ),
    COUNT(*)::integer
    INTO v_created_rows, v_created_count
    FROM inserted i;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'recipient_id', p.id,
        'recipient_role', 'student',
        'notification_type', 'Calendar Event',
        'related_record_id', v_batch_key::text,
        'dedupe_key', 'CAL:' || v_batch_key::text,
        'delivery_status', 'DELIVERED',
        'title', v_type || ': ' || v_title,
        'message_plain', CASE
          WHEN v_created_count = 1 THEN 'Scheduled on ' || TO_CHAR(v_first_date, 'DD Mon YYYY') || CASE WHEN v_desc <> '' THEN ' — ' || LEFT(v_desc, 100) ELSE '' END
          ELSE 'Scheduled across ' || v_created_count::text || ' dates starting ' || TO_CHAR(v_first_date, 'DD Mon YYYY') || CASE WHEN v_desc <> '' THEN ' — ' || LEFT(v_desc, 90) ELSE '' END
        END,
        'category', 'General Announcements',
        'target_path', '/calendar'
      )
    ),
    '[]'::jsonb
  )
  INTO v_notif_rows
  FROM public.profiles p
  WHERE p.role = 'student'
    AND p.account_status = 'Active'
    AND (
      v_actor.role = 'admin'
      OR p.assigned_mentor_id = v_uid
    );

  IF jsonb_array_length(v_notif_rows) > 0 THEN
    SELECT COALESCE(public.insert_deduped_notifications(v_notif_rows), 0)
      INTO v_dispatched;
  END IF;

  INSERT INTO public.audit_logs (
    action,
    entity_type,
    entity_id,
    actor_id,
    actor_identifier,
    actor_role,
    updated_value
  ) VALUES (
    'CALENDAR_EVENT_CREATED',
    'mentor_calendar_event',
    v_batch_key::text,
    v_actor.id,
    v_actor.identifier,
    v_actor.role,
    jsonb_build_object(
      'title', v_title,
      'event_type', v_type,
      'dates', to_jsonb(v_unique_dates),
      'created_count', v_created_count,
      'notified_count', v_dispatched
    )
  );

  RETURN jsonb_build_object(
    'events', v_created_rows,
    'created_count', v_created_count,
    'notified_count', v_dispatched
  );
END;
$$;

REVOKE ALL ON FUNCTION public.create_mentor_calendar_events(date[], text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.create_mentor_calendar_events(date[], text, text, text, text)
  TO authenticated;

-- 6. Delete Custom Calendar Event RPC + Audit Log
CREATE OR REPLACE FUNCTION public.delete_mentor_calendar_event(
  p_event_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_existing public.mentor_calendar_events%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin account required.';
  END IF;

  IF p_event_id IS NULL THEN
    RAISE EXCEPTION 'Calendar event ID is required.';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.mentor_calendar_events e
   WHERE e.id = p_event_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Calendar event not found.';
  END IF;

  IF v_actor.role = 'mentor' AND v_existing.author_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Forbidden: Mentors can only delete their own calendar events.';
  END IF;

  DELETE FROM public.mentor_calendar_events WHERE id = p_event_id;

  INSERT INTO public.audit_logs (
    action,
    entity_type,
    entity_id,
    actor_id,
    actor_identifier,
    actor_role,
    previous_value
  ) VALUES (
    'CALENDAR_EVENT_DELETED',
    'mentor_calendar_event',
    p_event_id::text,
    v_actor.id,
    v_actor.identifier,
    v_actor.role,
    jsonb_build_object(
      'title', v_existing.title,
      'event_date', v_existing.event_date,
      'event_type', v_existing.event_type
    )
  );

  RETURN jsonb_build_object('deleted_id', p_event_id);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_mentor_calendar_event(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.delete_mentor_calendar_event(uuid)
  TO authenticated;
