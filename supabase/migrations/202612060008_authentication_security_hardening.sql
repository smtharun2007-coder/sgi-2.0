-- ============================================================================
-- SGI 2.0 — 0008: Authentication Broker, Rate Limiting, Active-Account RLS,
--                  Hardened LEAP RPCs & Search Path Consolidation
-- Depends on 202612060001–202612060007 (does NOT modify any applied migration).
--
-- Security guarantees:
--   1. Introduces server-side auth rate-limit & idempotent reservation tables
--      (`auth_rate_limits`, `auth_login_requests`, `auth_rate_limit_reservations`)
--      locked strictly to `service_role` with zero `PUBLIC`/`anon`/`authenticated`
--      table or RPC privileges.
--   2. Atomic 3-bucket reservation (`reserve_auth_login_buckets`), single-use
--      completion (`complete_auth_login_reservations`), and non-blocking cleanup
--      (`cleanup_expired_auth_rate_limits`) using canonical C-collation locking
--      and exact `window_started_at` matching so concurrent/cross-window updates
--      never collide or corrupt attempt counters.
--   3. Hardens `current_sgi_role()` to require `account_status = 'Active'`, adds
--      `current_active_sgi_role()`, and closes broad/self RLS & `storage.objects`
--      policies so Inactive/Suspended JWT holders lose access immediately.
--   4. Replaces LEAP RPCs (`submit_leap_application`, `request_leap_modification`,
--      `decide_leap_modification`, `decide_leap_enrollment`, window lifecycle)
--      with NULL-safe role/decision/batch checks, input bounds, editable-field
--      allowlist validation, and least-privilege `authenticated` grants.
--   5. Provides private unambiguous `resolve_login_profile_for_broker(text)`
--      (`service_role` only), converts `get_server_time()` to `SECURITY INVOKER`,
--      adds `check_sgi_schema_health()` (`authenticated, service_role` only),
--      hardens `resolve_login_email(text)` (retaining temporary `anon` grant
--      until Migration 0009 post-cutover cleanup), and hardens `0006` RPC search paths.
-- ============================================================================

-- 1. Active Role Helpers (V5 Hardened Search Path + Active Status Enforcement)
CREATE OR REPLACE FUNCTION public.current_sgi_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT p.role::text
  FROM public.profiles p
  WHERE p.id = auth.uid()
    AND p.account_status = 'Active';
$$;

CREATE OR REPLACE FUNCTION public.current_active_sgi_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT public.current_sgi_role();
$$;

REVOKE ALL ON FUNCTION public.current_sgi_role() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_sgi_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.current_active_sgi_role() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_active_sgi_role() TO authenticated, service_role;

-- 2. Harden Existing `0006` SECURITY DEFINER Functions (V5 Search Path)
ALTER FUNCTION public.insert_deduped_notifications(jsonb)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.claim_due_coding_profiles(integer, integer)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.next_support_request_code()
  SET search_path = pg_catalog, public, pg_temp;

-- 3. Server Time (SECURITY INVOKER) & Non-Anonymous Schema Health Check
CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT NOW();
$$;

REVOKE ALL ON FUNCTION public.get_server_time() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_server_time() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.check_sgi_schema_health()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_missing text[] := ARRAY[]::text[];
  v_required text[] := ARRAY[
    'public.profiles',
    'public.batches',
    'public.leap_registration_windows',
    'public.notifications',
    'public.auth_rate_limits'
  ];
  v_rel text;
BEGIN
  FOREACH v_rel IN ARRAY v_required LOOP
    IF to_regclass(v_rel) IS NULL THEN
      v_missing := array_append(v_missing, v_rel);
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', COALESCE(array_length(v_missing, 1), 0) = 0,
    'missing', to_jsonb(v_missing),
    'checked_at', NOW()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.check_sgi_schema_health() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_sgi_schema_health() TO authenticated, service_role;

