-- ============================================================================
-- SGI 2.0 — 0006: Edge Function Runtime, Concurrency & Deduplication Fixes
-- Depends on 202612060001–202612060005 (does NOT modify applied migrations).
-- ============================================================================

-- 1. Notification Deduplication RPC targeting partial unique index uq_notifications_dedupe_recipient
-- Exact conflict target: ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
CREATE OR REPLACE FUNCTION public.insert_deduped_notifications(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inserted_count integer := 0;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RETURN 0;
  END IF;

  WITH parsed AS (
    SELECT
      x.recipient_id,
      x.recipient_role,
      COALESCE(NULLIF(trim(x.notification_type), ''), 'Announcement') AS notification_type,
      NULLIF(trim(x.related_record_id), '') AS related_record_id,
      NULLIF(trim(x.dedupe_key), '') AS dedupe_key,
      COALESCE(NULLIF(trim(x.delivery_status), ''), 'DELIVERED') AS delivery_status,
      x.title,
      x.message_plain,
      x.category,
      COALESCE(NULLIF(trim(x.target_path), ''), '/notifications') AS target_path
    FROM jsonb_to_recordset(p_rows) AS x(
      recipient_id uuid,
      recipient_role text,
      notification_type text,
      related_record_id text,
      dedupe_key text,
      delivery_status text,
      title text,
      message_plain text,
      category text,
      target_path text
    )
    WHERE x.recipient_id IS NOT NULL
      AND x.title IS NOT NULL
      AND x.message_plain IS NOT NULL
      AND x.category IS NOT NULL
  ),
  inserted AS (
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
    FROM parsed
    ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
    RETURNING 1
  )
  SELECT COUNT(*)::integer INTO v_inserted_count FROM inserted;

  RETURN v_inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.insert_deduped_notifications(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.insert_deduped_notifications(jsonb) TO service_role;

-- 2. Atomic Concurrency-Safe Claiming for Scheduled Coding-Profile Sync
-- Claims due rows with FOR UPDATE SKIP LOCKED and recovers abandoned 'Syncing' rows after stale timeout.
CREATE OR REPLACE FUNCTION public.claim_due_coding_profiles(
  p_batch_limit integer DEFAULT 20,
  p_stale_sync_minutes integer DEFAULT 15
)
RETURNS SETOF public.coding_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_limit, 20), 1), 100);
  v_stale_mins integer := LEAST(GREATEST(COALESCE(p_stale_sync_minutes, 15), 5), 1440);
BEGIN
  RETURN QUERY
  WITH candidate_rows AS (
    SELECT cp.id
      FROM public.coding_profiles cp
     WHERE (
       cp.sync_status <> 'Syncing'
       AND (cp.next_scheduled_sync_at IS NULL OR cp.next_scheduled_sync_at <= NOW())
     )
     OR (
       cp.sync_status = 'Syncing'
       AND cp.updated_at <= NOW() - make_interval(mins => v_stale_mins)
     )
     ORDER BY COALESCE(cp.next_scheduled_sync_at, 'epoch'::timestamptz) ASC, cp.id ASC
     LIMIT v_limit
     FOR UPDATE OF cp SKIP LOCKED
  )
  UPDATE public.coding_profiles cp
     SET sync_status = 'Syncing',
         last_attempted_sync_at = NOW(),
         updated_at = NOW()
    FROM candidate_rows cr
   WHERE cp.id = cr.id
  RETURNING cp.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_due_coding_profiles(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_due_coding_profiles(integer, integer) TO service_role;

-- 3. Collision-Free Support Request Code Generator (SUP-YYYY-NNNN+)
CREATE SEQUENCE IF NOT EXISTS public.support_request_code_seq
  AS bigint
  START WITH 1001
  INCREMENT BY 1
  MINVALUE 1001
  CACHE 1;

CREATE OR REPLACE FUNCTION public.next_support_request_code()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_seq bigint := nextval('public.support_request_code_seq');
  v_year integer := EXTRACT(YEAR FROM NOW() AT TIME ZONE 'Asia/Kolkata')::integer;
BEGIN
  RETURN 'SUP-' || v_year::text || '-' || LPAD(v_seq::text, 4, '0');
END;
$$;

REVOKE ALL ON FUNCTION public.next_support_request_code() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_support_request_code() TO service_role;
