-- ============================================================================
-- Migration 0019: Stage 5.1K Remaining Audit Defect Remediation
-- Depends on 202612060001–202612060018 (does NOT modify historical migrations).
--
-- Scope:
--   1. Fenced Cron Job Leases (claim_cron_job_lease / release_cron_job_lease),
--      CRON_LEASE_* isolation from client reads & Admin overwrites, and SGI Rule
--      upper-bound parity (<= 100000).
--   2. LEAP Enrollment Decision YES -> NO CASE fix, exception-safe reset of
--      sgi.bypass_app_lock_rpc, service_role lock trigger fix, and privileged
--      orphan DELETE ordering in tg_enforce_leap_activity_deadline.
--   3. OD Proof Retention case-insensitive traversal/percent regex (~*), validated
--      CHECK constraint (post-sanitization of any invalid legacy proof_url),
--      retention_claimed_at IS NULL on student INSERT, and release RPC.
--   4. Atomic Support Request Submission Cooldown RPC (eliminates SUBMIT TOCTOU).
--   5. Announcements empty-element & roll fallback RLS parity + case-insensitive
--      Storage path traversal hardening across SGI buckets.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Fenced Cron Leases, Settings Isolation & SGI Rule Publishing Bounds
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.release_cron_job_lease(text);
DROP FUNCTION IF EXISTS public.claim_cron_job_lease(text, integer);

CREATE OR REPLACE FUNCTION public.claim_cron_job_lease(
  p_job_key text,
  p_ttl_seconds integer DEFAULT 600
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_key text := 'CRON_LEASE_' || UPPER(TRIM(COALESCE(p_job_key, '')));
  v_ttl integer := LEAST(GREATEST(COALESCE(p_ttl_seconds, 600), 30), 3600);
  v_existing public.system_settings%ROWTYPE;
  v_expires_at timestamptz;
  v_new_expires_at timestamptz;
  v_token text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;
  IF TRIM(COALESCE(p_job_key, '')) = '' THEN
    RAISE EXCEPTION 'Cron job key is required.';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_key));
  SELECT * INTO v_existing FROM public.system_settings WHERE setting_key = v_key FOR UPDATE;
  IF FOUND THEN
    v_expires_at := NULLIF(v_existing.setting_value->>'expires_at', '')::timestamptz;
    IF v_expires_at IS NOT NULL AND v_expires_at > NOW() THEN
      RETURN jsonb_build_object(
        'claimed', FALSE,
        'lease_token', NULL,
        'expires_at', v_expires_at
      );
    END IF;
  END IF;

  v_token := gen_random_uuid()::text;
  v_new_expires_at := NOW() + make_interval(secs => v_ttl);

  INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by, updated_at)
  VALUES (
    v_key,
    'CRON_LOCK',
    jsonb_build_object(
      'lease_token', v_token,
      'claimed_at', NOW(),
      'expires_at', v_new_expires_at
    ),
    'SYSTEM_CRON',
    NOW()
  )
  ON CONFLICT (setting_key) DO UPDATE
  SET category = 'CRON_LOCK',
      setting_value = EXCLUDED.setting_value,
      updated_by = 'SYSTEM_CRON',
      updated_at = NOW();

  RETURN jsonb_build_object(
    'claimed', TRUE,
    'lease_token', v_token,
    'expires_at', v_new_expires_at
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.release_cron_job_lease(
  p_job_key text,
  p_lease_token text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_key text := 'CRON_LEASE_' || UPPER(TRIM(COALESCE(p_job_key, '')));
  v_token text := NULLIF(TRIM(COALESCE(p_lease_token, '')), '');
  v_existing public.system_settings%ROWTYPE;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;
  IF TRIM(COALESCE(p_job_key, '')) = '' OR v_token IS NULL THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_key));
  SELECT * INTO v_existing FROM public.system_settings WHERE setting_key = v_key FOR UPDATE;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- Fence: never let an expired/stale run release a newer execution's lease
  IF (v_existing.setting_value->>'lease_token') IS DISTINCT FROM v_token THEN
    RETURN FALSE;
  END IF;

  UPDATE public.system_settings
     SET setting_value = jsonb_build_object(
           'lease_token', NULL,
           'released_at', NOW(),
           'expires_at', NOW() - interval '1 second'
         ),
         updated_at = NOW()
   WHERE setting_key = v_key;

  RETURN TRUE;
END;
$$;

