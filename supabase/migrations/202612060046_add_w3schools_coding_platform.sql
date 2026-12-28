-- ============================================================================
-- Migration 0046: Add W3Schools support to Coding Profiles & Manual Claims
-- Extends platform CHECK constraints and student connect/disconnect RPCs to
-- accept 'W3Schools' alongside 'LeetCode', 'HackerRank', 'GitHub', 'CodeChef'.
-- ============================================================================

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname, t.relname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
     WHERE n.nspname = 'public'
       AND t.relname IN ('coding_profiles', 'coding_manual_claims')
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) ~* '\yplatform\y'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.%I DROP CONSTRAINT IF EXISTS %I',
      v_con.relname,
      v_con.conname
    );
  END LOOP;
END
$$;

ALTER TABLE public.coding_profiles
  ADD CONSTRAINT chk_coding_profiles_platform
  CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef', 'W3Schools'));

ALTER TABLE public.coding_manual_claims
  ADD CONSTRAINT chk_coding_manual_claims_platform
  CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef', 'W3Schools'));

CREATE OR REPLACE FUNCTION public.connect_student_coding_profile(
  p_platform text,
  p_profile_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_platform text := TRIM(COALESCE(p_platform, ''));
  v_raw_url text := TRIM(COALESCE(p_profile_url, ''));
  v_after_host text;
  v_host text;
  v_path text;
  v_segments text[];
  v_username text;
  v_canonical_url text;
  v_row public.coding_profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_platform NOT IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef', 'W3Schools') THEN
    RAISE EXCEPTION 'Unsupported coding platform "%".', v_platform;
  END IF;

  IF v_raw_url = '' THEN
    RAISE EXCEPTION 'Enter your % profile URL.', v_platform;
  END IF;
  IF v_raw_url ~ '\s' THEN
    RAISE EXCEPTION '% profile URL cannot contain spaces.', v_platform;
  END IF;
  IF v_raw_url ~* '(token=|access_token=|password=|cookie=)' THEN
    RAISE EXCEPTION 'Do not include access tokens, passwords, or credentials in your profile URL.';
  END IF;
  IF v_raw_url !~* '^https://' THEN
    RAISE EXCEPTION 'Only HTTPS % profile URLs are permitted.', v_platform;
  END IF;

  v_after_host := regexp_replace(v_raw_url, '^https://', '', 'i');
  v_after_host := split_part(split_part(v_after_host, '?', 1), '#', 1);
  v_host := LOWER(regexp_replace(split_part(v_after_host, '/', 1), '^www\.', ''));
  v_path := regexp_replace(substring(v_after_host from length(split_part(v_after_host, '/', 1)) + 2), '^/+|/+$', '', 'g');
  v_segments := CASE WHEN v_path = '' THEN ARRAY[]::text[] ELSE string_to_array(v_path, '/') END;

  IF v_platform = 'LeetCode' THEN
    IF v_host <> 'leetcode.com' THEN
      RAISE EXCEPTION 'LeetCode profile URL must belong to leetcode.com.';
    END IF;
    IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'u' THEN
      v_username := v_segments[2];
    ELSIF array_length(v_segments, 1) = 1 THEN
      v_username := v_segments[1];
    ELSE
      RAISE EXCEPTION 'Use a valid LeetCode profile URL such as https://leetcode.com/u/your_username/.';
    END IF;

    IF LOWER(v_username) = ANY(ARRAY['problems','problemset','explore','contest','discuss','interview','playground','submissions','accounts','login','signup','graphql','api'])
       OR v_username !~ '^[A-Za-z0-9_-]{2,40}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported LeetCode username in profile URL.';
    END IF;
    v_canonical_url := 'https://leetcode.com/u/' || v_username || '/';

  ELSIF v_platform = 'HackerRank' THEN
    IF v_host <> 'hackerrank.com' THEN
      RAISE EXCEPTION 'HackerRank profile URL must belong to hackerrank.com.';
    END IF;
    IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'profile' THEN
      v_username := v_segments[2];
    ELSIF array_length(v_segments, 1) = 1 THEN
      v_username := v_segments[1];
    ELSE
      RAISE EXCEPTION 'Use a valid HackerRank profile URL such as https://www.hackerrank.com/profile/your_username.';
    END IF;

    IF LOWER(v_username) = ANY(ARRAY['domains','contests','challenges','skills-verification','auth','login','signup','dashboard','apply','jobs','rest'])
       OR v_username !~ '^[A-Za-z0-9_.-]{2,40}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported HackerRank username in profile URL.';
    END IF;
    v_canonical_url := 'https://www.hackerrank.com/profile/' || v_username;

  ELSIF v_platform = 'CodeChef' THEN
    IF v_host <> 'codechef.com' THEN
      RAISE EXCEPTION 'CodeChef profile URL must belong to codechef.com.';
    END IF;
    IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'users' THEN
      v_username := v_segments[2];
    ELSE
      RAISE EXCEPTION 'Use a valid CodeChef profile URL such as https://www.codechef.com/users/your_username.';
    END IF;

    IF v_username LIKE '%..%'
       OR LOWER(v_username) = ANY(ARRAY['na','n/a','null','undefined','none'])
       OR v_username !~ '^[A-Za-z0-9_.-]{2,40}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported CodeChef username in profile URL.';
    END IF;
    v_canonical_url := 'https://www.codechef.com/users/' || v_username;

  ELSIF v_platform = 'W3Schools' THEN
    IF v_host = 'w3profile.com' THEN
      IF array_length(v_segments, 1) IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'Use a valid W3Schools public profile URL such as https://www.w3profile.com/your_username.';
      END IF;
      v_username := v_segments[1];
    ELSIF v_host IN ('w3schools.com', 'profile.w3schools.com') THEN
      IF array_length(v_segments, 1) = 2 AND LOWER(v_segments[1]) = 'profile' THEN
        v_username := v_segments[2];
      ELSE
        RAISE EXCEPTION 'Use your W3Schools public profile URL such as https://www.w3profile.com/your_username.';
      END IF;
    ELSE
      RAISE EXCEPTION 'W3Schools profile URL must belong to w3profile.com or w3schools.com/profile/.';
    END IF;

    IF v_username LIKE '%..%'
       OR LOWER(v_username) = ANY(ARRAY['na','n/a','null','undefined','none','static','images','login','signup','api','terms','privacy','about'])
       OR v_username !~ '^[A-Za-z0-9_.-]{2,64}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported W3Schools username in profile URL.';
    END IF;
    v_canonical_url := 'https://www.w3profile.com/' || v_username;

  ELSE
    IF v_host <> 'github.com' THEN
      RAISE EXCEPTION 'GitHub profile URL must belong to github.com.';
    END IF;
    IF array_length(v_segments, 1) IS DISTINCT FROM 1 THEN
      RAISE EXCEPTION 'Provide your GitHub profile URL (https://github.com/your-username), not a repository URL.';
    END IF;
    v_username := v_segments[1];
    IF LOWER(v_username) = ANY(ARRAY['settings','features','explore','topics','trending','collections','events','sponsors','marketplace','notifications','issues','pulls','new','orgs','login','signup','join','pricing','security','about'])
       OR v_username !~ '^[a-zA-Z0-9]([a-zA-Z0-9]|-[a-zA-Z0-9]){0,38}$' THEN
      RAISE EXCEPTION 'Malformed or unsupported GitHub username in profile URL.';
    END IF;
    v_canonical_url := 'https://github.com/' || v_username;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.coding_profiles cp
     WHERE cp.platform = v_platform
       AND LOWER(cp.username) = LOWER(v_username)
       AND cp.student_id <> v_student.id
  ) THEN
    RAISE EXCEPTION 'This % handle (@%) is already linked to another student account.', v_platform, v_username;
  END IF;

  INSERT INTO public.coding_profiles (
    student_id, student_roll, platform, profile_url, username,
    sync_status, snapshot_data, last_attempted_sync_at, last_successful_sync_at,
    next_scheduled_sync_at, last_error, updated_at
  ) VALUES (
    v_student.id,
    COALESCE(v_student.roll_no, v_student.identifier),
    v_platform,
    v_canonical_url,
    v_username,
    'Connected',
    NULL,
    NULL,
    NULL,
    NOW() + interval '24 hours',
    NULL,
    NOW()
  )
  ON CONFLICT (student_id, platform) DO UPDATE
  SET student_roll = EXCLUDED.student_roll,
      profile_url = EXCLUDED.profile_url,
      username = EXCLUDED.username,
      sync_status = 'Connected',
      snapshot_data = NULL,
      last_attempted_sync_at = NULL,
      last_successful_sync_at = NULL,
      next_scheduled_sync_at = NOW() + interval '24 hours',
      last_error = NULL,
      updated_at = NOW()
  RETURNING * INTO v_row;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_student.id,
    COALESCE(v_student.roll_no, v_student.identifier),
    'student',
    'CODING_PROFILE_CONNECTED',
    'CODING_PROFILE',
    v_row.id::text,
    v_platform || ' URL connected by student',
    jsonb_build_object('platform', v_platform, 'username', v_username, 'profile_url', v_canonical_url)
  );

  RETURN to_jsonb(v_row);
END;
$$;

REVOKE ALL ON FUNCTION public.connect_student_coding_profile(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.connect_student_coding_profile(text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.disconnect_student_coding_profile(
  p_platform text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_platform text := TRIM(COALESCE(p_platform, ''));
  v_deleted integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_platform NOT IN ('LeetCode', 'HackerRank', 'GitHub', 'CodeChef', 'W3Schools') THEN
    RAISE EXCEPTION 'Unsupported coding platform "%".', v_platform;
  END IF;

  DELETE FROM public.coding_profiles
   WHERE student_id = v_student.id
     AND platform = v_platform;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted > 0 THEN
    INSERT INTO public.audit_logs (
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
    ) VALUES (
      v_student.id,
      COALESCE(v_student.roll_no, v_student.identifier),
      'student',
      'CODING_PROFILE_DISCONNECTED',
      'CODING_PROFILE',
      v_student.id::text || ':' || v_platform,
      v_platform || ' URL disconnected by student',
      jsonb_build_object('platform', v_platform)
    );
  END IF;

  RETURN jsonb_build_object('ok', TRUE, 'platform', v_platform, 'removed', v_deleted > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.disconnect_student_coding_profile(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.disconnect_student_coding_profile(text) TO authenticated;
