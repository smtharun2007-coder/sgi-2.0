-- ============================================================================
-- SGI 2.0 — 0025: Authenticated Announcements Authoring & Notification RPCs
-- Depends on 202612060001–202612060024 (forward-only migration).
-- Preserves `public.announcements` SELECT-only table grant on `authenticated`
-- while enabling audited Mentor/Admin creation, editing, publishing & deletion.
-- ============================================================================

-- 1. Align `announcements.target_role` check constraint with `announcements_select` (0018/0019)
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.announcements'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%target_role%'
  LOOP
    EXECUTE pg_catalog.format(
      'ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS %I',
      v_con.conname
    );
  END LOOP;

  ALTER TABLE public.announcements
    ADD CONSTRAINT chk_announcements_target_role
    CHECK (target_role IN ('All', 'Students', 'Mentors', 'Admins'));
END
$$;

-- 2. Save (Create / Update / Draft / Publish) Announcement + Audited Notification Fan-Out
CREATE OR REPLACE FUNCTION public.save_announcement_record(
  p_id uuid DEFAULT NULL,
  p_title text DEFAULT '',
  p_body_sanitized text DEFAULT '',
  p_category_type text DEFAULT 'General Notice',
  p_badge_color text DEFAULT '#3B82F6',
  p_priority text DEFAULT 'Normal',
  p_status text DEFAULT 'DRAFT',
  p_target_role text DEFAULT 'All',
  p_target_departments text[] DEFAULT ARRAY['All']::text[],
  p_target_batches text[] DEFAULT ARRAY['All']::text[],
  p_target_years text[] DEFAULT ARRAY['All']::text[],
  p_target_sections text[] DEFAULT ARRAY['All']::text[],
  p_recipient_rolls text[] DEFAULT ARRAY[]::text[],
  p_attachments jsonb DEFAULT '[]'::jsonb,
  p_publish_at timestamptz DEFAULT NULL,
  p_expires_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_existing public.announcements%ROWTYPE;
  v_saved public.announcements%ROWTYPE;
  v_title text := TRIM(COALESCE(p_title, ''));
  v_body text := TRIM(COALESCE(p_body_sanitized, ''));
  v_cat text := COALESCE(NULLIF(TRIM(COALESCE(p_category_type, '')), ''), 'General Notice');
  v_color text := COALESCE(NULLIF(TRIM(COALESCE(p_badge_color, '')), ''), '#3B82F6');
  v_priority text := COALESCE(NULLIF(TRIM(COALESCE(p_priority, '')), ''), 'Normal');
  v_status text := UPPER(COALESCE(NULLIF(TRIM(COALESCE(p_status, '')), ''), 'DRAFT'));
  v_target_role text := COALESCE(NULLIF(TRIM(COALESCE(p_target_role, '')), ''), 'All');
  v_depts text[] := COALESCE(NULLIF(p_target_departments, '{}'::text[]), ARRAY['All']::text[]);
  v_batches text[] := COALESCE(NULLIF(p_target_batches, '{}'::text[]), ARRAY['All']::text[]);
  v_years text[] := COALESCE(NULLIF(p_target_years, '{}'::text[]), ARRAY['All']::text[]);
  v_sections text[] := COALESCE(NULLIF(p_target_sections, '{}'::text[]), ARRAY['All']::text[]);
  v_rolls text[] := COALESCE(p_recipient_rolls, ARRAY[]::text[]);
  v_attachments jsonb := COALESCE(p_attachments, '[]'::jsonb);
  v_plain_preview text;
  v_notif_rows jsonb := '[]'::jsonb;
  v_dispatched integer := 0;
  v_now timestamptz := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('admin', 'mentor') THEN
    RAISE EXCEPTION 'Forbidden: Active Admin or Mentor account required to author announcements.';
  END IF;

  IF v_title = '' OR LENGTH(v_title) > 200 THEN
    RAISE EXCEPTION 'Announcement title is required and must be at most 200 characters.';
  END IF;

  IF v_body = '' THEN
    RAISE EXCEPTION 'Announcement body content is required.';
  END IF;

  IF v_color !~ '^#[0-9A-Fa-f]{6}$' THEN
    v_color := '#3B82F6';
  END IF;

  IF v_priority NOT IN ('Normal', 'Important', 'Urgent') THEN
    RAISE EXCEPTION 'Invalid announcement priority "%".', v_priority;
  END IF;

  IF v_status NOT IN ('DRAFT', 'PUBLISHED', 'ARCHIVED') THEN
    RAISE EXCEPTION 'Invalid announcement status "%".', v_status;
  END IF;

  IF v_target_role NOT IN ('All', 'Students', 'Mentors', 'Admins') THEN
    RAISE EXCEPTION 'Invalid target_role "%".', v_target_role;
  END IF;

  IF p_publish_at IS NOT NULL AND p_expires_at IS NOT NULL AND p_expires_at <= p_publish_at THEN
    RAISE EXCEPTION 'Expiry date/time must be after publish date/time.';
  END IF;

  IF jsonb_typeof(v_attachments) <> 'array' THEN
    RAISE EXCEPTION 'Attachments must be a JSON array.';
  END IF;

  IF jsonb_array_length(v_attachments) > 8 THEN
    RAISE EXCEPTION 'At most 8 attachments are supported per announcement.';
  END IF;

  -- Mentors author student notices only
  IF v_actor.role = 'mentor' THEN
    v_target_role := 'Students';
  END IF;

  IF p_id IS NOT NULL THEN
    SELECT *
      INTO v_existing
      FROM public.announcements a
     WHERE a.id = p_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Announcement not found.';
    END IF;

    IF v_actor.role = 'mentor' AND (v_existing.author_id IS DISTINCT FROM v_uid OR v_existing.author_role <> 'mentor') THEN
      RAISE EXCEPTION 'Forbidden: Mentors can only modify their own announcements.';
    END IF;

    UPDATE public.announcements
       SET title = v_title,
           body_sanitized = v_body,
           category_type = v_cat,
           badge_color = v_color,
           priority = v_priority,
           status = v_status,
           target_role = v_target_role,
           target_departments = v_depts,
           target_batches = v_batches,
           target_years = v_years,
           target_sections = v_sections,
           recipient_rolls = v_rolls,
           attachments = v_attachments,
           publish_at = p_publish_at,
           expires_at = p_expires_at,
           updated_at = v_now
     WHERE id = p_id
     RETURNING * INTO v_saved;
  ELSE
    INSERT INTO public.announcements (
      title,
      body_sanitized,
      category_type,
      badge_color,
      priority,
      status,
      target_role,
      target_departments,
      target_batches,
      target_years,
      target_sections,
      recipient_rolls,
      attachments,
      publish_at,
      expires_at,
      author_id,
      author_role,
      created_at,
      updated_at
    ) VALUES (
      v_title,
      v_body,
      v_cat,
      v_color,
      v_priority,
      v_status,
      v_target_role,
      v_depts,
      v_batches,
      v_years,
      v_sections,
      v_rolls,
      v_attachments,
      p_publish_at,
      p_expires_at,
      v_uid,
      v_actor.role,
      v_now,
      v_now
    )
    RETURNING * INTO v_saved;
  END IF;

  IF v_saved.status = 'PUBLISHED'
     AND (v_saved.publish_at IS NULL OR v_saved.publish_at <= v_now)
     AND (v_saved.expires_at IS NULL OR v_saved.expires_at >= v_now) THEN
    v_plain_preview := LEFT(
      TRIM(REGEXP_REPLACE(REGEXP_REPLACE(v_saved.body_sanitized, '<[^>]+>', ' ', 'g'), '\s+', ' ', 'g')),
      140
    );
    IF v_plain_preview = '' THEN
      v_plain_preview := v_saved.title;
    END IF;

    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'recipient_id', p.id,
          'recipient_role', p.role,
          'notification_type', 'General Announcements',
          'related_record_id', v_saved.id::text,
          'dedupe_key', 'ANN:' || v_saved.id::text,
          'delivery_status', 'DELIVERED',
          'title', v_saved.category_type || ': ' || v_saved.title,
          'message_plain', v_plain_preview,
          'category', 'General Announcements',
          'target_path', CASE
            WHEN p.role = 'mentor' THEN '/mentor/announcements'
            WHEN p.role = 'admin' THEN '/admin/announcements'
            ELSE '/announcements'
          END
        )
      ),
      '[]'::jsonb
    )
    INTO v_notif_rows
    FROM public.profiles p
    WHERE p.account_status = 'Active'
      AND (
        v_saved.target_role = 'All'
        OR (v_saved.target_role = 'Students' AND p.role = 'student')
        OR (v_saved.target_role = 'Mentors' AND p.role = 'mentor')
        OR (v_saved.target_role = 'Admins' AND p.role = 'admin')
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM unnest(v_saved.recipient_rolls) AS r
           WHERE NULLIF(TRIM(r), '') IS NOT NULL
        )
        OR UPPER(COALESCE(NULLIF(TRIM(p.roll_no), ''), NULLIF(TRIM(p.identifier), ''), '')) = ANY (
          SELECT UPPER(TRIM(r)) FROM unnest(v_saved.recipient_rolls) AS r
           WHERE NULLIF(TRIM(r), '') IS NOT NULL
        )
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM unnest(v_saved.target_departments) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
        OR EXISTS (SELECT 1 FROM unnest(v_saved.target_departments) AS x WHERE UPPER(TRIM(x)) = 'ALL')
        OR LOWER(COALESCE(p.department, '')) = ANY (
          SELECT LOWER(TRIM(x)) FROM unnest(v_saved.target_departments) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM unnest(v_saved.target_batches) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
        OR EXISTS (SELECT 1 FROM unnest(v_saved.target_batches) AS x WHERE UPPER(TRIM(x)) = 'ALL')
        OR LOWER(COALESCE(p.batch_no, '')) = ANY (
          SELECT LOWER(TRIM(x)) FROM unnest(v_saved.target_batches) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM unnest(v_saved.target_years) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
        OR EXISTS (SELECT 1 FROM unnest(v_saved.target_years) AS x WHERE UPPER(TRIM(x)) = 'ALL')
        OR LOWER(COALESCE(p.year_label, '')) = ANY (
          SELECT LOWER(TRIM(x)) FROM unnest(v_saved.target_years) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
      )
      AND (
        NOT EXISTS (
          SELECT 1 FROM unnest(v_saved.target_sections) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
        OR EXISTS (SELECT 1 FROM unnest(v_saved.target_sections) AS x WHERE UPPER(TRIM(x)) = 'ALL')
        OR UPPER(COALESCE(p.section, '')) = ANY (
          SELECT UPPER(TRIM(x)) FROM unnest(v_saved.target_sections) AS x
           WHERE NULLIF(TRIM(x), '') IS NOT NULL
        )
      );

    IF jsonb_array_length(v_notif_rows) > 0 THEN
      SELECT COALESCE(public.insert_deduped_notifications(v_notif_rows), 0)
        INTO v_dispatched;
    END IF;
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
    CASE
      WHEN v_saved.status = 'PUBLISHED' THEN 'ANNOUNCEMENT_PUBLISHED'
      WHEN v_saved.status = 'ARCHIVED' THEN 'ANNOUNCEMENT_ARCHIVED'
      ELSE 'ANNOUNCEMENT_DRAFT_SAVED'
    END,
    'announcement',
    v_saved.id::text,
    v_actor.id,
    v_actor.identifier,
    v_actor.role,
    jsonb_build_object(
      'title', v_saved.title,
      'status', v_saved.status,
      'target_role', v_saved.target_role,
      'dispatched_count', v_dispatched
    )
  );

  RETURN jsonb_build_object(
    'id', v_saved.id,
    'status', v_saved.status,
    'dispatched_count', v_dispatched
  );
END;
$$;

REVOKE ALL ON FUNCTION public.save_announcement_record(
  uuid, text, text, text, text, text, text, text, text[], text[], text[], text[], text[], jsonb, timestamptz, timestamptz
) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.save_announcement_record(
  uuid, text, text, text, text, text, text, text, text[], text[], text[], text[], text[], jsonb, timestamptz, timestamptz
) TO authenticated;

-- 3. Delete Announcement RPC
CREATE OR REPLACE FUNCTION public.delete_announcement_record(
  p_announcement_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_actor public.profiles%ROWTYPE;
  v_existing public.announcements%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authenticated session required.';
  END IF;

  SELECT * INTO v_actor FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND OR v_actor.account_status <> 'Active' OR v_actor.role NOT IN ('admin', 'mentor') THEN
    RAISE EXCEPTION 'Forbidden: Active Admin or Mentor account required.';
  END IF;

  IF p_announcement_id IS NULL THEN
    RAISE EXCEPTION 'Announcement ID is required.';
  END IF;

  SELECT *
    INTO v_existing
    FROM public.announcements a
   WHERE a.id = p_announcement_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Announcement not found.';
  END IF;

  IF v_actor.role = 'mentor' AND (v_existing.author_id IS DISTINCT FROM v_uid OR v_existing.author_role <> 'mentor') THEN
    RAISE EXCEPTION 'Forbidden: Mentors can only delete their own announcements.';
  END IF;

  DELETE FROM public.announcements WHERE id = p_announcement_id;

  INSERT INTO public.audit_logs (
    action,
    entity_type,
    entity_id,
    actor_id,
    actor_identifier,
    actor_role,
    previous_value
  ) VALUES (
    'ANNOUNCEMENT_DELETED',
    'announcement',
    p_announcement_id::text,
    v_actor.id,
    v_actor.identifier,
    v_actor.role,
    jsonb_build_object(
      'title', v_existing.title,
      'status', v_existing.status,
      'author_role', v_existing.author_role
    )
  );

  RETURN jsonb_build_object('deleted_id', p_announcement_id);
END;
$$;

REVOKE ALL ON FUNCTION public.delete_announcement_record(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_announcement_record(uuid) TO authenticated;