DROP POLICY IF EXISTS system_settings_read ON public.system_settings;
CREATE POLICY system_settings_read ON public.system_settings
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() IS NOT NULL
    AND category <> 'CRON_LOCK'
    AND UPPER(setting_key) NOT LIKE 'CRON_LEASE\_%' ESCAPE '\'
  );

CREATE OR REPLACE FUNCTION public.admin_upsert_system_setting(
  p_setting_key text,
  p_category text,
  p_setting_value jsonb,
  p_reason text DEFAULT NULL
)
RETURNS public.system_settings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_prev public.system_settings%ROWTYPE;
  v_saved public.system_settings%ROWTYPE;
  v_key text := TRIM(COALESCE(p_setting_key, ''));
  v_cat text := COALESCE(NULLIF(TRIM(COALESCE(p_category, '')), ''), 'governance');
  v_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF v_key = '' THEN
    RAISE EXCEPTION 'setting_key is required.';
  END IF;
  IF UPPER(v_key) LIKE 'CRON_LEASE\_%' ESCAPE '\' OR UPPER(v_cat) = 'CRON_LOCK' THEN
    RAISE EXCEPTION 'Forbidden: CRON_LEASE_* keys and CRON_LOCK category are reserved for automated cron locking.';
  END IF;
  IF p_setting_value IS NULL THEN
    RAISE EXCEPTION 'setting_value cannot be NULL.';
  END IF;

  SELECT * INTO v_prev FROM public.system_settings WHERE setting_key = v_key FOR UPDATE;

  INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by, updated_at)
  VALUES (v_key, v_cat, p_setting_value, v_admin.identifier, NOW())
  ON CONFLICT (setting_key) DO UPDATE
  SET category = EXCLUDED.category,
      setting_value = EXCLUDED.setting_value,
      updated_by = EXCLUDED.updated_by,
      updated_at = NOW()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_admin.id, v_admin.identifier, 'admin', 'SYSTEM_SETTINGS_UPDATED', 'SYSTEM_SETTINGS', v_key,
    COALESCE(v_reason, 'Updated system governance configuration'),
    CASE WHEN v_prev.setting_key IS NOT NULL THEN v_prev.setting_value ELSE NULL END,
    p_setting_value
  );

  RETURN v_saved;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_publish_sgi_rule_version(
  p_cat1_max integer,
  p_cat2_max integer,
  p_cat3_max integer,
  p_ca_max integer,
  p_att_warning numeric,
  p_att_excellent numeric,
  p_notes text
)
RETURNS public.sgi_rule_versions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_prev public.sgi_rule_versions%ROWTYPE;
  v_next_ver integer;
  v_created public.sgi_rule_versions%ROWTYPE;
  v_notes text := TRIM(COALESCE(p_notes, ''));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;
  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required.';
  END IF;

  IF p_cat1_max IS NULL OR p_cat2_max IS NULL OR p_cat3_max IS NULL OR p_ca_max IS NULL
     OR LEAST(p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max) <= 0
     OR GREATEST(p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max) > 100000 THEN
    RAISE EXCEPTION 'CAT and CA maximum marks must be between 1 and 100000.';
  END IF;
  IF p_att_warning IS NULL OR p_att_excellent IS NULL
     OR p_att_warning < 0 OR p_att_warning >= p_att_excellent OR p_att_excellent > 100 THEN
    RAISE EXCEPTION 'Attendance thresholds must satisfy 0 <= warning < excellent <= 100.';
  END IF;
  IF LENGTH(v_notes) < 3 THEN
    RAISE EXCEPTION 'Governance version note (minimum 3 chars) is required.';
  END IF;

  PERFORM id FROM public.sgi_rule_versions FOR UPDATE;
  SELECT * INTO v_prev FROM public.sgi_rule_versions WHERE is_active = TRUE LIMIT 1;
  SELECT COALESCE(MAX(version_number), 0) + 1 INTO v_next_ver FROM public.sgi_rule_versions;

  UPDATE public.sgi_rule_versions SET is_active = FALSE WHERE is_active = TRUE;

  INSERT INTO public.sgi_rule_versions (
    version_number, academic_weight, skills_weight, projects_weight, activities_weight, discipline_weight,
    cat1_max_marks, cat2_max_marks, cat3_max_marks, ca_max_marks,
    attendance_warning_pct, attendance_excellent_pct, projects_enabled,
    notes, updated_by, is_active
  ) VALUES (
    v_next_ver, 0.40, 0.20, 0.10, 0.20, 0.10,
    p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max,
    p_att_warning, p_att_excellent, TRUE,
    v_notes, v_admin.identifier, TRUE
  )
  RETURNING * INTO v_created;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_admin.id, v_admin.identifier, 'admin', 'SGI_RULE_VERSION_PUBLISHED', 'SGI_RULE', 'v' || v_next_ver::text, v_notes,
    CASE WHEN v_prev.id IS NOT NULL THEN jsonb_build_object('version_number', v_prev.version_number, 'cat_max', jsonb_build_array(v_prev.cat1_max_marks, v_prev.cat2_max_marks, v_prev.cat3_max_marks, v_prev.ca_max_marks)) ELSE NULL END,
    jsonb_build_object('version_number', v_next_ver, 'weights', '40/20/10/20/10', 'cat_max', jsonb_build_array(p_cat1_max, p_cat2_max, p_cat3_max, p_ca_max))
  );

  RETURN v_created;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. LEAP Application Triggers & RPC Corrections (CASE order, bypass reset, orphan DELETE)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.tg_enforce_leap_application_lock()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_in_rpc text;
  v_jwt_role text;
