-- ============================================================================
-- SGI 2.0 — 0011: Stage 3 Web Push Outbox Worker RPCs
-- Depends on 202612060001–202612060010 (does NOT modify any previous migration).
--
-- Implements concurrency-safe outbox claiming (`FOR UPDATE SKIP LOCKED`),
-- stale processing lock recovery, lock-fenced delivery outcome finalization,
-- 404/410 expired subscription deactivation, and max-attempt termination.
-- ============================================================================

-- 1. Atomically claim due Web Push deliveries (service_role only)
CREATE OR REPLACE FUNCTION public.claim_due_push_deliveries(
  p_batch_limit integer DEFAULT 50,
  p_stale_lock_minutes integer DEFAULT 10,
  p_max_attempts integer DEFAULT 5
)
RETURNS TABLE (
  delivery_id uuid,
  notification_id uuid,
  subscription_id uuid,
  attempt_count integer,
  locked_at timestamptz,
  sub_user_id uuid,
  endpoint text,
  p256dh text,
  auth text,
  sub_is_active boolean,
  sub_expires_at timestamptz,
  recipient_id uuid,
  recipient_role text,
  title text,
  message_plain text,
  category text,
  notification_type text,
  target_path text,
  related_record_id text,
  notification_created_at timestamptz,
  push_enabled boolean,
  push_categories jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_limit, 50), 1), 200);
  v_stale_mins integer := LEAST(GREATEST(COALESCE(p_stale_lock_minutes, 10), 2), 1440);
  v_max_attempts integer := LEAST(GREATEST(COALESCE(p_max_attempts, 5), 1), 20);
  v_now timestamptz := NOW();
BEGIN
  -- SECURITY DEFINER executes as the function owner (postgres), so current_user
  -- is always the owner and cannot authenticate the caller. Verify the caller
  -- using verified PostgREST JWT role claims, or allow direct DB maintenance
  -- sessions (pg_cron / postgres / supabase_admin) only when no JWT claims exist.
  DECLARE
    v_claims_raw text := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
    v_claim_role text := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.role', true), '')), '');
    v_claims_json_role text := NULL;
    v_effective_jwt_role text := NULL;
  BEGIN
    IF v_claims_raw IS NOT NULL THEN
      BEGIN
        v_claims_json_role := NULLIF(btrim(COALESCE((v_claims_raw::jsonb) ->> 'role', '')), '');
      EXCEPTION WHEN OTHERS THEN
        v_claims_json_role := '__invalid_claims__';
      END;
    END IF;

    IF v_claim_role IS NOT NULL AND v_claims_json_role IS NOT NULL AND v_claim_role <> v_claims_json_role THEN
      v_effective_jwt_role := '__role_mismatch__';
    ELSE
      v_effective_jwt_role := COALESCE(v_claim_role, v_claims_json_role);
    END IF;

    IF NOT (
      v_effective_jwt_role = 'service_role'
      OR (
        v_effective_jwt_role IS NULL
        AND v_claims_raw IS NULL
        AND session_user IN ('postgres', 'supabase_admin')
      )
    ) THEN
      RAISE EXCEPTION 'Forbidden: claim_due_push_deliveries requires verified service_role context.';
    END IF;
  END;

  -- Close any abandoned PROCESSING locks that already exhausted retry budget
  UPDATE public.notification_push_deliveries d
     SET status = 'FAILED',
         locked_at = NULL,
         next_attempt_at = 'infinity'::timestamptz,
         last_error = COALESCE(NULLIF(TRIM(d.last_error), ''), 'Aborted after exceeding maximum stale lock recoveries.'),
         updated_at = v_now
   WHERE d.status = 'PROCESSING'
     AND COALESCE(d.locked_at, d.updated_at) <= v_now - make_interval(mins => v_stale_mins)
     AND d.attempt_count >= v_max_attempts;

  RETURN QUERY
  WITH candidate_rows AS (
    SELECT d.id
      FROM public.notification_push_deliveries d
     WHERE d.attempt_count < v_max_attempts
       AND (
         (
           d.status IN ('PENDING', 'FAILED')
           AND d.next_attempt_at <= v_now
         )
         OR (
           d.status = 'PROCESSING'
           AND COALESCE(d.locked_at, d.updated_at) <= v_now - make_interval(mins => v_stale_mins)
         )
       )
     ORDER BY d.next_attempt_at ASC, d.created_at ASC, d.id ASC
     LIMIT v_limit
     FOR UPDATE OF d SKIP LOCKED
  ),
  claimed AS (
    UPDATE public.notification_push_deliveries d
       SET status = 'PROCESSING',
           locked_at = v_now,
           -- Burn 1 attempt if recovering an abandoned PROCESSING lock so crash loops terminate cleanly
           attempt_count = CASE
                             WHEN d.status = 'PROCESSING' THEN d.attempt_count + 1
                             ELSE d.attempt_count
                           END,
           updated_at = v_now
      FROM candidate_rows cr
     WHERE d.id = cr.id
    RETURNING d.id, d.notification_id, d.subscription_id, d.attempt_count, d.locked_at, d.next_attempt_at, d.created_at
  )
  SELECT
    c.id AS delivery_id,
    c.notification_id,
    c.subscription_id,
    c.attempt_count,
    c.locked_at,
    s.user_id AS sub_user_id,
    s.endpoint,
    s.p256dh,
    s.auth,
    s.is_active AS sub_is_active,
    s.expires_at AS sub_expires_at,
    n.recipient_id,
    n.recipient_role,
    n.title,
    n.message_plain,
    n.category,
    n.notification_type,
    n.target_path,
    n.related_record_id,
    n.created_at AS notification_created_at,
    COALESCE(pref.push_enabled, TRUE) AS push_enabled,
    COALESCE(pref.push_categories, '{}'::jsonb) AS push_categories
  FROM claimed c
  JOIN public.push_subscriptions s ON s.id = c.subscription_id
  JOIN public.notifications n ON n.id = c.notification_id
  LEFT JOIN public.user_notification_preferences pref ON pref.user_id = s.user_id
  ORDER BY c.next_attempt_at ASC, c.created_at ASC, c.id ASC;
