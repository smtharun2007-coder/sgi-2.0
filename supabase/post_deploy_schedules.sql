-- ============================================================================
-- SGI 2.0 — Post-Deployment Scheduled Edge Functions (pg_cron + pg_net)
--
-- IMPORTANT SAFETY NOTICE:
--   1. Stored intentionally OUTSIDE supabase/migrations/ so `supabase db push`
--      never schedules cron triggers before Edge Functions are deployed.
--   2. NEVER hardcode secret keys in SQL or git history. Store these three
--      secrets inside Supabase Vault (`vault.create_secret(...)`) first:
--        - `sgi_project_url`   : https://<project-ref>.supabase.co
--        - `sgi_secret_key`    : modern Supabase `sb_secret_...` key (sent via `apikey` header)
--        - `sgi_cron_secret`   : >= 32-char high-entropy secret matching Edge `SGI_CRON_SECRET`
--                                (sent via `x-sgi-cron-secret` header)
--   3. Do NOT place `sb_secret_...` inside `Authorization: Bearer` when gateway
--      `verify_jwt = true` is active; dedicated scheduled endpoints use `verify_jwt = false`
--      and strictly validate `x-sgi-cron-secret` server-side.
--
-- EXTERNAL SCHEDULER ALTERNATIVE (if pg_cron / pg_net is unavailable):
--   Configure a trusted external cron runner with encrypted secrets:
--     POST ${SUPABASE_URL}/functions/v1/scheduled-attendance-monitor
--     POST ${SUPABASE_URL}/functions/v1/scheduled-coding-profile-sync
--     POST ${SUPABASE_URL}/functions/v1/od-proof-retention-cleanup
--     POST ${SUPABASE_URL}/functions/v1/scheduled-leap-deadline-close
--     POST ${SUPABASE_URL}/functions/v1/scheduled-web-push-dispatch
--     POST ${SUPABASE_URL}/functions/v1/scheduled-leetcode-streak-guardian
--   Headers:
--     Content-Type: application/json
--     apikey: ${SUPABASE_SECRET_KEY}
--     x-sgi-cron-secret: ${SGI_CRON_SECRET}
-- ============================================================================

DO $sgi_sched$
DECLARE
  v_has_cron    boolean;
  v_has_net     boolean;
  v_url         text;
  v_secret_key  text;
  v_cron_secret text;
  v_job_id      bigint;
  v_job_name    text;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_has_cron;
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') INTO v_has_net;

  IF NOT v_has_cron OR NOT v_has_net THEN
    RAISE NOTICE 'Skipping pg_cron setup: pg_cron (%) or pg_net (%) is not enabled. Enable both or use the external scheduler alternative documented above.', v_has_cron, v_has_net;
    RETURN;
  END IF;

  IF to_regclass('vault.decrypted_secrets') IS NULL THEN
    RAISE NOTICE 'Skipping pg_cron setup: Supabase Vault (vault.decrypted_secrets) is unavailable.';
    RETURN;
  END IF;

  SELECT decrypted_secret INTO v_url FROM vault.decrypted_secrets WHERE name = 'sgi_project_url' LIMIT 1;
  SELECT decrypted_secret INTO v_secret_key FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1;
  SELECT decrypted_secret INTO v_cron_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1;

  IF COALESCE(v_url, '') = '' OR COALESCE(v_secret_key, '') = '' OR COALESCE(v_cron_secret, '') = '' THEN
    RAISE NOTICE 'Skipping pg_cron setup: create Vault secrets "sgi_project_url", "sgi_secret_key", and "sgi_cron_secret" before running this script.';
    RETURN;
  END IF;

  -- Remove every existing SGI schedule matching managed names (loop clears any prior duplicates)
  FOREACH v_job_name IN ARRAY ARRAY[
    'sgi-daily-attendance-monitor',
    'sgi-daily-coding-profiles-sync',
    'sgi-hourly-coding-profiles-sync',
    'sgi-daily-od-retention-cleanup',
    'sgi-hourly-leap-deadline-close',
    'sgi-daily-auth-rate-limit-cleanup',
    'sgi-web-push-dispatch',
    'sgi-leetcode-streak-morning',
    'sgi-leetcode-streak-evening'
  ]
  LOOP
    FOR v_job_id IN
      SELECT jobid FROM cron.job WHERE jobname = v_job_name
    LOOP
      PERFORM cron.unschedule(v_job_id);
    END LOOP;
  END LOOP;

  -- 1. Daily Attendance Monitoring + 1st-of-Month Private Reports (00:30 IST = 19:00 UTC)
  PERFORM cron.schedule(
    'sgi-daily-attendance-monitor',
    '0 19 * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{"mode":"DAILY_AND_MONTHLY_CHECK"}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-attendance-monitor'
    )
  );

  -- 2. Hourly Batched 24h Coding Profile Sync Sweep (minute 15 every hour, batchLimit 50)
  --    Concurrently safe via atomic `claim_due_coding_profiles` RPC (`FOR UPDATE SKIP LOCKED`)
  PERFORM cron.schedule(
    'sgi-hourly-coding-profiles-sync',
    '15 * * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{"batchLimit":50}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-coding-profile-sync'
    )
  );

  -- 3. Daily 4-Day Post-Approval OD Document Retention Cleanup (02:30 IST = 21:00 UTC)
  PERFORM cron.schedule(
    'sgi-daily-od-retention-cleanup',
    '0 21 * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/od-proof-retention-cleanup'
    )
  );

  -- 4. Hourly LEAP Expired Window Auto-Close Check
  PERFORM cron.schedule(
    'sgi-hourly-leap-deadline-close',
    '5 * * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-leap-deadline-close'
    )
  );

  -- 5. Daily Auth Rate-Limit & Expired Reservation Cleanup (03:00 IST = 21:30 UTC)
  PERFORM cron.schedule(
    'sgi-daily-auth-rate-limit-cleanup',
    '30 21 * * *',
    $cleanup$SELECT public.cleanup_expired_auth_rate_limits(500, 300);$cleanup$
  );

  -- 6. Scheduled Web Push Outbox Dispatch Worker (every 2 minutes, batchLimit 50)
  --    Concurrently safe via `claim_due_push_deliveries` (`FOR UPDATE SKIP LOCKED`)
  PERFORM cron.schedule(
    'sgi-web-push-dispatch',
    '*/2 * * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{"batchLimit":50,"staleLockMinutes":10,"maxAttempts":5}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-web-push-dispatch'
    )
  );

  -- 7. LeetCode Streak Guardian Morning Reminder (08:00 IST = 02:30 UTC daily)
  PERFORM cron.schedule(
    'sgi-leetcode-streak-morning',
    '30 2 * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{"slot":"MORNING"}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-leetcode-streak-guardian'
    )
  );

  -- 8. LeetCode Streak Guardian Evening Reminder (07:00 PM IST = 13:30 UTC daily)
  PERFORM cron.schedule(
    'sgi-leetcode-streak-evening',
    '30 13 * * *',
    format(
      $job$
      SELECT net.http_post(
        url := %L,
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'apikey', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_secret_key' LIMIT 1),
          'x-sgi-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'sgi_cron_secret' LIMIT 1)
        ),
        body := '{"slot":"EVENING"}'::jsonb
      );
      $job$,
      rtrim(v_url, '/') || '/functions/v1/scheduled-leetcode-streak-guardian'
    )
  );

  RAISE NOTICE 'SGI 2.0 scheduled pg_cron jobs registered cleanly.';
END $sgi_sched$;