BEGIN
  v_in_rpc := COALESCE(current_setting('sgi.bypass_app_lock_rpc', true), 'false');
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );

  IF v_jwt_role = 'service_role' OR session_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF v_in_rpc = 'true' OR public.current_sgi_role() = 'admin' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Deleting submitted LEAP applications is prohibited.';
  END IF;

  IF v_in_rpc = 'true' THEN
    RETURN NEW;
  END IF;

  v_role := public.current_sgi_role();
  IF v_role = 'admin' THEN
    RETURN NEW;
  END IF;

  IF v_role = 'mentor' THEN
    IF OLD.mentor_id = auth.uid()
       OR EXISTS (
         SELECT 1 FROM public.profiles p
          WHERE p.id = OLD.student_id
            AND p.assigned_mentor_id = auth.uid()
       ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Mentors may only update LEAP applications for their assigned students.';
  END IF;

  IF OLD.is_locked = TRUE THEN
    RAISE EXCEPTION 'Application is LOCKED. Direct edits, withdrawals, or coding URL overrides are prohibited without Mentor modification approval.';
  END IF;

  IF NEW.enrollment_decision <> OLD.enrollment_decision
     OR NEW.lifecycle_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'Use submit_leap_application RPC to submit or modify LEAP application states.';
  END IF;

  RETURN NEW;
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

    BEGIN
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
             -- Opting out (NO) always yields NOT_WILLING; ACCEPTED survives only while remaining YES
             enrollment_decision = CASE
               WHEN v_willing = 'NO' THEN 'NOT_WILLING'
               WHEN v_existing.enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED'
               ELSE 'PENDING'
             END,
             submitted_at = NOW(),
             updated_at = NOW()
       WHERE id = v_existing.id
       RETURNING * INTO v_result;
      PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    EXCEPTION WHEN OTHERS THEN
      PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
      RAISE;
    END;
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

  INSERT INTO public.leap_application_history (application_id, actor_id, actor_role, action, state_after, snapshot)
  VALUES (
    v_result.id, v_uid, 'student',
    CASE WHEN v_is_approved_mod THEN 'MODIFICATION_RESUBMITTED' ELSE 'SUBMITTED' END,
    'LOCKED', to_jsonb(v_result)
  );

  RETURN v_result;
END;
$$;

-- Re-harden request_leap_modification, decide_leap_modification, decide_leap_enrollment,
-- and admin_reassign_student_mentor so sgi.bypass_app_lock_rpc is always reset immediately after DML
CREATE OR REPLACE FUNCTION public.admin_reassign_student_mentor(
  p_actor_id uuid,
  p_student_id uuid,
  p_mentor_code text,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_actor public.profiles%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
  v_clean_code text := TRIM(COALESCE(p_mentor_code, ''));
  v_clean_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
  v_open_wf_ids uuid[] := '{}'::uuid[];
  v_pending_req_ids uuid[] := '{}'::uuid[];
  v_open_leap_ids uuid[] := '{}'::uuid[];
  v_pending_leap_mod_ids uuid[] := '{}'::uuid[];
  v_wf_count integer := 0;
  v_req_count integer := 0;
  v_leap_app_count integer := 0;
  v_leap_mod_count integer := 0;
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );

  IF v_jwt_role = 'service_role' OR session_user IN ('postgres', 'supabase_admin', 'service_role') THEN
    SELECT * INTO v_actor FROM public.profiles WHERE id = p_actor_id;
  ELSE
    SELECT * INTO v_actor FROM public.profiles WHERE id = auth.uid();
  END IF;

  IF v_actor.id IS NULL OR v_actor.role <> 'admin' OR v_actor.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin required to reassign student mentor.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id FOR UPDATE;
  IF v_student.id IS NULL OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Target student profile not found.';
  END IF;

  SELECT *
    INTO v_mentor
    FROM public.profiles
   WHERE UPPER(COALESCE(mentor_code, identifier)) = UPPER(v_clean_code)
     AND role = 'mentor'
     AND account_status = 'Active'
   FOR SHARE;
  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Invalid or inactive mentor code "%".', v_clean_code;
  END IF;

  UPDATE public.profiles
     SET assigned_mentor_id = v_mentor.id,
         assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_mentor.identifier),
         updated_at = NOW()
   WHERE id = v_student.id;

  WITH locked_open_wf AS (
    SELECT id
      FROM public.student_semester_workflows
     WHERE student_id = v_student.id
       AND workflow_status <> 'FINALIZED'
     FOR UPDATE
  ), updated_wf AS (
    UPDATE public.student_semester_workflows wf
       SET assigned_mentor_id = v_mentor.id,
           assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_mentor.identifier),
           updated_at = NOW()
      FROM locked_open_wf
     WHERE wf.id = locked_open_wf.id
    RETURNING wf.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_open_wf_ids, v_wf_count
    FROM updated_wf;

  WITH locked_pending_req AS (
    SELECT r.id
      FROM public.academic_approval_requests r
     WHERE r.workflow_id = ANY(v_open_wf_ids)
       AND r.status = 'PENDING'
     FOR UPDATE
  ), updated_req AS (
    UPDATE public.academic_approval_requests req
       SET assigned_mentor_id = v_mentor.id,
           updated_at = NOW()
      FROM locked_pending_req
     WHERE req.id = locked_pending_req.id
    RETURNING req.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_pending_req_ids, v_req_count
    FROM updated_req;

  BEGIN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    WITH locked_open_leap AS (
      SELECT a.id
        FROM public.leap_applications a
       WHERE a.student_id = v_student.id
         AND (
           a.enrollment_decision IN ('NOT_SUBMITTED', 'PENDING')
           OR a.lifecycle_state IN ('DRAFT', 'SUBMITTED', 'MODIFICATION_REQUESTED')
           OR a.is_locked = FALSE
         )
       FOR UPDATE
    ), updated_leap AS (
      UPDATE public.leap_applications a
         SET mentor_id = v_mentor.id,
             updated_at = NOW()
        FROM locked_open_leap
       WHERE a.id = locked_open_leap.id
      RETURNING a.id
    )
    SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
      INTO v_open_leap_ids, v_leap_app_count
      FROM updated_leap;
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    RAISE;
  END;

  WITH locked_pending_leap_mod AS (
    SELECT m.id
      FROM public.leap_application_modification_requests m
     WHERE m.student_id = v_student.id
       AND m.decision = 'PENDING'
     FOR UPDATE
  ), updated_leap_mod AS (
    UPDATE public.leap_application_modification_requests m
       SET mentor_id = v_mentor.id
      FROM locked_pending_leap_mod
     WHERE m.id = locked_pending_leap_mod.id
    RETURNING m.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_pending_leap_mod_ids, v_leap_mod_count
    FROM updated_leap_mod;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_actor.id,
    v_actor.identifier,
    'admin',
    'MENTOR_REASSIGNED',
    'profile',
    v_student.identifier,
    COALESCE(v_clean_reason, 'Mentor reassignment'),
    jsonb_build_object(
      'assigned_mentor_id', v_student.assigned_mentor_id,
      'assigned_mentor_code', v_student.assigned_mentor_code
    ),
    jsonb_build_object(
      'assigned_mentor_id', v_mentor.id,
      'assigned_mentor_code', COALESCE(v_mentor.mentor_code, v_mentor.identifier),
      'synced_open_workflows_count', v_wf_count,
      'synced_pending_requests_count', v_req_count,
      'synced_open_leap_apps_count', v_leap_app_count,
      'synced_pending_leap_mods_count', v_leap_mod_count,
      'synced_workflow_ids', v_open_wf_ids,
      'synced_request_ids', v_pending_req_ids,
      'synced_leap_application_ids', v_open_leap_ids,
      'synced_leap_mod_request_ids', v_pending_leap_mod_ids
    )
  );

  SELECT * INTO v_student FROM public.profiles WHERE id = p_student_id;

  RETURN jsonb_build_object(
    'user', to_jsonb(v_student),
    'synced_workflows', v_wf_count,
    'synced_requests', v_req_count,
    'synced_leap_applications', v_leap_app_count,
    'synced_leap_modification_requests', v_leap_mod_count
  );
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

  BEGIN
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
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    RAISE;
  END;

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

  BEGIN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    UPDATE public.leap_applications
       SET enrollment_decision = v_decision,
           reviewed_by = v_uid,
           reviewed_at = NOW(),
           mentor_remarks = v_remarks,
           updated_at = NOW()
     WHERE id = v_app.id
     RETURNING * INTO v_updated;
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('sgi.bypass_app_lock_rpc', 'false', true);
    RAISE;
  END;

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

-- Prioritize privileged Admin/service_role DELETE cleanup BEFORE window/student validation
CREATE OR REPLACE FUNCTION public.tg_enforce_leap_activity_deadline()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_row public.leap_activity_registrations;
  v_win public.leap_registration_windows;
  v_student public.profiles;
  v_status text;
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );

  -- Privileged Admin / service_role cleanup runs before window or profile checks so orphaned/legacy rows can be purged
  IF TG_OP = 'DELETE' AND (
    v_jwt_role = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin', 'service_role')
    OR public.current_sgi_role() = 'admin'
  ) THEN
    RETURN OLD;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_row := OLD;
  ELSE
    v_row := NEW;
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = v_row.window_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid LEAP activity registration window.';
  END IF;
  IF v_win.target_type <> 'ACTIVITY' THEN
    RAISE EXCEPTION 'Activity registration requires an ACTIVITY registration window.';
  END IF;
  IF NULLIF(TRIM(COALESCE(v_win.activity_id, '')), '') IS NOT NULL
     AND TRIM(v_win.activity_id) IS DISTINCT FROM TRIM(COALESCE(v_row.activity_id, '')) THEN
    RAISE EXCEPTION 'Activity ID (%) does not match registration window activity (%).', v_row.activity_id, v_win.activity_id;
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_row.student_id;
  IF NOT FOUND OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Student profile required for LEAP activity registration.';
  END IF;
  IF v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Active student profile required for LEAP activity registration.';
  END IF;
  IF UPPER(TRIM(COALESCE(v_win.batch_no, ''))) <> 'ALL'
     AND UPPER(TRIM(COALESCE(v_student.batch_no, ''))) IS DISTINCT FROM UPPER(TRIM(v_win.batch_no)) THEN
    RAISE EXCEPTION 'Activity window is not open for your batch (%).', COALESCE(v_student.batch_no, 'unknown');
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status IS DISTINCT FROM 'OPEN' THEN
    RAISE EXCEPTION 'Activity registration deadline enforcement: registration window is %.', COALESCE(v_status, 'CLOSED');
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. OD Proof Retention Constraint Validation, Trigger, RLS & Claim Release
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  -- Neutralize ONLY invalid/disallowed proof_url strings (never deleting rows or Storage files) before validating CHECK
  UPDATE public.od_requests
     SET proof_url = NULL
   WHERE proof_url IS NOT NULL
     AND (
       proof_url ~* '/academics(/|$)'
       OR proof_url ~* '(\.\.|%2e|%2f|%5c|\\|//)'
     );

  ALTER TABLE public.od_requests
    DROP CONSTRAINT IF EXISTS chk_od_requests_no_academics_or_traversal;

  ALTER TABLE public.od_requests
    ADD CONSTRAINT chk_od_requests_no_academics_or_traversal CHECK (
      proof_url IS NULL
      OR (
        proof_url !~* '/academics(/|$)'
        AND proof_url !~* '(\.\.|%2e|%2f|%5c|\\|//)'
      )
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.tg_validate_od_request_proof_url()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.proof_url IS NOT NULL THEN
    NEW.proof_url := TRIM(NEW.proof_url);
    IF NEW.proof_url = '' THEN
      NEW.proof_url := NULL;
    ELSIF NEW.proof_url ~* '/academics(/|$)'
          OR NEW.proof_url ~* '(\.\.|%2e|%2f|%5c|\\|//)'
          OR NEW.proof_url !~ ('^' || NEW.student_id::text || '/od/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$') THEN
      RAISE EXCEPTION 'Invalid OD proof storage path. Proof must belong to student OD folder (<student_id>/od/...).';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS od_requests_student_insert ON public.od_requests;
CREATE POLICY od_requests_student_insert ON public.od_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_sgi_role() = 'student'
    AND student_id = auth.uid()
    AND status = 'PENDING'
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
    AND mentor_remarks IS NULL
    AND retention_claimed_at IS NULL
    AND (
      proof_url IS NULL
      OR (
        proof_url !~* '/academics(/|$)'
        AND proof_url !~* '(\.\.|%2e|%2f|%5c|\\|//)'
        AND proof_url ~ ('^' || auth.uid()::text || '/od/[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*$')
      )
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.account_status = 'Active'
         AND UPPER(COALESCE(NULLIF(TRIM(p.roll_no), ''), p.identifier)) = UPPER(TRIM(od_requests.roll_no))
    )
  );