END;
$$;

-- 2. Lock-fenced atomic outcome transition RPC (service_role only)
CREATE OR REPLACE FUNCTION public.finalize_push_delivery_attempt(
  p_delivery_id uuid,
  p_expected_locked_at timestamptz,
  p_outcome text,
  p_http_status integer DEFAULT NULL,
  p_error text DEFAULT NULL,
  p_next_attempt_at timestamptz DEFAULT NULL,
  p_max_attempts integer DEFAULT 5
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_outcome text := UPPER(TRIM(COALESCE(p_outcome, '')));
  v_max_attempts integer := LEAST(GREATEST(COALESCE(p_max_attempts, 5), 1), 20);
  v_err text := NULLIF(LEFT(TRIM(COALESCE(p_error, '')), 500), '');
  v_now timestamptz := NOW();
  v_delivery public.notification_push_deliveries%ROWTYPE;
  v_next_attempt integer := 0;
  v_is_terminal boolean := FALSE;
  v_expired_siblings integer := 0;
BEGIN
  -- SECURITY DEFINER executes as the function owner (postgres), so current_user
  -- is always the owner and cannot authenticate the caller. Verify the caller
  -- using verified PostgREST JWT role claims, or allow direct DB maintenance
  -- sessions (pg_cron / postgres / supabase_admin) only when no JWT claims exist.
  DECLARE
    v_claims_raw text := NULLIF(btrim(COALESCE(current_setting('request.jwt.claims', true), '')), '');
    v_claim_role text := NULLIF(btrim(COALESCE(current_setting('request.jwt.claim.role', true), '')), '');
    v_claims_json_role text := NULL;
    v_effective_jwt_role text := NULL;
  BEGIN
    IF v_claims_raw IS NOT NULL THEN
      BEGIN
        v_claims_json_role := NULLIF(btrim(COALESCE((v_claims_raw::jsonb) ->> 'role', '')), '');
      EXCEPTION WHEN OTHERS THEN
        v_claims_json_role := '__invalid_claims__';
      END;
    END IF;

    IF v_claim_role IS NOT NULL AND v_claims_json_role IS NOT NULL AND v_claim_role <> v_claims_json_role THEN
      v_effective_jwt_role := '__role_mismatch__';
    ELSE
      v_effective_jwt_role := COALESCE(v_claim_role, v_claims_json_role);
    END IF;

    IF NOT (
      v_effective_jwt_role = 'service_role'
      OR (
        v_effective_jwt_role IS NULL
        AND v_claims_raw IS NULL
        AND session_user IN ('postgres', 'supabase_admin')
      )
    ) THEN
      RAISE EXCEPTION 'Forbidden: finalize_push_delivery_attempt requires verified service_role context.';
    END IF;
  END;

  IF p_delivery_id IS NULL OR p_expected_locked_at IS NULL THEN
    RAISE EXCEPTION 'delivery_id and expected locked_at fence are required.';
  END IF;

  IF v_outcome NOT IN ('SENT', 'RETRY', 'TERMINAL_FAILED', 'EXPIRED_ENDPOINT', 'SUPPRESSED', 'DEFERRED') THEN
    RAISE EXCEPTION 'Unsupported delivery outcome: %.', v_outcome;
  END IF;

  SELECT *
    INTO v_delivery
    FROM public.notification_push_deliveries
   WHERE id = p_delivery_id
     AND status = 'PROCESSING'
     AND locked_at = p_expected_locked_at
   FOR UPDATE;

  IF v_delivery.id IS NULL THEN
    RETURN jsonb_build_object(
      'updated', false,
      'reason', 'STALE_LOCK_OR_ALREADY_FINALIZED'
    );
  END IF;

  v_next_attempt := v_delivery.attempt_count + 1;

  IF v_outcome = 'SENT' THEN
    UPDATE public.notification_push_deliveries
       SET status = 'SENT',
           attempt_count = v_next_attempt,
           sent_at = v_now,
           locked_at = NULL,
           last_http_status = p_http_status,
           last_error = NULL,
           updated_at = v_now
     WHERE id = v_delivery.id;

    UPDATE public.push_subscriptions
       SET failed_count = 0,
           last_delivered_at = v_now,
           updated_at = v_now
     WHERE id = v_delivery.subscription_id;

    RETURN jsonb_build_object(
      'updated', true,
      'status', 'SENT',
      'attempt_count', v_next_attempt
    );
  END IF;

  IF v_outcome = 'EXPIRED_ENDPOINT' THEN
    UPDATE public.notification_push_deliveries
       SET status = 'EXPIRED_ENDPOINT',
           attempt_count = v_next_attempt,
           locked_at = NULL,
           last_http_status = p_http_status,
           last_error = COALESCE(v_err, 'Push endpoint returned 404/410 Gone.'),
           updated_at = v_now
     WHERE id = v_delivery.id;

    UPDATE public.push_subscriptions
       SET is_active = FALSE,
           failed_count = failed_count + 1,
           updated_at = v_now
     WHERE id = v_delivery.subscription_id;

    -- Retire any pending/retrying outbox items targeting the deactivated subscription
    UPDATE public.notification_push_deliveries
       SET status = 'EXPIRED_ENDPOINT',
           locked_at = NULL,
           last_http_status = p_http_status,
           last_error = 'Retired after subscription endpoint expired (404/410).',
           updated_at = v_now
     WHERE subscription_id = v_delivery.subscription_id
       AND id <> v_delivery.id
       AND status IN ('PENDING', 'FAILED')
       AND next_attempt_at < 'infinity'::timestamptz;
    GET DIAGNOSTICS v_expired_siblings = ROW_COUNT;

    RETURN jsonb_build_object(
      'updated', true,
      'status', 'EXPIRED_ENDPOINT',
      'attempt_count', v_next_attempt,
      'retired_siblings', v_expired_siblings
    );
  END IF;

  IF v_outcome = 'SUPPRESSED' THEN
    UPDATE public.notification_push_deliveries
       SET status = 'FAILED',
           locked_at = NULL,
           next_attempt_at = 'infinity'::timestamptz,
           last_http_status = p_http_status,
           last_error = COALESCE(v_err, 'Suppressed by subscription state or user preference.'),
           updated_at = v_now
     WHERE id = v_delivery.id;

    RETURN jsonb_build_object(
      'updated', true,
      'status', 'SUPPRESSED',
      'attempt_count', v_delivery.attempt_count
    );
  END IF;

  IF v_outcome = 'DEFERRED' THEN
    UPDATE public.notification_push_deliveries
       SET status = 'PENDING',
           locked_at = NULL,
           next_attempt_at = GREATEST(
                               v_delivery.next_attempt_at,
                               COALESCE(p_next_attempt_at, v_now + interval '5 seconds')
                             ),
           last_error = COALESCE(v_err, v_delivery.last_error),
           updated_at = v_now
     WHERE id = v_delivery.id;

    RETURN jsonb_build_object(
      'updated', true,
      'status', 'DEFERRED',
      'attempt_count', v_delivery.attempt_count
    );
  END IF;

  -- RETRY vs TERMINAL_FAILED
  v_is_terminal := (v_outcome = 'TERMINAL_FAILED') OR (v_next_attempt >= v_max_attempts);

  UPDATE public.notification_push_deliveries
     SET status = 'FAILED',
         attempt_count = v_next_attempt,
         locked_at = NULL,
         next_attempt_at = CASE
                             WHEN v_is_terminal THEN 'infinity'::timestamptz
                             ELSE COALESCE(p_next_attempt_at, v_now + interval '1 minute')
                           END,
         last_http_status = p_http_status,
         last_error = COALESCE(v_err, 'Push delivery failed.'),
         updated_at = v_now
   WHERE id = v_delivery.id;

  UPDATE public.push_subscriptions
     SET failed_count = failed_count + 1,
         updated_at = v_now
   WHERE id = v_delivery.subscription_id;

  RETURN jsonb_build_object(
    'updated', true,
    'status', 'FAILED',
    'terminal', v_is_terminal,
    'attempt_count', v_next_attempt
  );
END;
$$;

-- 3. Explicit Function Privilege Reset & service_role-Only Grants
REVOKE ALL ON FUNCTION public.claim_due_push_deliveries(integer, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_due_push_deliveries(integer, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.finalize_push_delivery_attempt(uuid, timestamptz, text, integer, text, timestamptz, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finalize_push_delivery_attempt(uuid, timestamptz, text, integer, text, timestamptz, integer) TO service_role;
