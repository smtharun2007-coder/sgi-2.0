-- ============================================================================
-- PostgreSQL Integration Test (Rollback-Safe):
--   1. Notification deduplication against partial index uq_notifications_dedupe_recipient
--   2. Unauthorized execution denial for `anon` and `authenticated` roles on all 3 RPCs
--   3. Authorized execution under `service_role` on all 3 RPCs from migration 0006
--
-- Prerequisites & Assumptions Documented:
--   - Execute as a privileged DB role (`postgres` / SQL Editor) after migrations 0001–0006.
--   - If `public.profiles` is empty, this test inserts a synthetic row into
--     `auth.users(id, email)`. Custom `auth.users` triggers or additional NOT NULL
--     columns added outside standard Supabase Auth would require pre-seeding one profile.
--   - Note: `nextval('support_request_code_seq')` advances monotonically even after ROLLBACK.
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_user_id uuid;
  v_first_count integer;
  v_retry_count integer;
  v_null_dedupe_count integer;
  v_claimed_count integer;
  v_req_code text;
  v_denied boolean;
  v_role text;
BEGIN
  -- Reuse an existing profile if present; otherwise seed one rollback-safe test profile
  SELECT id INTO v_user_id FROM public.profiles LIMIT 1;
  IF v_user_id IS NULL THEN
    v_user_id := gen_random_uuid();
    INSERT INTO auth.users (id, email)
    VALUES (v_user_id, 'pgtest_dedupe_' || v_user_id::text || '@sgi.test');

    INSERT INTO public.profiles (id, role, identifier, name, email, department)
    VALUES (
      v_user_id,
      'student',
      'PGTEST-' || left(v_user_id::text, 8),
      'PG Test',
      'pgtest_dedupe_' || v_user_id::text || '@sgi.test',
      'CSE'
    );
  END IF;

  -- 1. Verify `anon` and `authenticated` CANNOT execute any of the 3 privileged RPCs
  FOREACH v_role IN ARRAY ARRAY['anon', 'authenticated']
  LOOP
    v_denied := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.insert_deduped_notifications('[]'::jsonb);
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := TRUE;
    END;
    RESET ROLE;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'Security failure: role % was allowed to call insert_deduped_notifications', v_role;
    END IF;

    v_denied := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM * FROM public.claim_due_coding_profiles(5, 15);
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := TRUE;
    END;
    RESET ROLE;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'Security failure: role % was allowed to call claim_due_coding_profiles', v_role;
    END IF;

    v_denied := FALSE;
    BEGIN
      EXECUTE format('SET LOCAL ROLE %I', v_role);
      PERFORM public.next_support_request_code();
    EXCEPTION WHEN insufficient_privilege THEN
      v_denied := TRUE;
    END;
    RESET ROLE;
    IF NOT v_denied THEN
      RAISE EXCEPTION 'Security failure: role % was allowed to call next_support_request_code', v_role;
    END IF;
  END LOOP;

  -- 2. Verify `service_role` CAN execute all 3 RPCs and deduplicates against uq_notifications_dedupe_recipient
  SET LOCAL ROLE service_role;

  SELECT public.insert_deduped_notifications(
    jsonb_build_array(
      jsonb_build_object(
        'recipient_id', v_user_id,
        'recipient_role', 'student',
        'notification_type', 'Attendance Alerts',
        'related_record_id', 'REC-PGTEST-1',
        'dedupe_key', 'PGTEST_DEDUPE:' || v_user_id::text || ':SEM5:E1',
        'delivery_status', 'DELIVERED',
        'title', 'Attendance Warning',
        'message_plain', 'Attendance below 80%',
        'category', 'Attendance Alerts',
        'target_path', '/attendance'
      )
    )
  ) INTO v_first_count;

  IF v_first_count <> 1 THEN
    RAISE EXCEPTION 'Expected 1 inserted notification, got %', v_first_count;
  END IF;

  -- Duplicate retry with identical (recipient_id, dedupe_key) is skipped without 42P10 error
  SELECT public.insert_deduped_notifications(
    jsonb_build_array(
      jsonb_build_object(
        'recipient_id', v_user_id,
        'recipient_role', 'student',
        'notification_type', 'Attendance Alerts',
        'related_record_id', 'REC-PGTEST-1',
        'dedupe_key', 'PGTEST_DEDUPE:' || v_user_id::text || ':SEM5:E1',
        'delivery_status', 'DELIVERED',
        'title', 'Attendance Warning',
        'message_plain', 'Attendance below 80%',
        'category', 'Attendance Alerts',
        'target_path', '/attendance'
      )
    )
  ) INTO v_retry_count;

  IF v_retry_count <> 0 THEN
    RAISE EXCEPTION 'Expected 0 inserted duplicates on retry, got %', v_retry_count;
  END IF;

  -- Multiple rows with NULL dedupe_key remain allowed per partial index WHERE dedupe_key IS NOT NULL
  SELECT public.insert_deduped_notifications(
    jsonb_build_array(
      jsonb_build_object(
        'recipient_id', v_user_id,
        'recipient_role', 'student',
        'notification_type', 'General Announcements',
        'dedupe_key', NULL,
        'title', 'Notice 1',
        'message_plain', 'Body 1',
        'category', 'General Announcements',
        'target_path', '/announcements'
      ),
      jsonb_build_object(
        'recipient_id', v_user_id,
        'recipient_role', 'student',
        'notification_type', 'General Announcements',
        'dedupe_key', NULL,
        'title', 'Notice 2',
        'message_plain', 'Body 2',
        'category', 'General Announcements',
        'target_path', '/announcements'
      )
    )
  ) INTO v_null_dedupe_count;

  IF v_null_dedupe_count <> 2 THEN
    RAISE EXCEPTION 'Expected 2 NULL-dedupe notifications inserted, got %', v_null_dedupe_count;
  END IF;

  -- Verify claim_due_coding_profiles and next_support_request_code succeed as service_role
  SELECT COUNT(*) INTO v_claimed_count FROM public.claim_due_coding_profiles(5, 15);
  IF v_claimed_count < 0 THEN
    RAISE EXCEPTION 'Unexpected claim_due_coding_profiles result';
  END IF;

  SELECT public.next_support_request_code() INTO v_req_code;
  IF v_req_code !~ '^SUP-[0-9]{4}-[0-9]{4,}$' THEN
    RAISE EXCEPTION 'Unexpected support request code format: %', v_req_code;
  END IF;

  RESET ROLE;
END $$;

ROLLBACK;