CREATE OR REPLACE FUNCTION public.release_od_proof_cleanup_claim(p_od_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;
  IF p_od_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.od_requests
     SET retention_claimed_at = NULL
   WHERE id = p_od_id;

  RETURN FOUND;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Atomic Support Submission Cooldown RPC (`service_role` only)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_support_request_with_cooldown(
  p_user_id uuid,
  p_student_name text,
  p_roll_number text,
  p_email text,
  p_category text,
  p_subject text,
  p_message text,
  p_attachment_path text DEFAULT NULL,
  p_attachment_name text DEFAULT NULL,
  p_cooldown_seconds integer DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_cooldown integer := LEAST(GREATEST(COALESCE(p_cooldown_seconds, 30), 1), 3600);
  v_now timestamptz := NOW();
  v_recent_exists boolean := FALSE;
  v_code text;
  v_inserted public.support_requests%ROWTYPE;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user_id is required.';
  END IF;

  -- Serialize concurrent submissions from the same authenticated student
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('SUPPORT_SUBMIT:' || p_user_id::text));

  SELECT EXISTS (
    SELECT 1
      FROM public.support_requests sr
     WHERE sr.user_id = p_user_id
       AND sr.created_at > v_now - make_interval(secs => v_cooldown)
  ) INTO v_recent_exists;

  IF v_recent_exists THEN
    RETURN jsonb_build_object('created', FALSE, 'reason', 'COOLDOWN_ACTIVE');
  END IF;

  v_code := public.next_support_request_code();

  INSERT INTO public.support_requests (
    request_code,
    user_id,
    student_name,
    roll_number,
    email,
    category,
    subject,
    message,
    attachment_path,
    attachment_name,
    status,
    email_delivery_status,
    created_at,
    updated_at
  ) VALUES (
    v_code,
    p_user_id,
    TRIM(COALESCE(p_student_name, '')),
    UPPER(TRIM(COALESCE(p_roll_number, ''))),
    LOWER(TRIM(COALESCE(p_email, ''))),
    p_category,
    TRIM(COALESCE(p_subject, '')),
    TRIM(COALESCE(p_message, '')),
    NULLIF(TRIM(COALESCE(p_attachment_path, '')), ''),
    NULLIF(TRIM(COALESCE(p_attachment_name, '')), ''),
    'Submitted',
    'PENDING',
    v_now,
    v_now
  )
  RETURNING * INTO v_inserted;

  RETURN jsonb_build_object(
    'created', TRUE,
    'request', jsonb_build_object(
      'id', v_inserted.id,
      'request_code', v_inserted.request_code,
      'user_id', v_inserted.user_id,
      'student_name', v_inserted.student_name,
      'roll_number', v_inserted.roll_number,
      'email', v_inserted.email,
      'subject', v_inserted.subject,
      'category', v_inserted.category,
      'message', v_inserted.message,
      'attachment_path', v_inserted.attachment_path,
      'attachment_name', v_inserted.attachment_name,
      'status', v_inserted.status,
      'admin_remarks', v_inserted.admin_remarks,
      'email_delivery_status', v_inserted.email_delivery_status,
      'created_at', v_inserted.created_at,
      'reviewed_by', v_inserted.reviewed_by,
      'reviewed_at', v_inserted.reviewed_at,
      'updated_at', v_inserted.updated_at
    )
  );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Announcements Empty-Element / Roll Fallback Parity + Storage Path Security
-- ----------------------------------------------------------------------------
DROP POLICY IF EXISTS announcements_select ON public.announcements;
CREATE POLICY announcements_select ON public.announcements
  FOR SELECT TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() IS NOT NULL
      AND author_id = auth.uid()
    )
    OR (
      public.current_sgi_role() IS NOT NULL
      AND status = 'PUBLISHED'
      AND (publish_at IS NULL OR publish_at <= NOW())
      AND (expires_at IS NULL OR expires_at >= NOW())
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = auth.uid()
           AND p.account_status = 'Active'
           AND (
             announcements.target_role = 'All'
             OR (announcements.target_role = 'Students' AND p.role = 'student')
             OR (announcements.target_role = 'Mentors' AND p.role = 'mentor')
             OR (announcements.target_role = 'Admins' AND p.role = 'admin')
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM unnest(announcements.recipient_rolls) AS r
                WHERE NULLIF(TRIM(r), '') IS NOT NULL
             )
             OR UPPER(COALESCE(NULLIF(TRIM(p.roll_no), ''), NULLIF(TRIM(p.identifier), ''), '')) = ANY (
               SELECT UPPER(TRIM(r)) FROM unnest(announcements.recipient_rolls) AS r
                WHERE NULLIF(TRIM(r), '') IS NOT NULL
             )
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM unnest(announcements.target_departments) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_departments) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.department, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_departments) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM unnest(announcements.target_batches) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_batches) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.batch_no, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_batches) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM unnest(announcements.target_years) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_years) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR LOWER(COALESCE(p.year_label, '')) = ANY (
               SELECT LOWER(TRIM(x)) FROM unnest(announcements.target_years) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
           )
           AND (
             NOT EXISTS (
               SELECT 1 FROM unnest(announcements.target_sections) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
             OR EXISTS (SELECT 1 FROM unnest(announcements.target_sections) AS x WHERE UPPER(TRIM(x)) = 'ALL')
             OR UPPER(COALESCE(p.section, '')) = ANY (
               SELECT UPPER(TRIM(x)) FROM unnest(announcements.target_sections) AS x
                WHERE NULLIF(TRIM(x), '') IS NOT NULL
             )
           )
      )
    )
  );