-- 4. Authentication Identifier Resolution (Hardened Legacy + Broker-Private RPC)
-- Legacy RPC: validates printable ASCII <= 254 chars without wildcards and returns
-- NULL when ambiguous (>1 match) or missing. `anon` EXECUTE remains ONLY until
-- Migration 0009 after verified staging cutover.
CREATE OR REPLACE FUNCTION public.resolve_login_email(p_identifier text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_clean text := LOWER(TRIM(COALESCE(p_identifier, '')));
  v_email text;
  v_count integer := 0;
BEGIN
  IF v_clean = ''
     OR char_length(v_clean) > 254
     OR v_clean !~ '^[!-~]{1,254}$'
     OR position('%' IN v_clean) > 0 THEN
    RETURN NULL;
  END IF;

  WITH matches AS (
    SELECT p.email
    FROM public.profiles p
    WHERE LOWER(p.identifier) = v_clean
       OR LOWER(COALESCE(p.roll_no, '')) = v_clean
       OR LOWER(COALESCE(p.mentor_code, '')) = v_clean
       OR LOWER(p.email) = v_clean
    LIMIT 2
  )
  SELECT COUNT(*)::integer, MIN(m.email)
    INTO v_count, v_email
  FROM matches m;

  IF v_count <> 1 THEN
    RETURN NULL;
  END IF;

  RETURN v_email;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_login_email(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_login_email(text) TO anon, authenticated, service_role;

-- Broker-only unambiguous lookup returning match count + normalized profile payload.
-- Never returns profile data when 0 or >1 profiles match (`match_count` = 0 or 2).
CREATE OR REPLACE FUNCTION public.resolve_login_profile_for_broker(p_identifier text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_clean text := LOWER(TRIM(COALESCE(p_identifier, '')));
  v_count integer := 0;
  v_profile jsonb := NULL;
BEGIN
  IF v_clean = ''
     OR char_length(v_clean) > 254
     OR v_clean !~ '^[!-~]{1,254}$'
     OR position('%' IN v_clean) > 0 THEN
    RETURN jsonb_build_object('match_count', 0, 'profile', NULL);
  END IF;

  WITH matches AS (
    SELECT
      p.id,
      p.role,
      p.identifier,
      p.roll_no,
      p.reg_no,
      p.mentor_code,
      p.name,
      p.email,
      p.phone,
      p.department,
      p.year_label,
      p.section,
      p.batch_no,
      p.current_semester,
      p.assigned_mentor_id,
      p.assigned_mentor_code,
      p.account_status,
      p.avatar_url,
      p.profile_completed
    FROM public.profiles p
    WHERE LOWER(p.identifier) = v_clean
       OR LOWER(COALESCE(p.roll_no, '')) = v_clean
       OR LOWER(COALESCE(p.mentor_code, '')) = v_clean
       OR LOWER(p.email) = v_clean
    LIMIT 2
  )
  SELECT
    COUNT(*)::integer,
    CASE
      WHEN COUNT(*) = 1 THEN (
        SELECT jsonb_build_object(
          'id', m.id,
          'role', m.role,
          'identifier', m.identifier,
          'roll_no', m.roll_no,
          'reg_no', m.reg_no,
          'mentor_code', m.mentor_code,
          'name', m.name,
          'email', m.email,
          'phone', m.phone,
          'department', m.department,
          'year_label', m.year_label,
          'section', m.section,
          'batch_no', m.batch_no,
          'current_semester', m.current_semester,
          'assigned_mentor_id', m.assigned_mentor_id,
          'assigned_mentor_code', m.assigned_mentor_code,
          'account_status', m.account_status,
          'avatar_url', m.avatar_url,
          'profile_completed', m.profile_completed
        )
        FROM matches m
        LIMIT 1
      )
      ELSE NULL
    END
    INTO v_count, v_profile
  FROM matches;

  RETURN jsonb_build_object(
    'match_count', v_count,
    'profile', v_profile
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_login_profile_for_broker(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_login_profile_for_broker(text) TO service_role;

-- 5. Server-Side Rate-Limiting & Reservation Ledger Tables (service_role ONLY)
CREATE TABLE IF NOT EXISTS public.auth_rate_limits (
  bucket_key        text PRIMARY KEY,
  bucket_type       text NOT NULL CHECK (bucket_type IN ('ip', 'pair', 'id')),
  attempt_count     integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_started_at timestamptz NOT NULL DEFAULT NOW(),
  locked_until      timestamptz,
  challenge_until   timestamptz,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT NOW(),
  updated_at        timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_expires_at
  ON public.auth_rate_limits (expires_at);

CREATE TABLE IF NOT EXISTS public.auth_login_requests (
  request_id   uuid PRIMARY KEY,
  ip_key       text NOT NULL,
  pair_key     text NOT NULL,
  id_key       text NOT NULL,
  status       text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  created_at   timestamptz NOT NULL DEFAULT NOW(),
  expires_at   timestamptz NOT NULL,
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_auth_login_requests_status_expires
  ON public.auth_login_requests (status, expires_at);

CREATE TABLE IF NOT EXISTS public.auth_rate_limit_reservations (
  request_id        uuid NOT NULL REFERENCES public.auth_login_requests(request_id) ON DELETE CASCADE,
  bucket_key        text NOT NULL REFERENCES public.auth_rate_limits(bucket_key) ON DELETE CASCADE,
  bucket_type       text NOT NULL CHECK (bucket_type IN ('ip', 'pair', 'id')),
  window_started_at timestamptz NOT NULL,
  counted           boolean NOT NULL DEFAULT TRUE,
  state             text NOT NULL DEFAULT 'RESERVED'
    CHECK (state IN ('RESERVED', 'COMMITTED', 'RELEASED', 'CANCELLED')),
  created_at        timestamptz NOT NULL DEFAULT NOW(),
  resolved_at       timestamptz,
  PRIMARY KEY (request_id, bucket_key)
);

CREATE INDEX IF NOT EXISTS idx_auth_rate_limit_res_bucket_state
  ON public.auth_rate_limit_reservations (bucket_key, state);

ALTER TABLE public.auth_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_login_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.auth_rate_limit_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.auth_rate_limits,
  public.auth_login_requests,
  public.auth_rate_limit_reservations
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.auth_rate_limits,
  public.auth_login_requests,
  public.auth_rate_limit_reservations
TO service_role;

-- Atomic 3-bucket reservation with C-collation sorted row locks + exact request_id idempotency.
CREATE OR REPLACE FUNCTION public.reserve_auth_login_buckets(
  p_request_id uuid,
  p_ip_key text,
  p_pair_key text,
  p_id_key text,
  p_ip_window_seconds integer DEFAULT 900,
  p_ip_max_attempts integer DEFAULT 40,
  p_pair_window_seconds integer DEFAULT 900,
  p_pair_max_attempts integer DEFAULT 10,
  p_id_window_seconds integer DEFAULT 900,
  p_id_challenge_threshold integer DEFAULT 5,
  p_ttl_seconds integer DEFAULT 1800
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := NOW();
  v_ip_win integer := LEAST(GREATEST(COALESCE(p_ip_window_seconds, 900), 30), 86400);
  v_ip_max integer := LEAST(GREATEST(COALESCE(p_ip_max_attempts, 40), 1), 10000);
  v_pair_win integer := LEAST(GREATEST(COALESCE(p_pair_window_seconds, 900), 30), 86400);
  v_pair_max integer := LEAST(GREATEST(COALESCE(p_pair_max_attempts, 10), 1), 1000);
  v_id_win integer := LEAST(GREATEST(COALESCE(p_id_window_seconds, 900), 30), 86400);
  v_id_thresh integer := LEAST(GREATEST(COALESCE(p_id_challenge_threshold, 5), 1), 1000);
  v_ttl integer := LEAST(GREATEST(COALESCE(p_ttl_seconds, 1800), 60), 86400);
  v_inserted_req uuid;
  v_existing_req public.auth_login_requests;
  v_arl public.auth_rate_limits;
  v_ip_row public.auth_rate_limits;
  v_pair_row public.auth_rate_limits;
  v_id_row public.auth_rate_limits;
  v_ip_allowed boolean := TRUE;
  v_pair_allowed boolean := TRUE;
  v_id_challenge boolean := FALSE;
  v_retry_after integer := 0;
  v_lock_until timestamptz;
  v_existing_res jsonb;
  v_existing_res_count integer := 0;
BEGIN
  IF p_request_id IS NULL
     OR trim(COALESCE(p_ip_key, '')) = ''
     OR trim(COALESCE(p_pair_key, '')) = ''
     OR trim(COALESCE(p_id_key, '')) = '' THEN
    RAISE EXCEPTION 'request_id and bucket keys are required.';
  END IF;

  IF p_ip_key = p_pair_key OR p_ip_key = p_id_key OR p_pair_key = p_id_key THEN
    RAISE EXCEPTION 'Rate-limit bucket keys must be domain-separated and distinct.';
  END IF;

  INSERT INTO public.auth_login_requests (
    request_id, ip_key, pair_key, id_key, status, created_at, expires_at
  ) VALUES (
    p_request_id, p_ip_key, p_pair_key, p_id_key, 'PENDING', v_now, v_now + make_interval(secs => v_ttl)
  )
  ON CONFLICT (request_id) DO NOTHING
  RETURNING request_id INTO v_inserted_req;

  IF v_inserted_req IS NULL THEN
    SELECT * INTO v_existing_req
    FROM public.auth_login_requests req
    WHERE req.request_id = p_request_id
    FOR UPDATE;

    -- Reject reuse of the same request_id with mismatched bucket keys
    IF v_existing_req.ip_key IS DISTINCT FROM p_ip_key
       OR v_existing_req.pair_key IS DISTINCT FROM p_pair_key
       OR v_existing_req.id_key IS DISTINCT FROM p_id_key THEN
      RAISE EXCEPTION 'Duplicate request_id cannot be reused with different bucket keys.';
    END IF;

    -- Reject already resolved or expired duplicate requests without mutating buckets
    IF v_existing_req.status IS DISTINCT FROM 'PENDING'
       OR v_existing_req.expires_at <= v_now THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'idempotent_replay', TRUE,
        'status', v_existing_req.status,
        'expired', (v_existing_req.expires_at <= v_now),
        'ip_allowed', FALSE,
        'pair_allowed', FALSE,
        'id_challenge_required', FALSE,
        'retry_after_seconds', 1,
        'request_id', p_request_id
      );
    END IF;

    -- Identical in-flight PENDING retry: return original 3 RESERVED records without double-incrementing
    SELECT
      COUNT(*)::integer,
      COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'request_id', r.request_id,
            'bucket_key', r.bucket_key,
            'bucket_type', r.bucket_type,
            'window_started_at', r.window_started_at,
            'state', r.state
          )
          ORDER BY r.bucket_key COLLATE "C" ASC
        ),
        '[]'::jsonb
      )
      INTO v_existing_res_count, v_existing_res
    FROM public.auth_rate_limit_reservations r
    WHERE r.request_id = p_request_id
      AND r.state = 'RESERVED';

    IF v_existing_res_count <> 3 THEN
      RETURN jsonb_build_object(
        'allowed', FALSE,
        'idempotent_replay', TRUE,
        'status', 'INCONSISTENT',
        'ip_allowed', FALSE,
        'pair_allowed', FALSE,
        'id_challenge_required', FALSE,
        'retry_after_seconds', 1,
        'request_id', p_request_id
      );
    END IF;

    SELECT * INTO v_id_row
    FROM public.auth_rate_limits arl
    WHERE arl.bucket_key = p_id_key;

    v_id_challenge := COALESCE(
      (v_id_row.challenge_until IS NOT NULL AND v_now < v_id_row.challenge_until)
      OR v_id_row.attempt_count > v_id_thresh,
      FALSE
    );

    RETURN jsonb_build_object(
      'allowed', TRUE,
      'idempotent_replay', TRUE,
      'status', v_existing_req.status,
      'ip_allowed', TRUE,
      'pair_allowed', TRUE,
      'id_challenge_required', v_id_challenge,
      'retry_after_seconds', 0,
      'request_id', p_request_id,
      'reservations', v_existing_res
    );
  END IF;

  -- Upsert buckets in canonical C-collation order to prevent FK/upsert deadlocks.
  INSERT INTO public.auth_rate_limits (
    bucket_key, bucket_type, attempt_count, window_started_at, expires_at, created_at, updated_at
  )
  SELECT
    b.bucket_key,
    b.bucket_type,
    0,
    v_now,
    v_now + make_interval(secs => GREATEST(b.win_sec, v_ttl)),
    v_now,
    v_now
  FROM (
    VALUES
      (p_ip_key, 'ip'::text, v_ip_win),
      (p_pair_key, 'pair'::text, v_pair_win),
      (p_id_key, 'id'::text, v_id_win)
  ) AS b(bucket_key, bucket_type, win_sec)
  ORDER BY b.bucket_key COLLATE "C" ASC
  ON CONFLICT (bucket_key) DO NOTHING;

  -- Lock all 3 bucket rows in canonical C-collation order in one query.
  FOR v_arl IN
    SELECT *
    FROM public.auth_rate_limits arl
    WHERE arl.bucket_key IN (p_ip_key, p_pair_key, p_id_key)
    ORDER BY arl.bucket_key COLLATE "C" ASC
    FOR UPDATE
  LOOP
    IF v_arl.bucket_key = p_ip_key THEN
      v_ip_row := v_arl;
    ELSIF v_arl.bucket_key = p_pair_key THEN
      v_pair_row := v_arl;
    ELSIF v_arl.bucket_key = p_id_key THEN
      v_id_row := v_arl;
    END IF;
  END LOOP;

  -- Roll expired windows cleanly when not actively locked.
  IF v_now >= v_ip_row.window_started_at + make_interval(secs => v_ip_win)
     AND (v_ip_row.locked_until IS NULL OR v_now >= v_ip_row.locked_until) THEN
    v_ip_row.attempt_count := 0;
    v_ip_row.window_started_at := v_now;
    v_ip_row.locked_until := NULL;
  END IF;

  IF v_now >= v_pair_row.window_started_at + make_interval(secs => v_pair_win)
     AND (v_pair_row.locked_until IS NULL OR v_now >= v_pair_row.locked_until) THEN
    v_pair_row.attempt_count := 0;
    v_pair_row.window_started_at := v_now;
    v_pair_row.locked_until := NULL;
  END IF;

  IF v_now >= v_id_row.window_started_at + make_interval(secs => v_id_win) THEN
    v_id_row.attempt_count := 0;
    v_id_row.window_started_at := v_now;
    v_id_row.challenge_until := NULL;
  END IF;

  IF (v_ip_row.locked_until IS NOT NULL AND v_now < v_ip_row.locked_until)
     OR v_ip_row.attempt_count >= v_ip_max THEN
    v_ip_allowed := FALSE;
    v_lock_until := GREATEST(
      COALESCE(v_ip_row.locked_until, v_now),
      v_ip_row.window_started_at + make_interval(secs => v_ip_win)
    );
    v_ip_row.locked_until := v_lock_until;
    v_retry_after := GREATEST(v_retry_after, CEIL(EXTRACT(EPOCH FROM (v_lock_until - v_now)))::integer);
  END IF;

  IF (v_pair_row.locked_until IS NOT NULL AND v_now < v_pair_row.locked_until)
     OR v_pair_row.attempt_count >= v_pair_max THEN
    v_pair_allowed := FALSE;
    v_lock_until := GREATEST(
      COALESCE(v_pair_row.locked_until, v_now),
      v_pair_row.window_started_at + make_interval(secs => v_pair_win)
    );
    v_pair_row.locked_until := v_lock_until;
    v_retry_after := GREATEST(v_retry_after, CEIL(EXTRACT(EPOCH FROM (v_lock_until - v_now)))::integer);
  END IF;

  IF (v_id_row.challenge_until IS NOT NULL AND v_now < v_id_row.challenge_until)
     OR v_id_row.attempt_count >= v_id_thresh THEN
    v_id_challenge := TRUE;
  END IF;

  IF NOT (v_ip_allowed AND v_pair_allowed) THEN
    UPDATE public.auth_rate_limits arl
       SET attempt_count = CASE
             WHEN arl.bucket_key = p_ip_key THEN v_ip_row.attempt_count
             WHEN arl.bucket_key = p_pair_key THEN v_pair_row.attempt_count
             ELSE v_id_row.attempt_count
           END,
           window_started_at = CASE
             WHEN arl.bucket_key = p_ip_key THEN v_ip_row.window_started_at
             WHEN arl.bucket_key = p_pair_key THEN v_pair_row.window_started_at
             ELSE v_id_row.window_started_at
           END,
           locked_until = CASE
             WHEN arl.bucket_key = p_ip_key THEN v_ip_row.locked_until
             WHEN arl.bucket_key = p_pair_key THEN v_pair_row.locked_until
             ELSE v_id_row.locked_until
           END,
           challenge_until = CASE
             WHEN arl.bucket_key = p_id_key THEN v_id_row.challenge_until
             ELSE arl.challenge_until
           END,
           expires_at = GREATEST(arl.expires_at, v_now + make_interval(secs => v_ttl)),
           updated_at = v_now
     WHERE arl.bucket_key IN (p_ip_key, p_pair_key, p_id_key);

    UPDATE public.auth_login_requests req
       SET status = 'CANCELLED',
           completed_at = v_now
     WHERE req.request_id = p_request_id;

    RETURN jsonb_build_object(
      'allowed', FALSE,
      'idempotent_replay', FALSE,
      'ip_allowed', v_ip_allowed,
      'pair_allowed', v_pair_allowed,
      'id_challenge_required', v_id_challenge,
      'retry_after_seconds', GREATEST(v_retry_after, 1),
      'request_id', p_request_id
    );
  END IF;

  v_ip_row.attempt_count := v_ip_row.attempt_count + 1;
  v_pair_row.attempt_count := v_pair_row.attempt_count + 1;
  v_id_row.attempt_count := v_id_row.attempt_count + 1;

  IF v_id_row.attempt_count > v_id_thresh THEN
    v_id_challenge := TRUE;
  END IF;
  IF v_id_challenge THEN
    v_id_row.challenge_until := GREATEST(
      COALESCE(v_id_row.challenge_until, v_now),
      v_id_row.window_started_at + make_interval(secs => v_id_win)
    );
  END IF;

  UPDATE public.auth_rate_limits arl
     SET attempt_count = CASE
           WHEN arl.bucket_key = p_ip_key THEN v_ip_row.attempt_count
           WHEN arl.bucket_key = p_pair_key THEN v_pair_row.attempt_count
           ELSE v_id_row.attempt_count
         END,
         window_started_at = CASE
           WHEN arl.bucket_key = p_ip_key THEN v_ip_row.window_started_at
           WHEN arl.bucket_key = p_pair_key THEN v_pair_row.window_started_at
           ELSE v_id_row.window_started_at
         END,
         locked_until = CASE
           WHEN arl.bucket_key = p_ip_key THEN v_ip_row.locked_until
           WHEN arl.bucket_key = p_pair_key THEN v_pair_row.locked_until
           ELSE v_id_row.locked_until
         END,
         challenge_until = CASE
           WHEN arl.bucket_key = p_id_key THEN v_id_row.challenge_until
           ELSE arl.challenge_until
         END,
         expires_at = GREATEST(
           arl.expires_at,
           v_now + make_interval(secs => CASE
             WHEN arl.bucket_key = p_ip_key THEN GREATEST(v_ip_win, v_ttl)
             WHEN arl.bucket_key = p_pair_key THEN GREATEST(v_pair_win, v_ttl)
             ELSE GREATEST(v_id_win, v_ttl)
           END)
         ),
         updated_at = v_now
   WHERE arl.bucket_key IN (p_ip_key, p_pair_key, p_id_key);

  INSERT INTO public.auth_rate_limit_reservations (
    request_id, bucket_key, bucket_type, window_started_at, counted, state, created_at
  ) VALUES
    (p_request_id, p_ip_key, 'ip', v_ip_row.window_started_at, TRUE, 'RESERVED', v_now),
    (p_request_id, p_pair_key, 'pair', v_pair_row.window_started_at, TRUE, 'RESERVED', v_now),
    (p_request_id, p_id_key, 'id', v_id_row.window_started_at, TRUE, 'RESERVED', v_now);

  RETURN jsonb_build_object(
    'allowed', TRUE,
    'idempotent_replay', FALSE,
    'ip_allowed', TRUE,
    'pair_allowed', TRUE,
    'id_challenge_required', v_id_challenge,
    'retry_after_seconds', 0,
    'request_id', p_request_id,
    'reservations', (
      SELECT jsonb_agg(
        jsonb_build_object(
          'request_id', x.request_id,
          'bucket_key', x.bucket_key,
          'bucket_type', x.bucket_type,
          'window_started_at', x.window_started_at,
          'state', 'RESERVED'
        )
        ORDER BY x.bucket_key COLLATE "C" ASC
      )
      FROM (
        VALUES
          (p_request_id, p_ip_key, 'ip'::text, v_ip_row.window_started_at),
          (p_request_id, p_pair_key, 'pair'::text, v_pair_row.window_started_at),
          (p_request_id, p_id_key, 'id'::text, v_id_row.window_started_at)
      ) AS x(request_id, bucket_key, bucket_type, window_started_at)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_auth_login_buckets(uuid, text, text, text, integer, integer, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_auth_login_buckets(uuid, text, text, text, integer, integer, integer, integer, integer, integer, integer) TO service_role;

-- Idempotent completion of reserved rate-limit buckets.
-- SUCCEEDED / CANCELLED decrements ONLY this request's own increment AND ONLY
-- if the bucket is still in the exact `window_started_at` from reservation time.
-- Concurrent failed attempts from other requests and newer windows remain intact.
CREATE OR REPLACE FUNCTION public.complete_auth_login_reservations(
  p_request_id uuid,
  p_outcome text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := NOW();
  v_outcome text := UPPER(TRIM(COALESCE(p_outcome, '')));
  v_req public.auth_login_requests;
  v_res public.auth_rate_limit_reservations;
  v_target_state text;
  v_released_count integer := 0;
  v_total_res integer := 0;
  v_reserved_res integer := 0;
  v_ip_matches integer := 0;
  v_pair_matches integer := 0;
  v_id_matches integer := 0;
  v_invalid_matches integer := 0;
  v_decrement_queue public.auth_rate_limit_reservations[];
BEGIN
  IF p_request_id IS NULL THEN
    RAISE EXCEPTION 'request_id is required.';
  END IF;

  IF v_outcome NOT IN ('SUCCEEDED', 'FAILED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Outcome must be SUCCEEDED, FAILED, or CANCELLED.';
  END IF;

  SELECT * INTO v_req
  FROM public.auth_login_requests req
  WHERE req.request_id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('found', FALSE, 'applied', FALSE);
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RETURN jsonb_build_object('found', TRUE, 'applied', FALSE, 'status', v_req.status);
  END IF;

  v_target_state := CASE
    WHEN v_outcome = 'SUCCEEDED' THEN 'RELEASED'
    WHEN v_outcome = 'CANCELLED' THEN 'CANCELLED'
    ELSE 'COMMITTED'
  END;

  -- Lock bucket rows in canonical C-collation order before validating or modifying them.
  PERFORM 1
  FROM public.auth_rate_limits arl
  WHERE arl.bucket_key IN (v_req.ip_key, v_req.pair_key, v_req.id_key)
  ORDER BY arl.bucket_key COLLATE "C" ASC
  FOR UPDATE;

  -- Lock ALL reservation rows for this request in C-collation order and verify exact 3-bucket completeness.
  v_decrement_queue := ARRAY[]::public.auth_rate_limit_reservations[];
  FOR v_res IN
    SELECT *
    FROM public.auth_rate_limit_reservations r
    WHERE r.request_id = p_request_id
    ORDER BY r.bucket_key COLLATE "C" ASC
    FOR UPDATE
  LOOP
    v_total_res := v_total_res + 1;
    IF v_res.state = 'RESERVED' THEN
      v_reserved_res := v_reserved_res + 1;
    END IF;

    IF v_res.bucket_key = v_req.ip_key AND v_res.bucket_type = 'ip' THEN
      v_ip_matches := v_ip_matches + 1;
    ELSIF v_res.bucket_key = v_req.pair_key AND v_res.bucket_type = 'pair' THEN
      v_pair_matches := v_pair_matches + 1;
    ELSIF v_res.bucket_key = v_req.id_key AND v_res.bucket_type = 'id' THEN
      v_id_matches := v_id_matches + 1;
    ELSE
      v_invalid_matches := v_invalid_matches + 1;
    END IF;

    v_decrement_queue := array_append(v_decrement_queue, v_res);
  END LOOP;

  IF v_total_res <> 3
     OR v_reserved_res <> 3
     OR v_ip_matches <> 1
     OR v_pair_matches <> 1
     OR v_id_matches <> 1
     OR v_invalid_matches <> 0 THEN
    RAISE EXCEPTION 'Incomplete or inconsistent reservation set for request %.', p_request_id;
  END IF;

  IF v_outcome IN ('SUCCEEDED', 'CANCELLED') THEN
    FOREACH v_res IN ARRAY v_decrement_queue LOOP
      IF v_res.counted THEN
        UPDATE public.auth_rate_limits arl
           SET attempt_count = GREATEST(arl.attempt_count - 1, 0),
               updated_at = v_now
         WHERE arl.bucket_key = v_res.bucket_key
           AND arl.window_started_at = v_res.window_started_at;
        v_released_count := v_released_count + 1;
      END IF;
    END LOOP;
  END IF;

  UPDATE public.auth_rate_limit_reservations r
     SET state = v_target_state,
         resolved_at = v_now
   WHERE r.request_id = p_request_id
     AND r.state = 'RESERVED';

  UPDATE public.auth_login_requests req
     SET status = v_outcome,
         completed_at = v_now
   WHERE req.request_id = p_request_id;

  RETURN jsonb_build_object(
    'found', TRUE,
    'applied', TRUE,
    'status', v_outcome,
    'released_count', v_released_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.complete_auth_login_reservations(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_auth_login_reservations(uuid, text) TO service_role;

-- Non-blocking batched cleanup using SKIP LOCKED so concurrent logins never stall.
CREATE OR REPLACE FUNCTION public.cleanup_expired_auth_rate_limits(
  p_batch_limit integer DEFAULT 500,
  p_stale_pending_seconds integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_now timestamptz := NOW();
  v_limit integer := LEAST(GREATEST(COALESCE(p_batch_limit, 500), 10), 5000);
  v_stale_secs integer := LEAST(GREATEST(COALESCE(p_stale_pending_seconds, 300), 30), 86400);
  v_stale_id uuid;
  v_stale_cancelled integer := 0;
  v_requests_deleted integer := 0;
  v_buckets_deleted integer := 0;
BEGIN
  FOR v_stale_id IN
    SELECT req.request_id
    FROM public.auth_login_requests req
    WHERE req.status = 'PENDING'
      AND req.created_at < v_now - make_interval(secs => v_stale_secs)
    ORDER BY req.created_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.complete_auth_login_reservations(v_stale_id, 'CANCELLED');
    v_stale_cancelled := v_stale_cancelled + 1;
  END LOOP;

  WITH doomed_reqs AS (
    SELECT req.request_id
    FROM public.auth_login_requests req
    WHERE req.status <> 'PENDING'
      AND req.expires_at < v_now - interval '5 minutes'
    ORDER BY req.expires_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  deleted_reqs AS (
    DELETE FROM public.auth_login_requests req
    USING doomed_reqs d
    WHERE req.request_id = d.request_id
    RETURNING 1
  )
  SELECT COUNT(*)::integer INTO v_requests_deleted FROM deleted_reqs;

  WITH doomed_buckets AS (
    SELECT arl.bucket_key
    FROM public.auth_rate_limits arl
    WHERE arl.expires_at < v_now
      AND NOT EXISTS (
        SELECT 1
        FROM public.auth_rate_limit_reservations r
        WHERE r.bucket_key = arl.bucket_key
          AND r.state = 'RESERVED'
      )
    ORDER BY arl.expires_at ASC
    LIMIT v_limit
    FOR UPDATE SKIP LOCKED
  ),
  deleted_buckets AS (
    DELETE FROM public.auth_rate_limits arl
    USING doomed_buckets d
    WHERE arl.bucket_key = d.bucket_key
    RETURNING 1
  )
  SELECT COUNT(*)::integer INTO v_buckets_deleted FROM deleted_buckets;

  RETURN jsonb_build_object(
    'stale_cancelled', v_stale_cancelled,
    'requests_deleted', v_requests_deleted,
    'buckets_deleted', v_buckets_deleted,
    'cleaned_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_expired_auth_rate_limits(integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_auth_rate_limits(integer, integer) TO service_role;

-- 6. Hardened RLS Policies Across Modules & Storage (Block Inactive/Suspended JWTs)
DROP POLICY IF EXISTS profiles_self_update_policy ON public.profiles;
CREATE POLICY profiles_self_update_policy ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
  WITH CHECK (id = auth.uid() AND public.current_sgi_role() IS NOT NULL);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['academic_years', 'batches', 'semesters', 'subjects', 'sgi_rule_versions', 'system_settings']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_read ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_read ON public.%I FOR SELECT TO authenticated USING (public.current_sgi_role() IS NOT NULL);', tbl, tbl);
  END LOOP;
END $$;

DROP POLICY IF EXISTS student_academics_access ON public.student_academics;
CREATE POLICY student_academics_access ON public.student_academics
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = student_academics.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS sap_submissions_select ON public.sap_submissions;
CREATE POLICY sap_submissions_select ON public.sap_submissions
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = sap_submissions.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS sap_submissions_mentor_admin_update ON public.sap_submissions;
CREATE POLICY sap_submissions_mentor_admin_update ON public.sap_submissions
  FOR UPDATE TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = sap_submissions.student_id AND p.assigned_mentor_id = auth.uid())
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = sap_submissions.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS att_sessions_select ON public.attendance_sessions;
CREATE POLICY att_sessions_select ON public.attendance_sessions
  FOR SELECT TO authenticated
  USING (public.current_sgi_role() IS NOT NULL);

DROP POLICY IF EXISTS att_records_select ON public.attendance_records;
CREATE POLICY att_records_select ON public.attendance_records
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = attendance_records.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS od_requests_select ON public.od_requests;
CREATE POLICY od_requests_select ON public.od_requests
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = od_requests.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS od_requests_mentor_admin_update ON public.od_requests;
CREATE POLICY od_requests_mentor_admin_update ON public.od_requests
  FOR UPDATE TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = od_requests.student_id AND p.assigned_mentor_id = auth.uid())
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = od_requests.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS coding_profiles_select ON public.coding_profiles;
CREATE POLICY coding_profiles_select ON public.coding_profiles
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_profiles.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS coding_profiles_student_write ON public.coding_profiles;
CREATE POLICY coding_profiles_student_write ON public.coding_profiles
  FOR ALL TO authenticated
  USING (student_id = auth.uid() AND public.current_sgi_role() = 'student')
  WITH CHECK (student_id = auth.uid() AND public.current_sgi_role() = 'student');

DROP POLICY IF EXISTS coding_claims_select ON public.coding_manual_claims;
CREATE POLICY coding_claims_select ON public.coding_manual_claims
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_manual_claims.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS coding_claims_mentor_update ON public.coding_manual_claims;
CREATE POLICY coding_claims_mentor_update ON public.coding_manual_claims
  FOR UPDATE TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_manual_claims.student_id AND p.assigned_mentor_id = auth.uid())
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_manual_claims.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS announcements_select ON public.announcements;
CREATE POLICY announcements_select ON public.announcements
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (author_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR (
      public.current_sgi_role() IS NOT NULL
      AND status = 'PUBLISHED'
      AND (publish_at IS NULL OR publish_at <= NOW())
      AND (expires_at IS NULL OR expires_at >= NOW())
    )
  );

DROP POLICY IF EXISTS announcements_author_write ON public.announcements;
CREATE POLICY announcements_author_write ON public.announcements
  FOR ALL TO authenticated
  USING (public.current_sgi_role() = 'admin' OR (public.current_sgi_role() = 'mentor' AND author_id = auth.uid()))
  WITH CHECK (public.current_sgi_role() = 'admin' OR (public.current_sgi_role() = 'mentor' AND author_id = auth.uid()));

DROP POLICY IF EXISTS notifications_select_update ON public.notifications;
CREATE POLICY notifications_select_update ON public.notifications
  FOR ALL TO authenticated
  USING ((recipient_id = auth.uid() AND public.current_sgi_role() IS NOT NULL) OR public.current_sgi_role() = 'admin')
  WITH CHECK ((recipient_id = auth.uid() AND public.current_sgi_role() IS NOT NULL) OR public.current_sgi_role() = 'admin');

DROP POLICY IF EXISTS att_threshold_alerts_select ON public.attendance_threshold_alerts;
CREATE POLICY att_threshold_alerts_select ON public.attendance_threshold_alerts
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = attendance_threshold_alerts.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS monthly_att_reports_select ON public.monthly_attendance_reports;
CREATE POLICY monthly_att_reports_select ON public.monthly_attendance_reports
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = monthly_attendance_reports.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS support_requests_select ON public.support_requests;
CREATE POLICY support_requests_select ON public.support_requests
  FOR SELECT TO authenticated
  USING (
    (user_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
  );

DROP POLICY IF EXISTS leap_windows_read_authenticated ON public.leap_registration_windows;
CREATE POLICY leap_windows_read_authenticated ON public.leap_registration_windows
  FOR SELECT TO authenticated
  USING (public.current_sgi_role() IS NOT NULL);

DROP POLICY IF EXISTS leap_apps_student_read ON public.leap_applications;
CREATE POLICY leap_apps_student_read ON public.leap_applications
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND (
        mentor_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.profiles p
          WHERE p.id = leap_applications.student_id
            AND p.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS leap_mod_reqs_read ON public.leap_application_modification_requests;
CREATE POLICY leap_mod_reqs_read ON public.leap_application_modification_requests
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND (
        mentor_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.profiles p
          WHERE p.id = leap_application_modification_requests.student_id
            AND p.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS leap_history_read ON public.leap_application_history;
CREATE POLICY leap_history_read ON public.leap_application_history
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.leap_applications a
      WHERE a.id = application_id
        AND (
          (a.student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
          OR public.current_sgi_role() = 'admin'
          OR (
            public.current_sgi_role() = 'mentor'
            AND (
              a.mentor_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.profiles p
                WHERE p.id = a.student_id
                  AND p.assigned_mentor_id = auth.uid()
              )
            )
          )
        )
    )
  );

DROP POLICY IF EXISTS leap_act_reg_student_own ON public.leap_activity_registrations;
CREATE POLICY leap_act_reg_student_own ON public.leap_activity_registrations
  FOR ALL TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() IS NOT NULL)
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = leap_activity_registrations.student_id
          AND p.assigned_mentor_id = auth.uid()
      )
    )
  )
  WITH CHECK (student_id = auth.uid() AND public.current_sgi_role() = 'student');

DROP POLICY IF EXISTS sgi_avatars_read ON storage.objects;
CREATE POLICY sgi_avatars_read ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'sgi-avatars' AND public.current_sgi_role() IS NOT NULL);

DROP POLICY IF EXISTS sgi_avatars_owner_write ON storage.objects;
CREATE POLICY sgi_avatars_owner_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-avatars'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    )
  );

DROP POLICY IF EXISTS sgi_attachments_read ON storage.objects;
CREATE POLICY sgi_attachments_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'sgi-attachments'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
      OR (
        public.current_sgi_role() = 'mentor'
        AND EXISTS (
          SELECT 1
          FROM public.profiles p
          WHERE p.id::text = (storage.foldername(name))[1]
            AND p.assigned_mentor_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS sgi_attachments_auth_write ON storage.objects;
CREATE POLICY sgi_attachments_auth_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-attachments'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    )
  );

DROP POLICY IF EXISTS support_attachments_select ON storage.objects;
CREATE POLICY support_attachments_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'sgi-support-attachments'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
      )
    )
  );

DROP POLICY IF EXISTS support_attachments_insert ON storage.objects;
CREATE POLICY support_attachments_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-support-attachments'
    AND public.current_sgi_role() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- 7. NULL-Safe, Hardened LEAP Functions + Least-Privilege Function ACLs
CREATE OR REPLACE FUNCTION public.leap_window_effective_status(w public.leap_registration_windows)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT CASE
    WHEN w IS NULL OR w.id IS NULL OR w.opening_at IS NULL OR w.closing_at IS NULL THEN 'CLOSED'
    WHEN w.manually_closed_at IS NOT NULL THEN 'CLOSED'
    WHEN NOW() < w.opening_at THEN 'UPCOMING'
    WHEN NOW() >= w.closing_at THEN 'CLOSED'
    ELSE 'OPEN'
  END;
$$;

CREATE OR REPLACE FUNCTION public.assert_leap_window_authority(p_batch_no text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_clean_batch text := trim(COALESCE(p_batch_no, ''));
BEGIN
  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an active authorized Mentor or Admin may manage LEAP registration windows.';
  END IF;

  IF v_clean_batch = '' OR char_length(v_clean_batch) > 50 THEN
    RAISE EXCEPTION 'Target batch number is required.';
  END IF;

  IF v_role = 'admin' THEN
    RETURN v_role;
  END IF;

  IF UPPER(v_clean_batch) = 'ALL' THEN
    RAISE EXCEPTION 'Only an Admin can manage institution-wide (All batches) LEAP registration windows.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.batches b
      JOIN public.profiles m ON m.id = v_uid
     WHERE b.batch_no = v_clean_batch
       AND b.assigned_mentor_code = m.mentor_code
       AND m.account_status = 'Active'
       AND b.status = 'ACTIVE'
  ) AND NOT EXISTS (
    SELECT 1
      FROM public.profiles s
     WHERE s.batch_no = v_clean_batch
       AND s.assigned_mentor_id = v_uid
       AND s.account_status = 'Active'
  ) THEN
    RAISE EXCEPTION 'Mentors can manage LEAP registration windows only for their assigned active batches.';
  END IF;

  RETURN v_role;
END;
$$;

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

  IF p_mentor_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_mentor_id
       AND p.role IN ('mentor', 'admin')
       AND p.account_status = 'Active'
  ) THEN
    RAISE EXCEPTION 'Selected mentor must reference an active Mentor profile.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Student profile must be active.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP registration window not found.';
  END IF;

  v_win_batch := trim(COALESCE(v_win.batch_no, ''));
  IF v_win_batch = '' THEN
    RAISE EXCEPTION 'Registration window batch configuration is invalid.';
  END IF;

  IF UPPER(v_win_batch) <> 'ALL' AND v_student.batch_no IS DISTINCT FROM v_win_batch THEN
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

  SELECT * INTO v_existing
    FROM public.leap_applications
   WHERE student_id = v_uid AND window_id = p_window_id
   FOR UPDATE;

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
      IF NOT ('mentorId' = ANY(v_existing.editable_fields_unlocked)) AND p_mentor_id IS DISTINCT FROM v_existing.mentor_id THEN
        RAISE EXCEPTION 'Field "mentorId" was not approved for modification.';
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
           mentor_id = p_mentor_id,
           leetcode_url = v_leetcode,
           hackerrank_url = v_hackerrank,
           declaration_accepted = v_declaration,
           lifecycle_state = 'LOCKED',
           is_locked = TRUE,
           editable_fields_unlocked = ARRAY[]::text[],
           enrollment_decision = CASE WHEN v_willing = 'NO' THEN 'NOT_WILLING' WHEN enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED' ELSE 'PENDING' END,
           submitted_at = COALESCE(submitted_at, NOW()),
           updated_at = NOW()
     WHERE id = v_existing.id
     RETURNING * INTO v_result;
  ELSE
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    INSERT INTO public.leap_applications (
      student_id, student_roll, mentor_id, window_id, willing, leetcode_url, hackerrank_url,
      declaration_accepted, lifecycle_state, is_locked, enrollment_decision, submitted_at
    ) VALUES (
      v_uid, COALESCE(v_student.roll_no, ''), p_mentor_id, p_window_id, v_willing, v_leetcode, v_hackerrank,
      v_declaration, 'LOCKED', TRUE,
      CASE WHEN v_willing = 'NO' THEN 'NOT_WILLING' ELSE 'PENDING' END, NOW()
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
    CASE WHEN v_is_approved_mod THEN 'Approved changes submitted & re-locked.' ELSE 'Application submitted & locked.' END
  );

  RETURN v_result;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_leap_modification(
  p_application_id uuid,
  p_reason text,
  p_requested_changes jsonb,
  p_allowed_fields text[]
)
RETURNS public.leap_application_modification_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_app public.leap_applications;
  v_req public.leap_application_modification_requests;
  v_reason text := trim(COALESCE(p_reason, ''));
  v_valid_fields text[] := ARRAY['willing', 'mentorId', 'leetcodeUrl', 'hackerrankUrl'];
  v_field text;
  v_seen text[] := ARRAY[]::text[];
  v_key text;
  v_val text;
  v_mentor_uuid uuid;
  v_key_count integer := 0;
BEGIN
  IF v_uid IS NULL OR v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only active authenticated students may request LEAP modifications.';
  END IF;

  IF p_application_id IS NULL THEN
    RAISE EXCEPTION 'Application id is required.';
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 1000 characters.';
  END IF;

  IF p_allowed_fields IS NULL OR COALESCE(array_length(p_allowed_fields, 1), 0) = 0 THEN
    RAISE EXCEPTION 'Requested editable fields are required.';
  END IF;

  FOREACH v_field IN ARRAY p_allowed_fields LOOP
    IF v_field IS NULL OR NOT (v_field = ANY(v_valid_fields)) THEN
      RAISE EXCEPTION 'Unsupported editable field: %.', COALESCE(v_field, '<null>');
    END IF;
    IF v_field = ANY(v_seen) THEN
      RAISE EXCEPTION 'Duplicate editable field: %.', v_field;
    END IF;
    v_seen := array_append(v_seen, v_field);
  END LOOP;

  IF p_requested_changes IS NULL OR jsonb_typeof(p_requested_changes) <> 'object' THEN
    RAISE EXCEPTION 'Requested changes must be a JSON object.';
  END IF;

  IF char_length(p_requested_changes::text) > 4096 THEN
    RAISE EXCEPTION 'Requested changes payload exceeds maximum size.';
  END IF;

  FOR v_key IN SELECT jsonb_object_keys(p_requested_changes) LOOP
    v_key_count := v_key_count + 1;
    IF NOT (v_key = ANY(v_seen)) THEN
      RAISE EXCEPTION 'Requested changes include unapproved/unlisted field: %.', v_key;
    END IF;
  END LOOP;

  IF v_key_count <> COALESCE(array_length(v_seen, 1), 0) THEN
    RAISE EXCEPTION 'Requested changes must contain values matching all requested editable fields.';
  END IF;

  IF 'willing' = ANY(v_seen) THEN
    IF jsonb_typeof(p_requested_changes->'willing') <> 'string' THEN
      RAISE EXCEPTION 'Field "willing" must be a string.';
    END IF;
    v_val := UPPER(trim(p_requested_changes->>'willing'));
    IF v_val NOT IN ('YES', 'NO') THEN
      RAISE EXCEPTION 'Field "willing" must be YES or NO.';
    END IF;
  END IF;

  IF 'mentorId' = ANY(v_seen) THEN
    IF jsonb_typeof(p_requested_changes->'mentorId') <> 'string' THEN
      RAISE EXCEPTION 'Field "mentorId" must be a UUID string.';
    END IF;
    BEGIN
      v_mentor_uuid := (p_requested_changes->>'mentorId')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Field "mentorId" is not a valid UUID.';
    END;
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = v_mentor_uuid
         AND p.role IN ('mentor', 'admin')
         AND p.account_status = 'Active'
    ) THEN
      RAISE EXCEPTION 'Requested mentorId must reference an active Mentor profile.';
    END IF;
  END IF;

  IF 'leetcodeUrl' = ANY(v_seen) THEN
    IF jsonb_typeof(p_requested_changes->'leetcodeUrl') <> 'string' THEN
      RAISE EXCEPTION 'Field "leetcodeUrl" must be a string.';
    END IF;
    v_val := trim(p_requested_changes->>'leetcodeUrl');
    IF char_length(v_val) > 512 OR (v_val <> '' AND v_val !~* '^https?://([a-z0-9-]+\.)*leetcode\.com(/|$)') THEN
      RAISE EXCEPTION 'Invalid requested LeetCode URL.';
    END IF;
  END IF;

  IF 'hackerrankUrl' = ANY(v_seen) THEN
    IF jsonb_typeof(p_requested_changes->'hackerrankUrl') <> 'string' THEN
      RAISE EXCEPTION 'Field "hackerrankUrl" must be a string.';
    END IF;
    v_val := trim(p_requested_changes->>'hackerrankUrl');
    IF char_length(v_val) > 512 OR (v_val <> '' AND v_val !~* '^https?://([a-z0-9-]+\.)*hackerrank\.com(/|$)') THEN
      RAISE EXCEPTION 'Invalid requested HackerRank URL.';
    END IF;
  END IF;

  SELECT * INTO v_app FROM public.leap_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND OR v_app.student_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Unauthorized or application not found.';
  END IF;
  IF v_app.is_locked IS DISTINCT FROM TRUE OR v_app.lifecycle_state = 'DRAFT' THEN
    RAISE EXCEPTION 'Only submitted locked applications require a modification request.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.leap_application_modification_requests
     WHERE application_id = p_application_id AND decision = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'A pending modification request already exists.';
  END IF;

  INSERT INTO public.leap_application_modification_requests (
    application_id, student_id, mentor_id, reason, original_values, requested_changes, allowed_fields
  ) VALUES (
    v_app.id,
    v_app.student_id,
    v_app.mentor_id,
    v_reason,
    jsonb_build_object(
      'willing', v_app.willing,
      'mentorId', v_app.mentor_id,
      'leetcodeUrl', v_app.leetcode_url,
      'hackerrankUrl', v_app.hackerrank_url
    ),
    p_requested_changes,
    v_seen
  )
  RETURNING * INTO v_req;

  PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
  UPDATE public.leap_applications
     SET lifecycle_state = 'MODIFICATION_REQUESTED',
         is_locked = TRUE,
         updated_at = NOW()
   WHERE id = v_app.id;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_app.id, v_uid, 'student', 'MOD_REQUESTED', 'MODIFICATION_REQUESTED', v_req.original_values, v_reason
  );

  RETURN v_req;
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

  PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
  UPDATE public.leap_applications
     SET enrollment_decision = v_decision,
         reviewed_by = v_uid,
         reviewed_at = NOW(),
         mentor_remarks = v_remarks,
         updated_at = NOW()
   WHERE id = v_app.id
   RETURNING * INTO v_updated;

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

  RETURN v_updated;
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

  RETURN v_win;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_leap_registration_window(
  p_window_id uuid,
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
  v_reason text := trim(COALESCE(p_reason, ''));
BEGIN
  IF p_window_id IS NULL THEN
    RAISE EXCEPTION 'Window id is required.';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Audit reason (3-1000 chars) is required to close a LEAP registration window.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_win.batch_no);

  UPDATE public.leap_registration_windows
     SET manually_closed_at = NOW(),
         manually_closed_by = auth.uid()
   WHERE id = p_window_id
   RETURNING * INTO v_win;

  INSERT INTO public.leap_registration_audit_logs (
    window_id, action, actor_id, actor_role, previous_closing_at, new_closing_at, reason
  ) VALUES (
    p_window_id, 'MANUALLY_CLOSED', auth.uid(), v_role, v_win.closing_at, NOW(), v_reason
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

  RETURN v_win;
END;
$$;

REVOKE ALL ON FUNCTION public.leap_window_effective_status(public.leap_registration_windows) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leap_window_effective_status(public.leap_registration_windows) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.assert_leap_window_authority(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assert_leap_window_authority(text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_leap_modification(uuid, text, jsonb, text[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_leap_modification(uuid, text, jsonb, text[]) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.decide_leap_modification(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_modification(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.decide_leap_enrollment(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_enrollment(uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_leap_registration_window(text, text, text, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_leap_registration_window(text, text, text, text, timestamptz, timestamptz) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.close_leap_registration_window(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_leap_registration_window(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.reopen_leap_registration_window(uuid, timestamptz, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_leap_registration_window(uuid, timestamptz, text) TO authenticated, service_role;
