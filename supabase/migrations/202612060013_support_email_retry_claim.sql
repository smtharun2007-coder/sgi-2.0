-- ============================================================================
-- SGI 2.0 — 0013: Atomic Server-Side In-Flight Claim for Support Email Retry
-- Depends on 202612060001–202612060012 (does NOT modify migrations 0001–0012).
--
-- Fixes concurrent RETRY_DELIVERY race condition:
--   1. Adds internal retry lock/cooldown coordination columns on
--      `public.support_requests` (not exposed in 0012 authenticated column
--      UPDATE grants; mutated exclusively via service_role RPCs).
--   2. Adds concurrency-safe `claim_support_email_retry(...)` RPC (`service_role`
--      only) using an atomic row-locked conditional UPDATE + stale-lock expiry
--      + 30s cooldown enforcement across `last_retry_started_at` and
--      `email_delivery_logs`.
--   3. Adds claim-token-fenced `release_support_email_retry_claim(...)` RPC
--      (`service_role` only) so completed or failed attempts release cleanly
--      without overriding a newer claim's lock.
-- ============================================================================

ALTER TABLE public.support_requests
  ADD COLUMN IF NOT EXISTS retry_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS retry_claim_token uuid,
  ADD COLUMN IF NOT EXISTS last_retry_started_at timestamptz;

CREATE OR REPLACE FUNCTION public.claim_support_email_retry(
  p_request_id uuid,
  p_cooldown_seconds integer DEFAULT 30,
  p_stale_lock_seconds integer DEFAULT 90
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_cooldown_secs integer := LEAST(GREATEST(COALESCE(p_cooldown_seconds, 30), 1), 3600);
  v_stale_secs integer := LEAST(GREATEST(COALESCE(p_stale_lock_seconds, 90), 10), 3600);
  v_now timestamptz := NOW();
  v_claim_token uuid := gen_random_uuid();
  v_claimed public.support_requests%ROWTYPE;
  v_existing record;
BEGIN
  -- Verify caller via verified PostgREST JWT claims, or direct DB owner session when empty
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
      v_effective_jwt_role := COALESCE(v_claims_json_role, v_claim_role);
    END IF;

    IF v_claims_raw IS NOT NULL AND COALESCE(v_effective_jwt_role, '') <> 'service_role' THEN
      RAISE EXCEPTION 'Forbidden: service_role privileges required for support retry claim.'
        USING ERRCODE = '42501';
    END IF;
    IF v_claims_raw IS NULL AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
      RAISE EXCEPTION 'Forbidden: service_role privileges required for support retry claim.'
        USING ERRCODE = '42501';
    END IF;
  END;

  IF p_request_id IS NULL THEN
    RETURN jsonb_build_object('claimed', FALSE, 'reason', 'NOT_FOUND');
  END IF;

  -- Atomic single-statement UPDATE acquires PostgreSQL row lock so concurrent
  -- RETRY_DELIVERY calls across multiple Edge instances serialize on this row.
  UPDATE public.support_requests sr
     SET retry_claimed_at = v_now,
         retry_claim_token = v_claim_token,
         last_retry_started_at = v_now,
         updated_at = v_now
   WHERE sr.id = p_request_id
     AND (
       sr.retry_claimed_at IS NULL
       OR sr.retry_claimed_at <= v_now - make_interval(secs => v_stale_secs)
     )
     AND (
       sr.last_retry_started_at IS NULL
       OR sr.last_retry_started_at <= v_now - make_interval(secs => v_cooldown_secs)
     )
     AND NOT EXISTS (
       SELECT 1
         FROM public.email_delivery_logs edl
        WHERE edl.support_request_id = p_request_id
          AND edl.created_at > v_now - make_interval(secs => v_cooldown_secs)
     )
  RETURNING sr.* INTO v_claimed;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'claimed', TRUE,
      'claim_token', v_claim_token,
      'request', to_jsonb(v_claimed)
    );
  END IF;

  SELECT sr.id, sr.retry_claimed_at, sr.last_retry_started_at
    INTO v_existing
    FROM public.support_requests sr
   WHERE sr.id = p_request_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('claimed', FALSE, 'reason', 'NOT_FOUND');
  END IF;

  IF v_existing.retry_claimed_at IS NOT NULL
     AND v_existing.retry_claimed_at > v_now - make_interval(secs => v_stale_secs) THEN
    RETURN jsonb_build_object('claimed', FALSE, 'reason', 'IN_FLIGHT');
  END IF;

  RETURN jsonb_build_object('claimed', FALSE, 'reason', 'COOLDOWN_ACTIVE');
END;
$$;

CREATE OR REPLACE FUNCTION public.release_support_email_retry_claim(
  p_request_id uuid,
  p_claim_token uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_released integer := 0;
BEGIN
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
      v_effective_jwt_role := COALESCE(v_claims_json_role, v_claim_role);
    END IF;

    IF v_claims_raw IS NOT NULL AND COALESCE(v_effective_jwt_role, '') <> 'service_role' THEN
      RAISE EXCEPTION 'Forbidden: service_role privileges required to release support retry claim.'
        USING ERRCODE = '42501';
    END IF;
    IF v_claims_raw IS NULL AND current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
      RAISE EXCEPTION 'Forbidden: service_role privileges required to release support retry claim.'
        USING ERRCODE = '42501';
    END IF;
  END;

  IF p_request_id IS NULL OR p_claim_token IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.support_requests
     SET retry_claimed_at = NULL,
         retry_claim_token = NULL
   WHERE id = p_request_id
     AND retry_claim_token = p_claim_token;

  GET DIAGNOSTICS v_released = ROW_COUNT;
  RETURN v_released > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_support_email_retry(uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_support_email_retry(uuid, integer, integer)
  TO service_role;

REVOKE ALL ON FUNCTION public.release_support_email_retry_claim(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_support_email_retry_claim(uuid, uuid)
  TO service_role;