DROP POLICY IF EXISTS sgi_attachments_auth_write ON storage.objects;
CREATE POLICY sgi_attachments_auth_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-attachments'
    AND name !~* '(\.\.|%2e|%2f|%5c|\\|//)'
    AND name !~ '%'
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() IS NOT NULL
        AND (storage.foldername(name))[1] = auth.uid()::text
        AND LOWER(COALESCE((storage.foldername(name))[2], '')) <> 'academics'
        AND name !~* '/academics(/|$)'
      )
    )
  );

DROP POLICY IF EXISTS sgi_avatars_owner_write ON storage.objects;
CREATE POLICY sgi_avatars_owner_write ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sgi-avatars'
    AND name !~* '(\.\.|%2e|%2f|%5c|\\|//)'
    AND name !~ '%'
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
    AND name !~* '(\.\.|%2e|%2f|%5c|\\|//)'
    AND name !~ '%'
    AND public.current_sgi_role() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ----------------------------------------------------------------------------
-- 6. Explicit Privilege Hardening for Migration 0019 Functions
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.claim_cron_job_lease(text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_cron_job_lease(text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.release_cron_job_lease(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_cron_job_lease(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.release_od_proof_cleanup_claim(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_od_proof_cleanup_claim(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.submit_support_request_with_cooldown(uuid, text, text, text, text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_support_request_with_cooldown(uuid, text, text, text, text, text, text, text, text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_system_setting(text, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_system_setting(text, text, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_publish_sgi_rule_version(integer, integer, integer, integer, numeric, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_publish_sgi_rule_version(integer, integer, integer, integer, numeric, numeric, text) TO authenticated;

REVOKE ALL ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_leap_application(uuid, text, uuid, text, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION public.admin_reassign_student_mentor(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_reassign_student_mentor(uuid, uuid, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.decide_leap_modification(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_modification(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.decide_leap_enrollment(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_leap_enrollment(uuid, text, text) TO authenticated;
