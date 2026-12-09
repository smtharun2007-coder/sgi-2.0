-- ============================================================================
-- SGI 2.0 — 0009: Foundation Governance, Student Self-Registration,
--                  Academics, Sequential Semester Workflow & RLS Hardening
-- Depends on 202612060001–202612060008 (does NOT modify any applied migration).
--
-- Scope Boundaries:
--   - Included: post-0008 `resolve_login_email` cutover revoke, signup gate
--     setting, extended `profiles` schema + SECURITY INVOKER protection trigger,
--     upgraded `resolve_login_profile_for_broker`, student registration &
--     resubmission tables/RPCs, mentor/admin approval & GoTrue unban tracking,
--     independent Semester 1..8 registration & workflow, subject CAT1-3 /
--     Final CA / Grade S..WC + legacy 'O' preservation, SGI calculation &
--     approval RPCs, owner storage DELETE policies, and least-privilege grants.
--   - Excluded (deferred to module migrations): Attendance, OD, SAP, Coding
--     Profiles, LEAP, Calendar, and standalone Projects/Daily Activity Tracker.
-- ============================================================================

-- ============================================================================
-- 1. Post-0008 Cutover Cleanup & Institutional Signup Setting
-- ============================================================================
REVOKE ALL ON FUNCTION public.resolve_login_email(text)
  FROM PUBLIC, anon, authenticated, service_role;

INSERT INTO public.system_settings (setting_key, category, setting_value, updated_by)
VALUES (
  'institutional_governance',
  'governance',
  jsonb_build_object(
    'allowStudentSignup', false,
    'requireMentorApprovalForRegistration', true,
    'requireTurnstileForRegistration', true
  ),
  'migration_0009'
)
ON CONFLICT (setting_key) DO UPDATE
SET setting_value = CASE
  WHEN public.system_settings.setting_value ? 'allowStudentSignup'
    THEN public.system_settings.setting_value
  ELSE public.system_settings.setting_value || jsonb_build_object('allowStudentSignup', false)
END;

-- ============================================================================
-- 2. Profiles Schema Extensions, Audit Actor Check & SECURITY INVOKER Trigger
-- ============================================================================
ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_account_status_check;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS chk_profiles_account_status;

ALTER TABLE public.profiles
  ADD CONSTRAINT chk_profiles_account_status
  CHECK (account_status IN ('Pending', 'Active', 'Inactive', 'Suspended'));

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS dob date,
  ADD COLUMN IF NOT EXISTS father_name text,
  ADD COLUMN IF NOT EXISTS mother_name text,
  ADD COLUMN IF NOT EXISTS programme text,
  ADD COLUMN IF NOT EXISTS academic_years text,
  ADD COLUMN IF NOT EXISTS class_section text,
  ADD COLUMN IF NOT EXISTS signature_path text;

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS audit_logs_actor_role_check;

ALTER TABLE public.audit_logs
  DROP CONSTRAINT IF EXISTS chk_audit_logs_actor_role;

ALTER TABLE public.audit_logs
  ADD CONSTRAINT chk_audit_logs_actor_role
  CHECK (actor_role IN ('student', 'mentor', 'admin', 'system'));

-- SECURITY INVOKER Trigger Function:
-- Deliberately SECURITY INVOKER (never SECURITY DEFINER!) so direct client REST
-- calls run as `authenticated` and cannot elevate `current_user` to `postgres`.
-- Combined with audited 0001-0009 SECURITY DEFINER inventory (no client-callable
-- SECURITY DEFINER RPC in 0001-0008 updates `public.profiles`; 0009 RPCs updating
-- `public.profiles` are locked to `service_role` or verified Active Admin).
CREATE OR REPLACE FUNCTION public.tg_protect_profile_privilege_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_active_role text;
BEGIN
  IF NEW.signature_path IS NOT NULL THEN
    IF NEW.signature_path LIKE '%..%'
       OR NEW.signature_path !~ ('^' || NEW.id::text || '/signatures/[A-Za-z0-9._/-]+$') THEN
      RAISE EXCEPTION 'Invalid signature_path location for profile %.', NEW.id;
    END IF;
  END IF;

  -- Trusted backend roles (Edge Functions via service_role or owner maintenance)
  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  -- Active Admin verified against authoritative active profile status
  v_active_role := public.current_active_sgi_role();
  IF COALESCE(v_active_role, '') = 'admin' THEN
    RETURN NEW;
  END IF;

  -- Any other authenticated session (student, assigned mentor, unassigned mentor,
  -- or inactive/suspended account) cannot mutate privileged or identity columns.
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.identifier IS DISTINCT FROM OLD.identifier
     OR NEW.roll_no IS DISTINCT FROM OLD.roll_no
     OR NEW.reg_no IS DISTINCT FROM OLD.reg_no
     OR NEW.mentor_code IS DISTINCT FROM OLD.mentor_code
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.department IS DISTINCT FROM OLD.department
     OR NEW.year_label IS DISTINCT FROM OLD.year_label
     OR NEW.section IS DISTINCT FROM OLD.section
     OR NEW.batch_no IS DISTINCT FROM OLD.batch_no
     OR NEW.current_semester IS DISTINCT FROM OLD.current_semester
     OR NEW.assigned_mentor_id IS DISTINCT FROM OLD.assigned_mentor_id
     OR NEW.assigned_mentor_code IS DISTINCT FROM OLD.assigned_mentor_code
     OR NEW.account_status IS DISTINCT FROM OLD.account_status
     OR NEW.dob IS DISTINCT FROM OLD.dob
     OR NEW.father_name IS DISTINCT FROM OLD.father_name
     OR NEW.mother_name IS DISTINCT FROM OLD.mother_name
     OR NEW.programme IS DISTINCT FROM OLD.programme
     OR NEW.academic_years IS DISTINCT FROM OLD.academic_years
     OR NEW.class_section IS DISTINCT FROM OLD.class_section
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected profile identity, role, status, or mentor columns cannot be modified directly.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_privilege_columns ON public.profiles;
CREATE TRIGGER trg_protect_profile_privilege_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_protect_profile_privilege_columns();

-- ============================================================================
-- 3. Storage Owner DELETE Cleanup Policies (Existing Buckets Only)
-- ============================================================================
DROP POLICY IF EXISTS sgi_avatars_owner_delete ON storage.objects;
CREATE POLICY sgi_avatars_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'sgi-avatars'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS sgi_attachments_owner_delete ON storage.objects;
CREATE POLICY sgi_attachments_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'sgi-attachments'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ============================================================================
-- 4. Student Self-Registration & Resubmission Tables + Hardened RPCs
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_registration_applications (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id          uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  profile_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  roll_no               text NOT NULL,
  reg_no                text NOT NULL,
  name                  text NOT NULL,
  email                 text NOT NULL,
  phone                 text NOT NULL DEFAULT '',
  dob                   date,
  father_name           text,
  mother_name           text,
  programme             text NOT NULL,
  department            text NOT NULL,
  academic_years        text NOT NULL,
  year_label            text NOT NULL,
  batch_no              text NOT NULL,
  section               text NOT NULL DEFAULT 'A',
  current_semester      integer NOT NULL DEFAULT 1 CHECK (current_semester BETWEEN 1 AND 8),
  assigned_mentor_id    uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_mentor_code  text,
  status                text NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  rejection_reason      text,
  reviewed_by_id        uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_by_role      text CHECK (reviewed_by_role IS NULL OR reviewed_by_role IN ('mentor', 'admin')),
  reviewed_at           timestamptz,
  auth_activation_state text NOT NULL DEFAULT 'PENDING_UNBAN'
                          CHECK (auth_activation_state IN ('PENDING_UNBAN', 'UNBANNED', 'FAILED_UNBAN')),
  auth_activation_error text,
  auth_activated_at     timestamptz,
  prior_application_id  uuid REFERENCES public.student_registration_applications(id) ON DELETE SET NULL,
  attempt_number        integer NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  submitted_at          timestamptz NOT NULL DEFAULT NOW(),
  created_at            timestamptz NOT NULL DEFAULT NOW(),
  updated_at            timestamptz NOT NULL DEFAULT NOW()
);

-- Preserve full REJECTED history while forbidding duplicate active/pending applications
CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_app_active_auth_user
  ON public.student_registration_applications (auth_user_id)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_app_active_profile
  ON public.student_registration_applications (profile_id)
  WHERE status IN ('PENDING', 'APPROVED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_app_active_roll
  ON public.student_registration_applications (UPPER(roll_no))
  WHERE status IN ('PENDING', 'APPROVED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_app_active_reg
  ON public.student_registration_applications (UPPER(reg_no))
  WHERE status IN ('PENDING', 'APPROVED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_app_active_email
  ON public.student_registration_applications (LOWER(email))
  WHERE status IN ('PENDING', 'APPROVED');

CREATE INDEX IF NOT EXISTS idx_stu_reg_app_mentor_status
  ON public.student_registration_applications (assigned_mentor_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stu_reg_app_status_lookup
  ON public.student_registration_applications (UPPER(roll_no), LOWER(email), dob, attempt_number DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.student_registration_audit_logs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES public.student_registration_applications(id) ON DELETE CASCADE,
  event_type     text NOT NULL CHECK (
                   event_type IN (
                     'SUBMITTED',
                     'RESUBMITTED',
                     'MENTOR_ASSIGNED',
                     'APPROVED_PENDING_UNBAN',
                     'AUTH_ACTIVATED',
                     'AUTH_ACTIVATION_FAILED',
                     'REJECTED'
                   )
                 ),
  actor_id       uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role     text NOT NULL CHECK (actor_role IN ('student', 'mentor', 'admin', 'system')),
  reason         text,
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_stu_reg_audit_auth_activated
  ON public.student_registration_audit_logs (application_id)
  WHERE event_type = 'AUTH_ACTIVATED';

CREATE INDEX IF NOT EXISTS idx_stu_reg_audit_app_time
  ON public.student_registration_audit_logs (application_id, created_at DESC);

-- Upgrade broker profile resolution so `auth-login` can verify BOTH
-- `account_status = 'Active'` AND `registration_activation_state` in a single atomic lookup.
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
  v_profile public.profiles%ROWTYPE;
  v_reg_status text := NULL;
  v_reg_activation_state text := NULL;
BEGIN
  IF v_clean = '' THEN
    RETURN jsonb_build_object('match_count', 0);
  END IF;

  IF POSITION('%' IN v_clean) > 0 OR POSITION(CHR(0) IN v_clean) > 0 THEN
    RETURN jsonb_build_object('match_count', 0);
  END IF;

  SELECT COUNT(*)::integer
    INTO v_count
    FROM public.profiles
   WHERE LOWER(identifier) = v_clean
      OR LOWER(COALESCE(roll_no, '')) = v_clean
      OR LOWER(COALESCE(reg_no, '')) = v_clean
      OR LOWER(COALESCE(mentor_code, '')) = v_clean
      OR LOWER(email) = v_clean;

  IF v_count <> 1 THEN
    RETURN jsonb_build_object('match_count', v_count);
  END IF;

  SELECT *
    INTO v_profile
    FROM public.profiles
   WHERE LOWER(identifier) = v_clean
      OR LOWER(COALESCE(roll_no, '')) = v_clean
      OR LOWER(COALESCE(reg_no, '')) = v_clean
      OR LOWER(COALESCE(mentor_code, '')) = v_clean
      OR LOWER(email) = v_clean
   LIMIT 1;

  SELECT a.status, a.auth_activation_state
    INTO v_reg_status, v_reg_activation_state
    FROM public.student_registration_applications a
   WHERE a.profile_id = v_profile.id
   ORDER BY a.attempt_number DESC, a.created_at DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'match_count', 1,
    'profile', jsonb_build_object(
      'id', v_profile.id,
      'role', v_profile.role,
      'identifier', v_profile.identifier,
      'roll_no', v_profile.roll_no,
      'reg_no', v_profile.reg_no,
      'mentor_code', v_profile.mentor_code,
      'name', v_profile.name,
      'email', v_profile.email,
      'phone', v_profile.phone,
      'department', v_profile.department,
      'year_label', v_profile.year_label,
      'section', v_profile.section,
      'batch_no', v_profile.batch_no,
      'current_semester', v_profile.current_semester,
      'assigned_mentor_id', v_profile.assigned_mentor_id,
      'assigned_mentor_code', v_profile.assigned_mentor_code,
      'account_status', v_profile.account_status,
      'avatar_url', v_profile.avatar_url,
      'profile_completed', v_profile.profile_completed,
      'registration_status', v_reg_status,
      'registration_activation_state', v_reg_activation_state
    )
  );
END;
$$;

-- Match all four cohort dimensions (department, batch_no, year_label, section) cleanly
CREATE OR REPLACE FUNCTION public.resolve_batch_mentor_for_registration(
  p_department text,
  p_batch_no text,
  p_year_label text,
  p_section text
)
RETURNS TABLE(mentor_id uuid, mentor_code text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_dept text := UPPER(TRIM(COALESCE(p_department, '')));
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_year text := UPPER(TRIM(COALESCE(p_year_label, '')));
  v_sec text := UPPER(TRIM(COALESCE(p_section, '')));
  v_match_count integer := 0;
BEGIN
  IF v_dept = '' OR v_batch = '' OR v_year = '' OR v_sec = '' THEN
    RETURN;
  END IF;

  SELECT COUNT(DISTINCT m.id)::integer
    INTO v_match_count
    FROM public.batches b
    JOIN public.profiles m
      ON m.mentor_code = b.assigned_mentor_code
     AND m.role = 'mentor'
     AND m.account_status = 'Active'
   WHERE b.status = 'ACTIVE'
     AND UPPER(TRIM(b.department)) = v_dept
     AND UPPER(TRIM(b.batch_no)) = v_batch
     AND UPPER(TRIM(b.year_label)) = v_year
     AND UPPER(TRIM(b.section)) = v_sec;

  -- Fail closed on missing or ambiguous cohort mentor mapping; Admin resolves explicitly
  IF v_match_count <> 1 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT m.id, m.mentor_code
    FROM public.batches b
    JOIN public.profiles m
      ON m.mentor_code = b.assigned_mentor_code
     AND m.role = 'mentor'
     AND m.account_status = 'Active'
   WHERE b.status = 'ACTIVE'
     AND UPPER(TRIM(b.department)) = v_dept
     AND UPPER(TRIM(b.batch_no)) = v_batch
     AND UPPER(TRIM(b.year_label)) = v_year
     AND UPPER(TRIM(b.section)) = v_sec
   LIMIT 1;
END;
$$;

-- Service-role helper invoked by student-register before Auth user creation
CREATE OR REPLACE FUNCTION public.lookup_rejected_registration_for_resubmit(
  p_roll_no text,
  p_reg_no text,
  p_email text,
  p_dob date
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_roll text := UPPER(TRIM(COALESCE(p_roll_no, '')));
  v_reg text := UPPER(TRIM(COALESCE(p_reg_no, '')));
  v_email text := LOWER(TRIM(COALESCE(p_email, '')));
  v_conflicting_profiles integer := 0;
  v_active_apps integer := 0;
  v_existing_profile public.profiles%ROWTYPE;
  v_prior_app public.student_registration_applications%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Forbidden: lookup_rejected_registration_for_resubmit is service_role only.';
  END IF;

  IF v_roll = '' OR v_reg = '' OR v_email = '' OR p_dob IS NULL THEN
    RETURN jsonb_build_object('mode', 'INVALID_INPUT');
  END IF;

  SELECT COUNT(*)::integer
    INTO v_conflicting_profiles
    FROM public.profiles p
   WHERE UPPER(COALESCE(p.roll_no, '')) = v_roll
      OR UPPER(COALESCE(p.reg_no, '')) = v_reg
      OR LOWER(p.email) = v_email
      OR UPPER(p.identifier) = v_roll;

  IF v_conflicting_profiles = 0 THEN
    RETURN jsonb_build_object('mode', 'NEW');
  END IF;

  IF v_conflicting_profiles > 1 THEN
    RETURN jsonb_build_object(
      'mode', 'IDENTITY_MISMATCH_REQUIRES_ADMIN',
      'error', 'Provided registration details conflict across multiple existing institutional records. Please contact Admin.'
    );
  END IF;

  SELECT *
    INTO v_existing_profile
    FROM public.profiles p
   WHERE UPPER(COALESCE(p.roll_no, '')) = v_roll
      OR UPPER(COALESCE(p.reg_no, '')) = v_reg
      OR LOWER(p.email) = v_email
      OR UPPER(p.identifier) = v_roll
   LIMIT 1;

  IF v_existing_profile.role <> 'student'
     OR v_existing_profile.account_status IN ('Active', 'Suspended') THEN
    RETURN jsonb_build_object(
      'mode', 'CONFLICT',
      'error', 'An institutional account with these details already exists or is unavailable for self-registration.'
    );
  END IF;

  SELECT COUNT(*)::integer
    INTO v_active_apps
    FROM public.student_registration_applications a
   WHERE a.profile_id = v_existing_profile.id
     AND a.status IN ('PENDING', 'APPROVED');

  IF v_active_apps > 0 THEN
    RETURN jsonb_build_object(
      'mode', 'ALREADY_PENDING_OR_APPROVED',
      'error', 'An active or pending registration application already exists for these credentials.'
    );
  END IF;

  SELECT *
    INTO v_prior_app
    FROM public.student_registration_applications a
   WHERE a.profile_id = v_existing_profile.id
     AND a.status = 'REJECTED'
   ORDER BY a.attempt_number DESC, a.created_at DESC
   LIMIT 1;

  IF v_prior_app.id IS NULL THEN
    RETURN jsonb_build_object(
      'mode', 'CONFLICT',
      'error', 'Account record requires Admin assistance before registration can proceed.'
    );
  END IF;

  -- Protected identity tuple must match exactly; identity corrections require Admin control
  IF UPPER(COALESCE(v_existing_profile.roll_no, '')) <> v_roll
     OR UPPER(COALESCE(v_existing_profile.reg_no, '')) <> v_reg
     OR LOWER(v_existing_profile.email) <> v_email
     OR v_existing_profile.dob IS DISTINCT FROM p_dob THEN
    RETURN jsonb_build_object(
      'mode', 'IDENTITY_MISMATCH_REQUIRES_ADMIN',
      'error', 'Protected identity details (Roll No, Reg No, Email, DOB) do not match the rejected application. Contact Admin for correction.'
    );
  END IF;

  RETURN jsonb_build_object(
    'mode', 'RESUBMIT',
    'auth_user_id', v_existing_profile.id,
    'prior_application_id', v_prior_app.id,
    'next_attempt_number', v_prior_app.attempt_number + 1
  );
END;
$$;

-- Internal fail-closed notification wrapper enforcing Migration 0006 payload
-- contract (`message_plain` + `recipient_role` + `dedupe_key`) and failing
-- loudly if a new notification insert drops 0 rows unexpectedly.
CREATE OR REPLACE FUNCTION public.emit_workflow_notification(
  p_recipient_id uuid,
  p_recipient_role text,
  p_notification_type text,
  p_related_record_id text,
  p_dedupe_key text,
  p_title text,
  p_message_plain text,
  p_category text,
  p_target_path text DEFAULT '/notifications'
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text := LOWER(TRIM(COALESCE(p_recipient_role, '')));
  v_title text := TRIM(COALESCE(p_title, ''));
  v_msg text := TRIM(COALESCE(p_message_plain, ''));
  v_cat text := TRIM(COALESCE(p_category, ''));
  v_dedupe text := NULLIF(TRIM(COALESCE(p_dedupe_key, '')), '');
  v_inserted integer := 0;
  v_exists boolean := FALSE;
BEGIN
  IF p_recipient_id IS NULL THEN
    RAISE EXCEPTION 'Notification recipient_id is required.';
  END IF;

  IF v_role NOT IN ('student', 'mentor', 'admin', 'all') THEN
    RAISE EXCEPTION 'Invalid notification recipient_role: %.', v_role;
  END IF;

  IF v_title = '' OR v_msg = '' OR v_cat = '' OR v_dedupe IS NULL THEN
    RAISE EXCEPTION 'Notification title, message_plain, category, and dedupe_key are required.';
  END IF;

  SELECT public.insert_deduped_notifications(
    jsonb_build_array(
      jsonb_build_object(
        'recipient_id', p_recipient_id,
        'recipient_role', v_role,
        'notification_type', COALESCE(NULLIF(TRIM(COALESCE(p_notification_type, '')), ''), 'Announcement'),
        'related_record_id', NULLIF(TRIM(COALESCE(p_related_record_id, '')), ''),
        'dedupe_key', v_dedupe,
        'delivery_status', 'DELIVERED',
        'title', v_title,
        'message_plain', v_msg,
        'category', v_cat,
        'target_path', COALESCE(NULLIF(TRIM(COALESCE(p_target_path, '')), ''), '/notifications')
      )
    )
  ) INTO v_inserted;

  IF COALESCE(v_inserted, 0) < 1 THEN
    SELECT EXISTS (
      SELECT 1
        FROM public.notifications n
       WHERE n.recipient_id = p_recipient_id
         AND n.dedupe_key = v_dedupe
    ) INTO v_exists;

    IF NOT v_exists THEN
      RAISE EXCEPTION 'Notification delivery failed for recipient % (dedupe_key %).', p_recipient_id, v_dedupe;
    END IF;
  END IF;

  RETURN COALESCE(v_inserted, 0);
END;
$$;

-- Atomic creation or verified resubmission of student registration records (preserves REJECTED rows)
CREATE OR REPLACE FUNCTION public.submit_or_resubmit_student_registration_record(
  p_auth_user_id uuid,
  p_roll_no text,
  p_reg_no text,
  p_name text,
  p_email text,
  p_phone text,
  p_dob date,
  p_father_name text,
  p_mother_name text,
  p_programme text,
  p_department text,
  p_academic_years text,
  p_year_label text,
  p_batch_no text,
  p_section text,
  p_current_semester integer DEFAULT 1,
  p_prior_application_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_roll text := UPPER(TRIM(COALESCE(p_roll_no, '')));
  v_reg text := UPPER(TRIM(COALESCE(p_reg_no, '')));
  v_email text := LOWER(TRIM(COALESCE(p_email, '')));
  v_name text := TRIM(COALESCE(p_name, ''));
  v_phone text := TRIM(COALESCE(p_phone, ''));
  v_father text := NULLIF(TRIM(COALESCE(p_father_name, '')), '');
  v_mother text := NULLIF(TRIM(COALESCE(p_mother_name, '')), '');
  v_programme text := TRIM(COALESCE(p_programme, ''));
  v_dept text := TRIM(COALESCE(p_department, ''));
  v_acad_years text := TRIM(COALESCE(p_academic_years, ''));
  v_year_label text := TRIM(COALESCE(p_year_label, ''));
  v_batch_no text := TRIM(COALESCE(p_batch_no, ''));
  v_section text := COALESCE(NULLIF(TRIM(COALESCE(p_section, '')), ''), 'A');
  v_mentor_id uuid := NULL;
  v_mentor_code text := NULL;
  v_prior public.student_registration_applications%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_new_app_id uuid;
  v_attempt integer := 1;
  v_event text := 'SUBMITTED';
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Forbidden: submit_or_resubmit_student_registration_record is service_role only.';
  END IF;

  IF p_auth_user_id IS NULL OR v_roll = '' OR v_reg = '' OR v_email = '' OR v_name = '' OR p_dob IS NULL
     OR v_programme = '' OR v_dept = '' OR v_acad_years = '' OR v_year_label = '' OR v_batch_no = '' THEN
    RAISE EXCEPTION 'Missing mandatory registration fields.';
  END IF;

  IF p_current_semester < 1 OR p_current_semester > 8 THEN
    RAISE EXCEPTION 'Semester must be between 1 and 8.';
  END IF;

  SELECT m.mentor_id, m.mentor_code
    INTO v_mentor_id, v_mentor_code
    FROM public.resolve_batch_mentor_for_registration(v_dept, v_batch_no, v_year_label, v_section) m;

  IF p_prior_application_id IS NULL THEN
    -- Fresh application: fail if any profile already collides
    IF EXISTS (
      SELECT 1
        FROM public.profiles p
       WHERE p.id = p_auth_user_id
          OR UPPER(COALESCE(p.roll_no, '')) = v_roll
          OR UPPER(COALESCE(p.reg_no, '')) = v_reg
          OR LOWER(p.email) = v_email
          OR UPPER(p.identifier) = v_roll
    ) THEN
      RAISE EXCEPTION 'Registration conflict: matching institutional profile already exists.';
    END IF;

    INSERT INTO public.profiles (
      id, role, identifier, roll_no, reg_no, name, email, phone,
      department, year_label, section, batch_no, current_semester,
      assigned_mentor_id, assigned_mentor_code, account_status,
      profile_completed, dob, father_name, mother_name, programme,
      academic_years, class_section
    ) VALUES (
      p_auth_user_id, 'student', v_roll, v_roll, v_reg, v_name, v_email, v_phone,
      v_dept, v_year_label, v_section, v_batch_no, p_current_semester,
      v_mentor_id, v_mentor_code, 'Pending',
      FALSE, p_dob, v_father, v_mother, v_programme,
      v_acad_years, v_section
    );
  ELSE
    -- Resubmission: lock prior REJECTED application + existing disabled profile
    SELECT *
      INTO v_prior
      FROM public.student_registration_applications
     WHERE id = p_prior_application_id
     FOR UPDATE;

    IF v_prior.id IS NULL OR v_prior.status <> 'REJECTED' THEN
      RAISE EXCEPTION 'Only previously rejected applications can be resubmitted.';
    END IF;

    SELECT *
      INTO v_profile
      FROM public.profiles
     WHERE id = v_prior.profile_id
     FOR UPDATE;

    IF v_profile.id IS NULL OR v_profile.id <> p_auth_user_id OR v_profile.role <> 'student' THEN
      RAISE EXCEPTION 'Resubmission profile ownership verification failed.';
    END IF;

    IF v_profile.account_status NOT IN ('Inactive', 'Pending') THEN
      RAISE EXCEPTION 'Account status (%) is not eligible for registration resubmission.', v_profile.account_status;
    END IF;

    IF UPPER(COALESCE(v_profile.roll_no, '')) <> v_roll
       OR UPPER(COALESCE(v_profile.reg_no, '')) <> v_reg
       OR LOWER(v_profile.email) <> v_email
       OR v_profile.dob IS DISTINCT FROM p_dob THEN
      RAISE EXCEPTION 'Protected identity changes require Admin intervention during registration resubmission.';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.student_registration_applications a
       WHERE a.profile_id = v_profile.id
         AND a.status IN ('PENDING', 'APPROVED')
    ) THEN
      RAISE EXCEPTION 'An active or pending application already exists for this student.';
    END IF;

    v_attempt := v_prior.attempt_number + 1;
    v_event := 'RESUBMITTED';

    -- Preserve protected identity columns while updating reviewable non-identity cohort fields
    UPDATE public.profiles
       SET name = v_name,
           phone = v_phone,
           father_name = COALESCE(v_father, father_name),
           mother_name = COALESCE(v_mother, mother_name),
           programme = v_programme,
           department = v_dept,
           academic_years = v_acad_years,
           year_label = v_year_label,
           batch_no = v_batch_no,
           section = v_section,
           class_section = v_section,
           current_semester = p_current_semester,
           assigned_mentor_id = v_mentor_id,
           assigned_mentor_code = v_mentor_code,
           account_status = 'Pending',
           updated_at = NOW()
     WHERE id = v_profile.id;
  END IF;

  INSERT INTO public.student_registration_applications (
    auth_user_id, profile_id, roll_no, reg_no, name, email, phone, dob,
    father_name, mother_name, programme, department, academic_years,
    year_label, batch_no, section, current_semester,
    assigned_mentor_id, assigned_mentor_code, status,
    auth_activation_state, prior_application_id, attempt_number
  ) VALUES (
    p_auth_user_id, p_auth_user_id, v_roll, v_reg, v_name, v_email, v_phone, p_dob,
    v_father, v_mother, v_programme, v_dept, v_acad_years,
    v_year_label, v_batch_no, v_section, p_current_semester,
    v_mentor_id, v_mentor_code, 'PENDING',
    'PENDING_UNBAN', p_prior_application_id, v_attempt
  )
  RETURNING id INTO v_new_app_id;

  INSERT INTO public.student_registration_audit_logs (
    application_id, event_type, actor_id, actor_role, reason, metadata
  ) VALUES (
    v_new_app_id,
    v_event,
    p_auth_user_id,
    'student',
    CASE WHEN v_event = 'RESUBMITTED' THEN 'Student resubmitted after rejection' ELSE 'Student submitted self-registration' END,
    jsonb_build_object(
      'attempt_number', v_attempt,
      'prior_application_id', p_prior_application_id,
      'mentor_assigned', v_mentor_id IS NOT NULL
    )
  );

  IF v_mentor_id IS NOT NULL THEN
    PERFORM public.emit_workflow_notification(
      v_mentor_id,
      'mentor',
      'REGISTRATION',
      v_new_app_id::text,
      'stu-reg-pending:' || v_new_app_id::text,
      'New Student Registration Pending',
      v_name || ' (' || v_roll || ') submitted registration attempt #' || v_attempt::text || '.',
      'REGISTRATION',
      '/mentor/approvals'
    );
  END IF;

  RETURN jsonb_build_object(
    'application_id', v_new_app_id,
    'attempt_number', v_attempt,
    'assigned_mentor_id', v_mentor_id,
    'assigned_mentor_code', v_mentor_code,
    'status', 'PENDING'
  );
END;
$$;

-- Active Admin assigns/reassigns mentor when cohort mapping was missing/ambiguous
CREATE OR REPLACE FUNCTION public.admin_assign_registration_mentor(
  p_application_id uuid,
  p_mentor_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller_role text;
  v_caller_status text;
  v_app public.student_registration_applications%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT role, account_status
    INTO v_caller_role, v_caller_status
    FROM public.profiles
   WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'admin' OR v_caller_status IS DISTINCT FROM 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active Admin privileges required.';
  END IF;

  SELECT *
    INTO v_app
    FROM public.student_registration_applications
   WHERE id = p_application_id
   FOR UPDATE;

  IF v_app.id IS NULL THEN
    RAISE EXCEPTION 'Registration application not found.';
  END IF;

  IF v_app.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Mentor can only be assigned while application status is PENDING.';
  END IF;

  SELECT *
    INTO v_mentor
    FROM public.profiles
   WHERE id = p_mentor_id
     AND role = 'mentor'
     AND account_status = 'Active';

  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Target mentor must be an Active mentor account.';
  END IF;

  UPDATE public.student_registration_applications
     SET assigned_mentor_id = v_mentor.id,
         assigned_mentor_code = v_mentor.mentor_code,
         updated_at = NOW()
   WHERE id = v_app.id;

  UPDATE public.profiles
     SET assigned_mentor_id = v_mentor.id,
         assigned_mentor_code = v_mentor.mentor_code,
         updated_at = NOW()
   WHERE id = v_app.profile_id;

  INSERT INTO public.student_registration_audit_logs (
    application_id, event_type, actor_id, actor_role, reason, metadata
  ) VALUES (
    v_app.id,
    'MENTOR_ASSIGNED',
    auth.uid(),
    'admin',
    NULLIF(TRIM(COALESCE(p_reason, '')), ''),
    jsonb_build_object('assigned_mentor_id', v_mentor.id, 'assigned_mentor_code', v_mentor.mentor_code)
  );

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    auth.uid(), auth.uid()::text, 'admin', 'ASSIGN_REGISTRATION_MENTOR', 'REGISTRATION', v_app.id::text,
    COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Admin assigned registration mentor'),
    jsonb_build_object('assigned_mentor_id', v_mentor.id, 'assigned_mentor_code', v_mentor.mentor_code)
  );

  PERFORM public.emit_workflow_notification(
    v_mentor.id,
    'mentor',
    'REGISTRATION',
    v_app.id::text,
    'stu-reg-assigned:' || v_app.id::text || ':' || v_mentor.id::text,
    'Student Registration Assigned',
    'Student registration for ' || v_app.name || ' (' || v_app.roll_no || ') was assigned to you for review.',
    'REGISTRATION',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'application_id', v_app.id,
    'assigned_mentor_id', v_mentor.id,
    'assigned_mentor_code', v_mentor.mentor_code
  );
END;
$$;

-- Phase 1 of Registration Approval/Rejection (Service-Role Only, Locking & Idempotent):
-- Leaves `profiles.account_status = 'Pending'` on APPROVE until GoTrue unban succeeds!
CREATE OR REPLACE FUNCTION public.decide_student_registration_application(
  p_application_id uuid,
  p_actor_id uuid,
  p_decision text,
  p_rejection_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_reason text := TRIM(COALESCE(p_rejection_reason, ''));
  v_actor public.profiles%ROWTYPE;
  v_app public.student_registration_applications%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Forbidden: decide_student_registration_application is service_role only.';
  END IF;

  IF v_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'Decision must be APPROVE or REJECT.';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles
   WHERE id = p_actor_id;

  IF v_actor.id IS NULL OR v_actor.account_status IS DISTINCT FROM 'Active'
     OR v_actor.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required to review registration.';
  END IF;

  SELECT *
    INTO v_app
    FROM public.student_registration_applications
   WHERE id = p_application_id
   FOR UPDATE;

  IF v_app.id IS NULL THEN
    RAISE EXCEPTION 'Student registration application not found.';
  END IF;

  IF v_actor.role = 'mentor' AND v_app.assigned_mentor_id IS DISTINCT FROM v_actor.id THEN
    RAISE EXCEPTION 'Forbidden: Mentors may only review applications assigned to them.';
  END IF;

  -- Idempotent retry support for APPROVED applications awaiting GoTrue unban
  IF v_app.status = 'APPROVED' THEN
    IF v_decision = 'REJECT' THEN
      RAISE EXCEPTION 'Application has already been approved and cannot be rejected.';
    END IF;
    RETURN jsonb_build_object(
      'application_id', v_app.id,
      'auth_user_id', v_app.auth_user_id,
      'profile_id', v_app.profile_id,
      'status', v_app.status,
      'auth_activation_state', v_app.auth_activation_state,
      'already_decided', true,
      'needs_unban', (v_app.auth_activation_state <> 'UNBANNED')
    );
  END IF;

  IF v_app.status = 'REJECTED' THEN
    RAISE EXCEPTION 'Application has already been rejected. Student must submit a new application.';
  END IF;

  IF v_decision = 'REJECT' THEN
    IF LENGTH(v_reason) < 5 THEN
      RAISE EXCEPTION 'Rejection reason must be at least 5 characters.';
    END IF;

    UPDATE public.student_registration_applications
       SET status = 'REJECTED',
           rejection_reason = v_reason,
           reviewed_by_id = v_actor.id,
           reviewed_by_role = v_actor.role,
           reviewed_at = NOW(),
           updated_at = NOW()
     WHERE id = v_app.id;

    UPDATE public.profiles
       SET account_status = 'Inactive',
           updated_at = NOW()
     WHERE id = v_app.profile_id;

    INSERT INTO public.student_registration_audit_logs (
      application_id, event_type, actor_id, actor_role, reason
    ) VALUES (
      v_app.id, 'REJECTED', v_actor.id, v_actor.role, v_reason
    );

    INSERT INTO public.audit_logs (
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason
    ) VALUES (
      v_actor.id, COALESCE(v_actor.mentor_code, v_actor.identifier), v_actor.role,
      'REJECT_STUDENT_REGISTRATION', 'REGISTRATION', v_app.id::text, v_reason
    );

    PERFORM public.emit_workflow_notification(
      v_app.profile_id,
      'student',
      'REGISTRATION',
      v_app.id::text,
      'student-reg-rejected:' || v_app.id::text,
      'Registration Application Rejected',
      'Your SGI student registration attempt #' || v_app.attempt_number::text || ' was rejected: ' || v_reason,
      'REGISTRATION',
      '/notifications'
    );

    RETURN jsonb_build_object(
      'application_id', v_app.id,
      'auth_user_id', v_app.auth_user_id,
      'profile_id', v_app.profile_id,
      'status', 'REJECTED',
      'auth_activation_state', v_app.auth_activation_state,
      'already_decided', false,
      'needs_unban', false
    );
  END IF;

  -- APPROVE: keep profile Pending until GoTrue unban confirms success
  UPDATE public.student_registration_applications
     SET status = 'APPROVED',
         rejection_reason = NULL,
         reviewed_by_id = v_actor.id,
         reviewed_by_role = v_actor.role,
         reviewed_at = NOW(),
         auth_activation_state = 'PENDING_UNBAN',
         auth_activation_error = NULL,
         updated_at = NOW()
   WHERE id = v_app.id;

  INSERT INTO public.student_registration_audit_logs (
    application_id, event_type, actor_id, actor_role, reason
  ) VALUES (
    v_app.id, 'APPROVED_PENDING_UNBAN', v_actor.id, v_actor.role, 'Approved; awaiting GoTrue unban'
  );

  PERFORM public.emit_workflow_notification(
    v_app.profile_id,
    'student',
    'REGISTRATION',
    v_app.id::text,
    'student-reg-approved:' || v_app.id::text,
    'Registration Approved (Pending Activation)',
    'Your SGI student registration attempt #' || v_app.attempt_number::text || ' was approved and is completing account activation.',
    'REGISTRATION',
    '/notifications'
  );

  RETURN jsonb_build_object(
    'application_id', v_app.id,
    'auth_user_id', v_app.auth_user_id,
    'profile_id', v_app.profile_id,
    'status', 'APPROVED',
    'auth_activation_state', 'PENDING_UNBAN',
    'already_decided', false,
    'needs_unban', true
  );
END;
$$;

-- Phase 2 of Registration Approval (Service-Role Only, Locking & Deduped):
-- Called strictly after GoTrue unban API succeeds (or reports failure).
CREATE OR REPLACE FUNCTION public.mark_student_registration_auth_activated(
  p_application_id uuid,
  p_actor_id uuid,
  p_success boolean,
  p_error text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_app public.student_registration_applications%ROWTYPE;
  v_actor public.profiles%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Forbidden: mark_student_registration_auth_activated is service_role only.';
  END IF;

  SELECT *
    INTO v_app
    FROM public.student_registration_applications
   WHERE id = p_application_id
   FOR UPDATE;

  IF v_app.id IS NULL THEN
    RAISE EXCEPTION 'Registration application not found.';
  END IF;

  IF v_app.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'Cannot mark activation state unless application is APPROVED.';
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles
   WHERE id = p_actor_id;

  IF v_app.auth_activation_state = 'UNBANNED' AND p_success THEN
    -- Ensure profile is Active even on idempotent retry, without duplicate audit/notifications
    UPDATE public.profiles
       SET account_status = 'Active',
           updated_at = NOW()
     WHERE id = v_app.profile_id
       AND account_status <> 'Active';

    RETURN jsonb_build_object(
      'application_id', v_app.id,
      'auth_activation_state', 'UNBANNED',
      'activated', true,
      'already_activated', true
    );
  END IF;

  IF p_success THEN
    UPDATE public.student_registration_applications
       SET auth_activation_state = 'UNBANNED',
           auth_activation_error = NULL,
           auth_activated_at = COALESCE(auth_activated_at, NOW()),
           updated_at = NOW()
     WHERE id = v_app.id;

    UPDATE public.profiles
       SET account_status = 'Active',
           updated_at = NOW()
     WHERE id = v_app.profile_id;

    INSERT INTO public.student_registration_audit_logs (
      application_id, event_type, actor_id, actor_role, reason
    ) VALUES (
      v_app.id,
      'AUTH_ACTIVATED',
      COALESCE(v_actor.id, v_app.reviewed_by_id),
      COALESCE(v_actor.role, v_app.reviewed_by_role, 'system'),
      'GoTrue account unbanned and profile activated'
    )
    ON CONFLICT (application_id) WHERE event_type = 'AUTH_ACTIVATED' DO NOTHING;

    INSERT INTO public.audit_logs (
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason
    ) VALUES (
      COALESCE(v_actor.id, v_app.reviewed_by_id),
      COALESCE(v_actor.mentor_code, v_actor.identifier, 'system'),
      COALESCE(v_actor.role, v_app.reviewed_by_role, 'system'),
      'APPROVE_AND_ACTIVATE_STUDENT_REGISTRATION',
      'REGISTRATION',
      v_app.id::text,
      'Registration approved and student Auth account activated'
    );

    PERFORM public.emit_workflow_notification(
      v_app.profile_id,
      'student',
      'REGISTRATION',
      v_app.id::text,
      'student-reg-activated:' || v_app.id::text,
      'Registration Approved & Account Active',
      'Your SGI student registration has been approved and your account is now active.',
      'REGISTRATION',
      '/student/dashboard'
    );

    RETURN jsonb_build_object(
      'application_id', v_app.id,
      'auth_activation_state', 'UNBANNED',
      'activated', true,
      'already_activated', false
    );
  END IF;

  -- Unban failed: profile MUST stay Pending so student cannot sign in prematurely
  UPDATE public.student_registration_applications
     SET auth_activation_state = 'FAILED_UNBAN',
         auth_activation_error = LEFT(TRIM(COALESCE(p_error, 'GoTrue unban call failed')), 500),
         updated_at = NOW()
   WHERE id = v_app.id;

  UPDATE public.profiles
     SET account_status = 'Pending',
         updated_at = NOW()
   WHERE id = v_app.profile_id
     AND account_status <> 'Pending';

  INSERT INTO public.student_registration_audit_logs (
    application_id, event_type, actor_id, actor_role, reason
  ) VALUES (
    v_app.id,
    'AUTH_ACTIVATION_FAILED',
    COALESCE(v_actor.id, v_app.reviewed_by_id),
    COALESCE(v_actor.role, v_app.reviewed_by_role, 'system'),
    LEFT(TRIM(COALESCE(p_error, 'GoTrue unban call failed')), 500)
  );

  RETURN jsonb_build_object(
    'application_id', v_app.id,
    'auth_activation_state', 'FAILED_UNBAN',
    'activated', false,
    'already_activated', false
  );
END;
$$;

-- Safe restricted public registration status summary (Service-Role Only):
-- Requires exact Roll No + Email + DOB, checks single distinct profile ownership,
-- returns zero mentor/reviewer PII or internal UUIDs.
CREATE OR REPLACE FUNCTION public.get_student_registration_status_summary(
  p_roll_no text,
  p_email text,
  p_dob date
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_roll text := UPPER(TRIM(COALESCE(p_roll_no, '')));
  v_email text := LOWER(TRIM(COALESCE(p_email, '')));
  v_distinct_profiles integer := 0;
  v_latest public.student_registration_applications%ROWTYPE;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Forbidden: get_student_registration_status_summary is service_role only.';
  END IF;

  IF v_roll = '' OR v_email = '' OR p_dob IS NULL THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT COUNT(DISTINCT a.profile_id)::integer
    INTO v_distinct_profiles
    FROM public.student_registration_applications a
   WHERE UPPER(a.roll_no) = v_roll
     AND LOWER(a.email) = v_email
     AND a.dob = p_dob;

  -- Fail closed on missing or ambiguous multi-student matches
  IF v_distinct_profiles <> 1 THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT *
    INTO v_latest
    FROM public.student_registration_applications a
   WHERE UPPER(a.roll_no) = v_roll
     AND LOWER(a.email) = v_email
     AND a.dob = p_dob
   ORDER BY a.attempt_number DESC, a.created_at DESC
   LIMIT 1;

  IF v_latest.id IS NULL THEN
    RETURN jsonb_build_object('found', false);
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'status', v_latest.status,
    'attempt_number', v_latest.attempt_number,
    'submitted_at', v_latest.submitted_at,
    'reviewed_at', v_latest.reviewed_at,
    'activation_pending', (v_latest.status = 'APPROVED' AND v_latest.auth_activation_state <> 'UNBANNED'),
    'rejection_reason', CASE WHEN v_latest.status = 'REJECTED' THEN v_latest.rejection_reason ELSE NULL END
  );
END;
$$;

-- ============================================================================
-- 5. Sequential Semester Workflow, Subjects & Academic Approvals
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.student_semester_workflows (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id                 uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  roll_no                    text NOT NULL,
  academic_year_label        text NOT NULL,
  semester_no                integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  department                 text NOT NULL,
  batch_no                   text NOT NULL,
  year_label                 text NOT NULL,
  section                    text NOT NULL DEFAULT 'A',
  assigned_mentor_id         uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  assigned_mentor_code       text NOT NULL,
  workflow_status            text NOT NULL DEFAULT 'PENDING_REGISTRATION_APPROVAL'
                               CHECK (workflow_status IN ('PENDING_REGISTRATION_APPROVAL', 'ACTIVE', 'REJECTED', 'FINALIZED')),
  registration_approved      boolean NOT NULL DEFAULT FALSE,
  registration_rejected_reason text,
  credit_subjects_submitted  boolean NOT NULL DEFAULT FALSE,
  credit_subjects_approved   boolean NOT NULL DEFAULT FALSE,
  cat1_saved                 boolean NOT NULL DEFAULT FALSE,
  cat2_saved                 boolean NOT NULL DEFAULT FALSE,
  cat3_saved                 boolean NOT NULL DEFAULT FALSE,
  verification_submitted     boolean NOT NULL DEFAULT FALSE,
  verification_approved      boolean NOT NULL DEFAULT FALSE,
  final_ca_submitted         boolean NOT NULL DEFAULT FALSE,
  final_ca_approved          boolean NOT NULL DEFAULT FALSE,
  sgi_submitted              boolean NOT NULL DEFAULT FALSE,
  sgi_approved               boolean NOT NULL DEFAULT FALSE,
  reopened_count             integer NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  last_reopened_by           uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  last_reopened_reason       text,
  last_reopened_at           timestamptz,
  finalized_at               timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT NOW(),
  updated_at                 timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_student_semester_workflow UNIQUE (student_id, semester_no)
);

CREATE INDEX IF NOT EXISTS idx_stu_sem_wf_mentor_status
  ON public.student_semester_workflows (assigned_mentor_id, semester_no, workflow_status);

CREATE TABLE IF NOT EXISTS public.student_subject_records (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id          uuid NOT NULL REFERENCES public.student_semester_workflows(id) ON DELETE CASCADE,
  student_id           uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  semester_no          integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  subject_id           uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  code                 text NOT NULL,
  full_name            text NOT NULL,
  short_name           text NOT NULL,
  subject_type         text NOT NULL CHECK (subject_type IN ('Theory', 'Lab', 'Integrated', 'Elective')),
  credits              integer NOT NULL CHECK (credits BETWEEN 0 AND 10),
  category             text NOT NULL DEFAULT 'CORE' CHECK (category IN ('CORE', 'CREDIT_ADDITION')),
  is_internal          boolean NOT NULL DEFAULT TRUE,
  credit_status        text NOT NULL DEFAULT 'ACTIVE'
                         CHECK (credit_status IN ('ACTIVE', 'PENDING_ADDITION', 'PENDING_DELETION', 'REMOVED')),
  cat1_state           text NOT NULL DEFAULT 'not_published'
                         CHECK (cat1_state IN ('published', 'absent', 'nil', 'not_published')),
  cat2_state           text NOT NULL DEFAULT 'not_published'
                         CHECK (cat2_state IN ('published', 'absent', 'nil', 'not_published')),
  cat3_state           text NOT NULL DEFAULT 'not_published'
                         CHECK (cat3_state IN ('published', 'absent', 'nil', 'not_published')),
  cat1_marks           numeric(5,2) CHECK (cat1_marks IS NULL OR (cat1_marks >= 0 AND cat1_marks <= 100)),
  cat2_marks           numeric(5,2) CHECK (cat2_marks IS NULL OR (cat2_marks >= 0 AND cat2_marks <= 100)),
  cat3_marks           numeric(5,2) CHECK (cat3_marks IS NULL OR (cat3_marks >= 0 AND cat3_marks <= 100)),
  final_ca_marks       numeric(5,2) CHECK (final_ca_marks IS NULL OR (final_ca_marks >= 0 AND final_ca_marks <= 100)),
  grade                text,
  is_historical_legacy boolean NOT NULL DEFAULT FALSE,
  created_at           timestamptz NOT NULL DEFAULT NOW(),
  updated_at           timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_student_subject_grade CHECK (
    grade IS NULL
    OR grade IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC')
    OR (is_historical_legacy = TRUE AND grade = 'O')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ssr_workflow_active_code
  ON public.student_subject_records (workflow_id, UPPER(code))
  WHERE credit_status <> 'REMOVED';

CREATE INDEX IF NOT EXISTS idx_ssr_workflow_status
  ON public.student_subject_records (workflow_id, credit_status);

CREATE TABLE IF NOT EXISTS public.academic_approval_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id        uuid NOT NULL REFERENCES public.student_semester_workflows(id) ON DELETE CASCADE,
  student_id         uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  semester_no        integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  approval_type      text NOT NULL CHECK (
                       approval_type IN (
                         'SEMESTER_REGISTRATION',
                         'CREDIT_SUBJECTS',
                         'VERIFICATION',
                         'FINAL_CA_GRADES',
                         'SGI_CALCULATION',
                         'CORRECTION'
                       )
                     ),
  payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
  status             text NOT NULL DEFAULT 'PENDING'
                       CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  student_remarks    text,
  assigned_mentor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  reviewed_by_id     uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewer_role      text CHECK (reviewer_role IS NULL OR reviewer_role IN ('mentor', 'admin')),
  reviewer_remarks   text,
  reviewed_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT NOW(),
  updated_at         timestamptz NOT NULL DEFAULT NOW()
);

-- Guarantees zero parallel PENDING requests for the same workflow step
CREATE UNIQUE INDEX IF NOT EXISTS uq_acad_req_pending_step
  ON public.academic_approval_requests (workflow_id, approval_type)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_acad_req_mentor_pending
  ON public.academic_approval_requests (assigned_mentor_id, status, created_at DESC);

ALTER TABLE public.student_academics
  ADD COLUMN IF NOT EXISTS workflow_id uuid REFERENCES public.student_semester_workflows(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS finalized_at timestamptz,
  ADD COLUMN IF NOT EXISTS is_historical_legacy boolean NOT NULL DEFAULT FALSE;

-- SECURITY INVOKER workflow integrity trigger:
-- Prevents direct reopened_count tampering or un-audited workflow regression.
CREATE OR REPLACE FUNCTION public.tg_enforce_academic_workflow_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.reopened_count < OLD.reopened_count THEN
    RAISE EXCEPTION 'reopened_count is monotonic and cannot decrease.';
  END IF;

  IF current_user NOT IN ('service_role', 'postgres', 'supabase_admin') THEN
    RAISE EXCEPTION 'Workflow transitions and reopened_count may only occur via authorized backend RPCs.';
  END IF;

  IF OLD.workflow_status = 'FINALIZED'
     AND NEW.workflow_status <> 'FINALIZED'
     AND NEW.reopened_count <= OLD.reopened_count THEN
    RAISE EXCEPTION 'Finalized workflow cannot be reopened without incrementing reopened_count and recording reopen metadata.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_academic_workflow_invariants ON public.student_semester_workflows;
CREATE TRIGGER trg_enforce_academic_workflow_invariants
  BEFORE UPDATE ON public.student_semester_workflows
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enforce_academic_workflow_invariants();

-- Helper: lock own active student workflow
CREATE OR REPLACE FUNCTION public.lock_own_student_workflow(p_workflow_id uuid)
RETURNS public.student_semester_workflows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = p_workflow_id FOR UPDATE;
  IF v_wf.id IS NULL OR v_wf.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'Semester workflow not found for current student.';
  END IF;

  RETURN v_wf;
END;
$$;

-- Semester 1..8 independent registration (requires Mentor approval; allows resubmission after rejection)
CREATE OR REPLACE FUNCTION public.register_student_semester(
  p_semester_no integer,
  p_academic_year_label text DEFAULT NULL,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
  v_year_label text := NULLIF(TRIM(COALESCE(p_academic_year_label, '')), '');
  v_wf public.student_semester_workflows%ROWTYPE;
  v_wf_id uuid;
  v_req_id uuid;
  v_resubmitted boolean := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF p_semester_no IS NULL OR p_semester_no < 1 OR p_semester_no > 8 THEN
    RAISE EXCEPTION 'Semester number must be between 1 and 8.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_student.assigned_mentor_id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor is required before registering a semester.';
  END IF;

  SELECT * INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id
     AND role = 'mentor'
     AND account_status = 'Active';

  IF v_mentor.id IS NULL THEN
    RAISE EXCEPTION 'Assigned Mentor account is inactive or missing.';
  END IF;

  IF v_year_label IS NULL THEN
    SELECT label INTO v_year_label
      FROM public.academic_years
     WHERE status = 'ACTIVE'
     ORDER BY start_date DESC
     LIMIT 1;
    IF v_year_label IS NULL THEN
      v_year_label := COALESCE(NULLIF(TRIM(COALESCE(v_student.academic_years, '')), ''), '2026-2027');
    END IF;
  END IF;

  -- Lock any existing workflow for this (student, semester_no); NO N-1 blocker!
  SELECT *
    INTO v_wf
    FROM public.student_semester_workflows
   WHERE student_id = v_student.id
     AND semester_no = p_semester_no
   FOR UPDATE;

  IF v_wf.id IS NOT NULL THEN
    IF v_wf.workflow_status <> 'REJECTED' THEN
      RAISE EXCEPTION 'Semester % registration already exists with status %.', p_semester_no, v_wf.workflow_status;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.academic_approval_requests r
       WHERE r.workflow_id = v_wf.id
         AND r.status = 'PENDING'
    ) THEN
      RAISE EXCEPTION 'A pending approval request already exists for Semester %.', p_semester_no;
    END IF;

    v_resubmitted := TRUE;
    v_wf_id := v_wf.id;

    UPDATE public.student_semester_workflows
       SET academic_year_label = v_year_label,
           department = v_student.department,
           batch_no = v_student.batch_no,
           year_label = v_student.year_label,
           section = v_student.section,
           assigned_mentor_id = v_mentor.id,
           assigned_mentor_code = COALESCE(v_mentor.mentor_code, v_student.assigned_mentor_code, 'MENTOR'),
           workflow_status = 'PENDING_REGISTRATION_APPROVAL',
           registration_approved = FALSE,
           registration_rejected_reason = NULL,
           updated_at = NOW()
     WHERE id = v_wf_id;
  ELSE
    INSERT INTO public.student_semester_workflows (
      student_id, roll_no, academic_year_label, semester_no,
      department, batch_no, year_label, section,
      assigned_mentor_id, assigned_mentor_code, workflow_status
    ) VALUES (
      v_student.id,
      COALESCE(v_student.roll_no, v_student.identifier),
      v_year_label,
      p_semester_no,
      v_student.department,
      v_student.batch_no,
      v_student.year_label,
      v_student.section,
      v_mentor.id,
      COALESCE(v_mentor.mentor_code, v_student.assigned_mentor_code, 'MENTOR'),
      'PENDING_REGISTRATION_APPROVAL'
    )
    RETURNING id INTO v_wf_id;
  END IF;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf_id,
    v_student.id,
    p_semester_no,
    'SEMESTER_REGISTRATION',
    jsonb_build_object(
      'semester_no', p_semester_no,
      'academic_year_label', v_year_label,
      'resubmitted', v_resubmitted
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_mentor.id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_mentor.id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'sem-reg:' || v_req_id::text,
    'Semester Registration Approval Required',
    v_student.name || ' (' || COALESCE(v_student.roll_no, v_student.identifier) || ') requested Semester ' || p_semester_no::text || ' registration.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf_id,
    'request_id', v_req_id,
    'semester_no', p_semester_no,
    'status', 'PENDING_REGISTRATION_APPROVAL',
    'resubmitted', v_resubmitted
  );
END;
$$;

-- Step 05 Credit Subjects Submission (Strict JSON, Code & Deletion Validation)
CREATE OR REPLACE FUNCTION public.submit_credit_subjects_step(
  p_workflow_id uuid,
  p_additions jsonb DEFAULT '[]'::jsonb,
  p_deletion_ids uuid[] DEFAULT '{}'::uuid[],
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_additions jsonb := COALESCE(p_additions, '[]'::jsonb);
  v_del_ids uuid[] := COALESCE(p_deletion_ids, '{}'::uuid[]);
  v_del_len integer := cardinality(COALESCE(p_deletion_ids, '{}'::uuid[]));
  v_distinct_del_count integer := 0;
  v_matched_del_count integer := 0;
  v_item jsonb;
  v_code text;
  v_full_name text;
  v_short_name text;
  v_subject_type text;
  v_credits_txt text;
  v_credits integer;
  v_seen_codes text[] := '{}'::text[];
  v_normalized_additions jsonb := '[]'::jsonb;
  v_added_ids uuid[] := '{}'::uuid[];
  v_new_subj_id uuid;
  v_req_id uuid;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Semester registration must be approved before submitting Credit Subjects.';
  END IF;

  IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
    RAISE EXCEPTION 'Complete CAT 1, CAT 2, and CAT 3 marks before submitting Credit Subjects.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.student_subject_records s
     WHERE s.workflow_id = v_wf.id
       AND s.credit_status = 'ACTIVE'
       AND s.is_internal = TRUE
       AND (
         s.cat1_state = 'not_published'
         OR s.cat2_state = 'not_published'
         OR s.cat3_state = 'not_published'
       )
  ) THEN
    RAISE EXCEPTION 'All internal subjects must have CAT 1, CAT 2, and CAT 3 entries before submitting Credit Subjects.';
  END IF;

  IF v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'Credit Subjects step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester workflow.';
  END IF;

  IF jsonb_typeof(v_additions) <> 'array' THEN
    RAISE EXCEPTION 'p_additions must be a JSON array.';
  END IF;

  IF jsonb_array_length(v_additions) > 10 THEN
    RAISE EXCEPTION 'At most 10 credit subject additions may be submitted in a single request.';
  END IF;

  -- Validate deletion IDs strictly using cardinality()
  IF v_del_len > 0 THEN
    IF array_position(v_del_ids, NULL) IS NOT NULL THEN
      RAISE EXCEPTION 'Deletion IDs array must not contain NULL values.';
    END IF;

    SELECT COUNT(DISTINCT u)::integer INTO v_distinct_del_count FROM unnest(v_del_ids) AS u;
    IF v_distinct_del_count <> v_del_len THEN
      RAISE EXCEPTION 'Duplicate subject IDs provided in p_deletion_ids.';
    END IF;

    PERFORM id
      FROM public.student_subject_records
     WHERE workflow_id = v_wf.id
       AND id = ANY(v_del_ids)
       AND credit_status = 'ACTIVE'
     FOR UPDATE;

    GET DIAGNOSTICS v_matched_del_count = ROW_COUNT;
    IF v_matched_del_count <> v_del_len THEN
      RAISE EXCEPTION 'One or more deletion IDs do not belong to active subjects in this semester workflow.';
    END IF;
  END IF;

  -- Validate every addition item before modifying any row
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_additions)
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'Every credit subject addition entry must be a JSON object.';
    END IF;

    v_code := UPPER(TRIM(COALESCE(v_item->>'code', '')));
    v_full_name := TRIM(COALESCE(v_item->>'full_name', ''));
    v_short_name := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'short_name', '')), ''), LEFT(v_full_name, 16));
    v_subject_type := TRIM(COALESCE(v_item->>'subject_type', ''));
    v_credits_txt := TRIM(COALESCE(v_item->>'credits', ''));

    IF v_code = '' OR LENGTH(v_code) < 2 OR LENGTH(v_code) > 20 OR v_code !~ '^[A-Z0-9_-]+$' THEN
      RAISE EXCEPTION 'Invalid subject code "%" in credit additions.', v_code;
    END IF;

    IF v_full_name = '' OR LENGTH(v_full_name) > 120 THEN
      RAISE EXCEPTION 'Subject full_name is required and must be <= 120 characters for code %.', v_code;
    END IF;

    IF v_subject_type NOT IN ('Theory', 'Lab', 'Integrated', 'Elective') THEN
      RAISE EXCEPTION 'Invalid subject_type "%" for code %.', v_subject_type, v_code;
    END IF;

    IF v_credits_txt !~ '^\d+$' THEN
      RAISE EXCEPTION 'Credits must be an integer between 0 and 10 for code %.', v_code;
    END IF;
    v_credits := v_credits_txt::integer;
    IF v_credits < 0 OR v_credits > 10 THEN
      RAISE EXCEPTION 'Credits (%) out of valid range 0..10 for code %.', v_credits, v_code;
    END IF;

    IF v_code = ANY(v_seen_codes) THEN
      RAISE EXCEPTION 'Duplicate subject code "%" found within credit subject additions.', v_code;
    END IF;
    v_seen_codes := array_append(v_seen_codes, v_code);

    -- Conflict against existing non-REMOVED workflow subjects not queued for deletion
    IF EXISTS (
      SELECT 1
        FROM public.student_subject_records r
       WHERE r.workflow_id = v_wf.id
         AND UPPER(r.code) = v_code
         AND r.credit_status <> 'REMOVED'
         AND NOT (r.id = ANY(v_del_ids))
    ) THEN
      RAISE EXCEPTION 'Subject code "%" already exists in this semester workflow.', v_code;
    END IF;

    v_normalized_additions := v_normalized_additions || jsonb_build_array(
      jsonb_build_object(
        'code', v_code,
        'full_name', v_full_name,
        'short_name', v_short_name,
        'subject_type', v_subject_type,
        'credits', v_credits
      )
    );
  END LOOP;

  -- Apply pending deletions & additions atomically
  IF v_del_len > 0 THEN
    UPDATE public.student_subject_records
       SET credit_status = 'PENDING_DELETION',
           updated_at = NOW()
     WHERE workflow_id = v_wf.id
       AND id = ANY(v_del_ids)
       AND credit_status = 'ACTIVE';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_normalized_additions)
  LOOP
    INSERT INTO public.student_subject_records (
      workflow_id, student_id, semester_no, code, full_name, short_name,
      subject_type, credits, category, is_internal, credit_status, is_historical_legacy
    ) VALUES (
      v_wf.id,
      v_wf.student_id,
      v_wf.semester_no,
      v_item->>'code',
      v_item->>'full_name',
      v_item->>'short_name',
      v_item->>'subject_type',
      (v_item->>'credits')::integer,
      'CREDIT_ADDITION',
      FALSE,
      'PENDING_ADDITION',
      FALSE
    )
    RETURNING id INTO v_new_subj_id;

    v_added_ids := array_append(v_added_ids, v_new_subj_id);
  END LOOP;

  UPDATE public.student_semester_workflows
     SET credit_subjects_submitted = TRUE,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'CREDIT_SUBJECTS',
    jsonb_build_object(
      'additions', v_normalized_additions,
      'addition_ids', to_jsonb(v_added_ids),
      'deletion_ids', to_jsonb(v_del_ids)
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'cred-subj:' || v_req_id::text,
    'Credit Subjects Approval Required',
    v_wf.roll_no || ' submitted Step 05 Credit Subjects for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'added_count', COALESCE(array_length(v_added_ids, 1), 0),
    'deletion_count', v_del_len,
    'status', 'PENDING'
  );
END;
$$;

-- Steps 02-04: Save CAT1 / CAT2 / CAT3 Marks Across Active Internal Subjects
-- Runs AFTER Semester Registration (Step 01) and BEFORE Credit Subjects (Step 05);
-- freezes once Credit Subjects is submitted or approved (`catLocked` in sgiRules.ts).
CREATE OR REPLACE FUNCTION public.save_student_cat_marks(
  p_workflow_id uuid,
  p_cat_slot text,
  p_entries jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_slot text := UPPER(TRIM(COALESCE(p_cat_slot, '')));
  v_active_count integer := 0;
  v_distinct_ids integer := 0;
  v_matched_ids integer := 0;
  v_entry jsonb;
  v_subj_id uuid;
  v_state text;
  v_marks numeric(5,2);
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Semester registration must be approved before saving CAT marks.';
  END IF;

  IF v_wf.credit_subjects_submitted OR v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'CAT marks are locked after Credit Subjects submission or approval.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Cannot edit CAT marks while an approval request is pending.';
  END IF;

  IF v_slot NOT IN ('CAT1', 'CAT2', 'CAT3') THEN
    RAISE EXCEPTION 'CAT slot must be CAT1, CAT2, or CAT3.';
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, 'null'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  PERFORM id
    FROM public.student_subject_records
   WHERE workflow_id = v_wf.id
     AND credit_status = 'ACTIVE'
     AND is_internal = TRUE
   FOR UPDATE;

  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <= 0 THEN
    RAISE EXCEPTION 'No active internal subjects exist for this semester workflow.';
  END IF;

  IF jsonb_array_length(p_entries) <> v_active_count THEN
    RAISE EXCEPTION 'CAT marks submission must include all % active internal subjects.', v_active_count;
  END IF;

  SELECT COUNT(DISTINCT (val->>'subject_record_id')::uuid)::integer
    INTO v_distinct_ids
    FROM jsonb_array_elements(p_entries) AS val;

  IF v_distinct_ids <> v_active_count THEN
    RAISE EXCEPTION 'Duplicate or missing subject_record_id entries in CAT submission.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_matched_ids
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.is_internal = TRUE
     AND s.id IN (SELECT (val->>'subject_record_id')::uuid FROM jsonb_array_elements(p_entries) AS val);

  IF v_matched_ids <> v_active_count THEN
    RAISE EXCEPTION 'One or more CAT subject_record_id entries do not belong to active internal workflow subjects.';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_subj_id := (v_entry->>'subject_record_id')::uuid;
    v_state := LOWER(TRIM(COALESCE(v_entry->>'state', 'published')));

    IF v_state NOT IN ('published', 'absent', 'nil') THEN
      RAISE EXCEPTION 'CAT entry state (%) must be published, absent, or nil.', v_state;
    END IF;

    IF v_state = 'nil' THEN
      v_marks := NULL;
    ELSIF v_state = 'absent' THEN
      v_marks := 0.00;
    ELSE
      IF TRIM(COALESCE(v_entry->>'marks', '')) = '' THEN
        RAISE EXCEPTION 'Numeric marks (0..100) are required for published CAT entries.';
      END IF;
      v_marks := ROUND((v_entry->>'marks')::numeric, 2);
      -- Normalized 0-100 scale matches parseCatToken() and calculateCatTotals() in sgiRules.ts
      IF v_marks < 0 OR v_marks > 100 THEN
        RAISE EXCEPTION '% marks (%) must be between 0 and 100.', v_slot, v_marks;
      END IF;
    END IF;

    IF v_slot = 'CAT1' THEN
      UPDATE public.student_subject_records
         SET cat1_state = v_state, cat1_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    ELSIF v_slot = 'CAT2' THEN
      UPDATE public.student_subject_records
         SET cat2_state = v_state, cat2_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    ELSE
      UPDATE public.student_subject_records
         SET cat3_state = v_state, cat3_marks = v_marks, updated_at = NOW()
       WHERE id = v_subj_id;
    END IF;
  END LOOP;

  UPDATE public.student_semester_workflows
     SET cat1_saved = cat1_saved OR (v_slot = 'CAT1'),
         cat2_saved = cat2_saved OR (v_slot = 'CAT2'),
         cat3_saved = cat3_saved OR (v_slot = 'CAT3'),
         updated_at = NOW()
   WHERE id = v_wf.id;

  RETURN jsonb_build_object(
    'workflow_id', v_wf.id,
    'cat_slot', v_slot,
    'updated_subjects', v_active_count
  );
END;
$$;

-- Step 06: Submit Verification Gate (CAT 1-3 Marks Complete -> Mentor Approval)
CREATE OR REPLACE FUNCTION public.submit_verification_step(
  p_workflow_id uuid,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_incomplete_count integer := 0;
  v_req_id uuid;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.credit_subjects_approved THEN
    RAISE EXCEPTION 'Step 05 Credit Subjects must be approved first.';
  END IF;

  IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved) THEN
    RAISE EXCEPTION 'All three CAT marks steps (CAT 1, CAT 2, CAT 3) must be saved before Verification.';
  END IF;

  IF v_wf.verification_approved THEN
    RAISE EXCEPTION 'Verification step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is already pending for this semester.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_incomplete_count
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.is_internal = TRUE
     AND (
       s.cat1_state = 'not_published'
       OR s.cat2_state = 'not_published'
       OR s.cat3_state = 'not_published'
     );

  IF v_incomplete_count > 0 THEN
    RAISE EXCEPTION '% active internal subject(s) are missing CAT 1-3 entries.', v_incomplete_count;
  END IF;

  UPDATE public.student_semester_workflows
     SET verification_submitted = TRUE,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'VERIFICATION',
    jsonb_build_object('cat1_saved', TRUE, 'cat2_saved', TRUE, 'cat3_saved', TRUE),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'verif:' || v_req_id::text,
    'CAT Verification Approval Required',
    v_wf.roll_no || ' submitted Step 06 CAT Verification for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object('request_id', v_req_id, 'status', 'PENDING');
END;
$$;

-- Step 07: Submit Final CA Marks & Grades (Strict 1-to-1 Bijection, S..WC Scale Only)
CREATE OR REPLACE FUNCTION public.submit_final_ca_and_grades(
  p_workflow_id uuid,
  p_entries jsonb,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_rule public.sgi_rule_versions%ROWTYPE;
  v_ca_max numeric(5,2);
  v_active_count integer := 0;
  v_distinct_ids integer := 0;
  v_matched_ids integer := 0;
  v_entry jsonb;
  v_subj_id uuid;
  v_ca numeric(5,2);
  v_grade text;
  v_req_id uuid;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved THEN
    RAISE EXCEPTION 'Step 06 Verification must be approved before submitting Final CA & Grades.';
  END IF;

  IF v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Final CA & Grades step is already approved.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester.';
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, 'null'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  SELECT *
    INTO v_rule
    FROM public.sgi_rule_versions
   WHERE is_active = TRUE
   ORDER BY version_number DESC
   LIMIT 1;
  v_ca_max := COALESCE(v_rule.ca_max_marks, 100)::numeric;

  PERFORM id
    FROM public.student_subject_records
   WHERE workflow_id = v_wf.id
     AND credit_status = 'ACTIVE'
   FOR UPDATE;

  GET DIAGNOSTICS v_active_count = ROW_COUNT;
  IF v_active_count <= 0 THEN
    RAISE EXCEPTION 'No active subjects found for Final CA & Grade submission.';
  END IF;

  IF jsonb_array_length(p_entries) <> v_active_count THEN
    RAISE EXCEPTION 'Final CA submission must provide exactly % entries matching all active subjects.', v_active_count;
  END IF;

  SELECT COUNT(DISTINCT (val->>'subject_record_id')::uuid)::integer
    INTO v_distinct_ids
    FROM jsonb_array_elements(p_entries) AS val;

  IF v_distinct_ids <> v_active_count THEN
    RAISE EXCEPTION 'Duplicate or missing subject_record_id values in Final CA submission.';
  END IF;

  SELECT COUNT(*)::integer
    INTO v_matched_ids
    FROM public.student_subject_records s
   WHERE s.workflow_id = v_wf.id
     AND s.credit_status = 'ACTIVE'
     AND s.id IN (SELECT (val->>'subject_record_id')::uuid FROM jsonb_array_elements(p_entries) AS val);

  IF v_matched_ids <> v_active_count THEN
    RAISE EXCEPTION 'Final CA entries contain unknown or non-active subject_record_id values.';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(p_entries)
  LOOP
    v_subj_id := (v_entry->>'subject_record_id')::uuid;
    IF TRIM(COALESCE(v_entry->>'final_ca_marks', '')) = '' THEN
      RAISE EXCEPTION 'final_ca_marks is required for every active subject.';
    END IF;
    v_ca := ROUND((v_entry->>'final_ca_marks')::numeric, 2);
    IF v_ca < 0 OR v_ca > v_ca_max THEN
      RAISE EXCEPTION 'final_ca_marks (%) must be between 0 and %.', v_ca, v_ca_max;
    END IF;

    v_grade := UPPER(TRIM(COALESCE(v_entry->>'grade', '')));
    IF v_grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC') THEN
      RAISE EXCEPTION 'Grade "%" is not permitted. Valid grades: S, A+, A, B+, B, C+, C, U, SC, AB, WH, WC.', v_grade;
    END IF;

    UPDATE public.student_subject_records
       SET final_ca_marks = v_ca,
           grade = v_grade,
           is_historical_legacy = FALSE,
           updated_at = NOW()
     WHERE id = v_subj_id;
  END LOOP;

  UPDATE public.student_semester_workflows
     SET final_ca_submitted = TRUE,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'FINAL_CA_GRADES',
    jsonb_build_object('entries', p_entries),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'final-ca:' || v_req_id::text,
    'Final CA & Grades Approval Required',
    v_wf.roll_no || ' submitted Step 07 Final CA & Grades for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'subject_count', v_active_count,
    'status', 'PENDING'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.require_valid_sgi_metric(
  p_value numeric,
  p_min numeric,
  p_max numeric,
  p_name text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF p_value IS NULL OR p_value < p_min OR p_value > p_max THEN
    RAISE EXCEPTION '% (%) must be between % and %.', p_name, p_value, p_min, p_max;
  END IF;
  RETURN ROUND(p_value, 2);
END;
$$;

-- Step 08: Server-Authoritative SGI Calculation (Exact 0-10 Scale & Five-Pillar Formula Matching sgiRules.ts)
CREATE OR REPLACE FUNCTION public.submit_sgi_calculation(
  p_workflow_id uuid,
  p_gpa numeric,
  p_prev_gpa numeric,
  p_cgpa numeric,
  p_attendance_pct numeric,
  p_credit_courses integer DEFAULT 0,
  p_coding_platforms integer DEFAULT 0,
  p_normal_courses integer DEFAULT 0,
  p_mini_projects integer DEFAULT 0,
  p_main_projects integer DEFAULT 0,
  p_other_projects jsonb DEFAULT '[]'::jsonb,
  p_leader_win integer DEFAULT 0,
  p_member_win integer DEFAULT 0,
  p_leader_place integer DEFAULT 0,
  p_member_place integer DEFAULT 0,
  p_participation integer DEFAULT 0,
  p_workshop integer DEFAULT 0,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
  v_rule public.sgi_rule_versions%ROWTYPE;
  v_gpa numeric(4,2);
  v_prev_gpa numeric(4,2);
  v_cgpa numeric(4,2);
  v_att numeric(5,2);
  v_cat1_total numeric := 0;
  v_cat1_max numeric := 0;
  v_cat2_total numeric := 0;
  v_cat2_max numeric := 0;
  v_cat3_total numeric := 0;
  v_cat3_max numeric := 0;
  v_cat1_avg numeric(5,2) := 0;
  v_cat2_avg numeric(5,2) := 0;
  v_cat3_avg numeric(5,2) := 0;
  v_cat1_out_of_10 numeric(4,2) := 0;
  v_cat2_out_of_10 numeric(4,2) := 0;
  v_cat3_out_of_10 numeric(4,2) := 0;
  v_ca_pct numeric(5,2) := 0;
  v_other_projects jsonb := COALESCE(p_other_projects, '[]'::jsonb);
  v_other_item jsonb;
  v_other_count numeric;
  v_other_points numeric;
  v_other_sum numeric := 0;
  v_att_score numeric;
  v_gpa_score numeric;
  v_academic_raw numeric;
  v_skills_raw numeric;
  v_projects_raw numeric;
  v_activities_raw numeric;
  v_discipline_raw numeric;
  v_academic_score numeric(4,2);
  v_skills_score numeric(4,2);
  v_projects_score numeric(4,2);
  v_activities_score numeric(4,2);
  v_discipline_score numeric(4,2);
  v_final_sgi numeric(4,2);
  v_sgi_grade text;
  v_req_id uuid;
BEGIN
  v_wf := public.lock_own_student_workflow(p_workflow_id);

  IF v_wf.workflow_status <> 'ACTIVE' OR NOT v_wf.verification_approved OR NOT v_wf.final_ca_approved THEN
    RAISE EXCEPTION 'Step 06 Verification and Step 07 Final CA & Grades must be approved before SGI Calculation.';
  END IF;

  IF v_wf.sgi_approved THEN
    RAISE EXCEPTION 'SGI Calculation is already finalized.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Another approval request is currently pending for this semester.';
  END IF;

  v_gpa := public.require_valid_sgi_metric(p_gpa, 0, 10, 'gpa');
  v_prev_gpa := public.require_valid_sgi_metric(p_prev_gpa, 0, 10, 'prev_gpa');
  v_cgpa := public.require_valid_sgi_metric(p_cgpa, 0, 10, 'cgpa');
  v_att := public.require_valid_sgi_metric(p_attendance_pct, 0, 100, 'attendance_pct');

  IF LEAST(
       COALESCE(p_credit_courses, 0),
       COALESCE(p_coding_platforms, 0),
       COALESCE(p_normal_courses, 0),
       COALESCE(p_mini_projects, 0),
       COALESCE(p_main_projects, 0),
       COALESCE(p_leader_win, 0),
       COALESCE(p_member_win, 0),
       COALESCE(p_leader_place, 0),
       COALESCE(p_member_place, 0),
       COALESCE(p_participation, 0),
       COALESCE(p_workshop, 0)
     ) < 0 THEN
    RAISE EXCEPTION 'Skill, project, and activity counts must be non-negative integers.';
  END IF;

  IF jsonb_typeof(v_other_projects) <> 'array' THEN
    RAISE EXCEPTION 'p_other_projects must be a JSON array.';
  END IF;

  IF jsonb_array_length(v_other_projects) > 20 THEN
    RAISE EXCEPTION 'At most 20 custom other project entries are permitted.';
  END IF;

  FOR v_other_item IN SELECT value FROM jsonb_array_elements(v_other_projects)
  LOOP
    IF jsonb_typeof(v_other_item) <> 'object' THEN
      RAISE EXCEPTION 'Every custom project entry in p_other_projects must be a JSON object.';
    END IF;
    v_other_count := COALESCE(NULLIF(TRIM(COALESCE(v_other_item->>'count', '')), '')::numeric, 0);
    v_other_points := COALESCE(NULLIF(TRIM(COALESCE(v_other_item->>'points', '')), '')::numeric, 0);
    IF v_other_count < 0 OR v_other_points < 0 THEN
      RAISE EXCEPTION 'Custom project count and points must be non-negative.';
    END IF;
    IF TRIM(COALESCE(v_other_item->>'name', '')) <> '' THEN
      v_other_sum := v_other_sum + (v_other_count * v_other_points);
    END IF;
  END LOOP;

  SELECT *
    INTO v_rule
    FROM public.sgi_rule_versions
   WHERE is_active = TRUE
   ORDER BY version_number DESC
   LIMIT 1;

  -- Authoritative CAT 1-3 aggregation mirroring calculateCatTotals() in sgiRules.ts:
  -- Excludes non-internal subjects, 0-credit subjects, and NIL/unset entries per exam independently.
  SELECT
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat1_state IN ('published', 'absent') THEN COALESCE(cat1_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat1_state IN ('published', 'absent') THEN 100 ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat2_state IN ('published', 'absent') THEN COALESCE(cat2_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat2_state IN ('published', 'absent') THEN 100 ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat3_state IN ('published', 'absent') THEN COALESCE(cat3_marks, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN is_internal AND credits > 0 AND cat3_state IN ('published', 'absent') THEN 100 ELSE 0 END), 0),
    ROUND(COALESCE(AVG(final_ca_marks), 0), 2)
  INTO v_cat1_total, v_cat1_max, v_cat2_total, v_cat2_max, v_cat3_total, v_cat3_max, v_ca_pct
  FROM public.student_subject_records
  WHERE workflow_id = v_wf.id
    AND credit_status = 'ACTIVE';

  v_cat1_avg := CASE WHEN v_cat1_max > 0 THEN ROUND((v_cat1_total / v_cat1_max) * 100.0, 2) ELSE 0.00 END;
  v_cat2_avg := CASE WHEN v_cat2_max > 0 THEN ROUND((v_cat2_total / v_cat2_max) * 100.0, 2) ELSE 0.00 END;
  v_cat3_avg := CASE WHEN v_cat3_max > 0 THEN ROUND((v_cat3_total / v_cat3_max) * 100.0, 2) ELSE 0.00 END;

  v_cat1_out_of_10 := CASE WHEN v_cat1_max > 0 THEN ROUND((v_cat1_total / v_cat1_max) * 10.0, 2) ELSE 0.00 END;
  v_cat2_out_of_10 := CASE WHEN v_cat2_max > 0 THEN ROUND((v_cat2_total / v_cat2_max) * 10.0, 2) ELSE 0.00 END;
  v_cat3_out_of_10 := CASE WHEN v_cat3_max > 0 THEN ROUND((v_cat3_total / v_cat3_max) * 10.0, 2) ELSE 0.00 END;

  -- Exact 0-10 five-pillar formula mirroring calculateSgiBreakdown() in sgiRules.ts
  v_academic_raw :=
    0.15 * v_cat1_out_of_10
    + 0.15 * v_cat2_out_of_10
    + 0.20 * v_cat3_out_of_10
    + 0.25 * v_gpa
    + 0.25 * v_cgpa;

  v_skills_raw := LEAST(
    (3 * COALESCE(p_credit_courses, 0)
     + 3 * COALESCE(p_coding_platforms, 0)
     + 1 * COALESCE(p_normal_courses, 0))::numeric,
    10.0
  );

  IF COALESCE(v_rule.projects_enabled, TRUE) THEN
    v_projects_raw := LEAST(
      (2 * COALESCE(p_mini_projects, 0)
       + 3 * COALESCE(p_main_projects, 0))::numeric + v_other_sum,
      10.0
    );
  ELSE
    v_projects_raw := 0.0;
  END IF;

  v_activities_raw := LEAST(
    3.0 * COALESCE(p_leader_win, 0)
    + 2.5 * COALESCE(p_member_win, 0)
    + 2.5 * COALESCE(p_leader_place, 0)
    + 2.0 * COALESCE(p_member_place, 0)
    + 1.0 * COALESCE(p_participation, 0)
    + 1.0 * COALESCE(p_workshop, 0),
    10.0
  );

  v_att_score := v_att / 20.0;
  IF v_gpa > v_prev_gpa THEN
    v_gpa_score := 5.0;
  ELSIF v_gpa = v_prev_gpa THEN
    v_gpa_score := 3.0;
  ELSE
    v_gpa_score := 1.0;
  END IF;
  v_discipline_raw := LEAST(v_att_score + v_gpa_score, 10.0);

  v_academic_score := ROUND(LEAST(v_academic_raw, 10.0), 2);
  v_skills_score := ROUND(v_skills_raw, 2);
  v_projects_score := ROUND(v_projects_raw, 2);
  v_activities_score := ROUND(v_activities_raw, 2);
  v_discipline_score := ROUND(v_discipline_raw, 2);

  -- Combine 0-10 pillars with active versioned weights (default 0.40, 0.20, 0.10, 0.20, 0.10)
  v_final_sgi := ROUND(
    LEAST(
      v_academic_raw * COALESCE(v_rule.academic_weight, 0.40)
      + v_skills_raw * COALESCE(v_rule.skills_weight, 0.20)
      + v_projects_raw * COALESCE(v_rule.projects_weight, 0.10)
      + v_activities_raw * COALESCE(v_rule.activities_weight, 0.20)
      + v_discipline_raw * COALESCE(v_rule.discipline_weight, 0.10),
      10.00
    ),
    2
  );

  -- Exact SGI 1.0 grade thresholds mirroring getSgiGradeLabel() in sgiRules.ts
  v_sgi_grade := CASE
    WHEN v_final_sgi >= 9.0 THEN 'O (Excellent)'
    WHEN v_final_sgi >= 8.0 THEN 'A (Very Good)'
    WHEN v_final_sgi >= 7.0 THEN 'B (Good)'
    WHEN v_final_sgi >= 6.0 THEN 'C (Average)'
    ELSE 'D (Needs Improvement)'
  END;

  INSERT INTO public.student_academics (
    student_id, roll_no, academic_year_label, semester_no,
    cat1_avg, cat2_avg, cat3_avg, ca_percent,
    prev_gpa, gpa, cgpa, attendance_pct,
    academic_score, skills_score, projects_score, activities_score, discipline_score,
    final_sgi, sgi_grade, rule_version, approval_status, workflow_id, updated_at
  ) VALUES (
    v_wf.student_id, v_wf.roll_no, v_wf.academic_year_label, v_wf.semester_no,
    v_cat1_avg, v_cat2_avg, v_cat3_avg, v_ca_pct,
    v_prev_gpa, v_gpa, v_cgpa, v_att,
    v_academic_score, v_skills_score, v_projects_score, v_activities_score, v_discipline_score,
    v_final_sgi, v_sgi_grade, COALESCE(v_rule.version_number, 1), 'PENDING', v_wf.id, NOW()
  )
  ON CONFLICT (student_id, semester_no) DO UPDATE
  SET academic_year_label = EXCLUDED.academic_year_label,
      cat1_avg = EXCLUDED.cat1_avg,
      cat2_avg = EXCLUDED.cat2_avg,
      cat3_avg = EXCLUDED.cat3_avg,
      ca_percent = EXCLUDED.ca_percent,
      prev_gpa = EXCLUDED.prev_gpa,
      gpa = EXCLUDED.gpa,
      cgpa = EXCLUDED.cgpa,
      attendance_pct = EXCLUDED.attendance_pct,
      academic_score = EXCLUDED.academic_score,
      skills_score = EXCLUDED.skills_score,
      projects_score = EXCLUDED.projects_score,
      activities_score = EXCLUDED.activities_score,
      discipline_score = EXCLUDED.discipline_score,
      final_sgi = EXCLUDED.final_sgi,
      sgi_grade = EXCLUDED.sgi_grade,
      rule_version = EXCLUDED.rule_version,
      approval_status = 'PENDING',
      workflow_id = EXCLUDED.workflow_id,
      updated_at = NOW();

  UPDATE public.student_semester_workflows
     SET sgi_submitted = TRUE,
         updated_at = NOW()
   WHERE id = v_wf.id;

  INSERT INTO public.academic_approval_requests (
    workflow_id, student_id, semester_no, approval_type,
    payload, status, student_remarks, assigned_mentor_id
  ) VALUES (
    v_wf.id,
    v_wf.student_id,
    v_wf.semester_no,
    'SGI_CALCULATION',
    jsonb_build_object(
      'academic_score', v_academic_score,
      'skills_score', v_skills_score,
      'projects_score', v_projects_score,
      'activities_score', v_activities_score,
      'discipline_score', v_discipline_score,
      'final_sgi', v_final_sgi,
      'sgi_grade', v_sgi_grade,
      'rule_version', COALESCE(v_rule.version_number, 1)
    ),
    'PENDING',
    NULLIF(TRIM(COALESCE(p_remarks, '')), ''),
    v_wf.assigned_mentor_id
  )
  RETURNING id INTO v_req_id;

  PERFORM public.emit_workflow_notification(
    v_wf.assigned_mentor_id,
    'mentor',
    'ACADEMIC_APPROVAL',
    v_req_id::text,
    'sgi-calc:' || v_req_id::text,
    'Final SGI Approval Required',
    v_wf.roll_no || ' submitted Step 08 SGI Calculation (' || v_final_sgi::text || '/10) for Semester ' || v_wf.semester_no::text || '.',
    'ACADEMIC_APPROVAL',
    '/mentor/approvals'
  );

  RETURN jsonb_build_object(
    'request_id', v_req_id,
    'academic_score', v_academic_score,
    'skills_score', v_skills_score,
    'projects_score', v_projects_score,
    'activities_score', v_activities_score,
    'discipline_score', v_discipline_score,
    'final_sgi', v_final_sgi,
    'sgi_grade', v_sgi_grade,
    'rule_version', COALESCE(v_rule.version_number, 1),
    'status', 'PENDING'
  );
END;
$$;

-- Mentor / Admin Decision on All Academic Workflow Approval Requests (Atomic, Zero Silent Skips)
CREATE OR REPLACE FUNCTION public.decide_academic_approval(
  p_request_id uuid,
  p_decision text,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_req public.academic_approval_requests%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_decision text := UPPER(TRIM(COALESCE(p_decision, '')));
  v_remarks text := TRIM(COALESCE(p_remarks, ''));
  v_del_ids uuid[];
  v_add_ids uuid[];
  v_del_len integer := 0;
  v_add_len integer := 0;
  v_matched integer := 0;
  v_pending_add_count integer := 0;
  v_conflict_count integer := 0;
  v_invalid_ca integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF v_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'Decision must be APPROVE or REJECT.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  SELECT * INTO v_req FROM public.academic_approval_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'Academic approval request not found.';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Approval request has already been decided (%).', v_req.status;
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = v_req.workflow_id FOR UPDATE;
  SELECT * INTO v_student FROM public.profiles WHERE id = v_wf.student_id;

  IF v_caller.role = 'mentor' THEN
    IF v_wf.assigned_mentor_id IS DISTINCT FROM v_caller.id
       OR v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentors may only approve requests for their assigned students.';
    END IF;
  END IF;

  IF v_decision = 'REJECT' AND LENGTH(v_remarks) < 3 THEN
    RAISE EXCEPTION 'Rejection remarks (minimum 3 characters) are required.';
  END IF;

  IF v_req.approval_type = 'SEMESTER_REGISTRATION' THEN
    IF v_decision = 'APPROVE' THEN
      -- Populate active curriculum subjects for this cohort without ON CONFLICT DO NOTHING
      IF EXISTS (
        SELECT 1 FROM public.student_subject_records s
         WHERE s.workflow_id = v_wf.id AND s.credit_status <> 'REMOVED'
      ) THEN
        RAISE EXCEPTION 'Workflow already contains active subject records.';
      END IF;

      INSERT INTO public.student_subject_records (
        workflow_id, student_id, semester_no, subject_id,
        code, full_name, short_name, subject_type, credits,
        category, is_internal, credit_status, is_historical_legacy
      )
      SELECT
        v_wf.id,
        v_wf.student_id,
        v_wf.semester_no,
        subj.id,
        UPPER(TRIM(subj.code)),
        subj.full_name,
        subj.short_name,
        subj.subject_type,
        subj.credits,
        'CORE',
        TRUE,
        'ACTIVE',
        FALSE
      FROM public.subjects subj
      WHERE subj.is_active = TRUE
        AND UPPER(subj.department) = UPPER(v_wf.department)
        AND subj.semester_no = v_wf.semester_no
        AND (UPPER(subj.batch_no) = UPPER(v_wf.batch_no) OR UPPER(subj.batch_no) = 'ALL');

      UPDATE public.student_semester_workflows
         SET workflow_status = 'ACTIVE',
             registration_approved = TRUE,
             registration_rejected_reason = NULL,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET workflow_status = 'REJECTED',
             registration_approved = FALSE,
             registration_rejected_reason = v_remarks,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'CREDIT_SUBJECTS' THEN
    v_del_ids := ARRAY(
      SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'deletion_ids', '[]'::jsonb)) AS elem
    );
    v_add_ids := ARRAY(
      SELECT elem::uuid FROM jsonb_array_elements_text(COALESCE(v_req.payload->'addition_ids', '[]'::jsonb)) AS elem
    );
    v_del_len := cardinality(COALESCE(v_del_ids, '{}'::uuid[]));
    v_add_len := cardinality(COALESCE(v_add_ids, '{}'::uuid[]));

    IF v_decision = 'APPROVE' THEN
      -- 1) Lock and verify ALL deletions atomically
      IF v_del_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_del_ids) AND credit_status = 'PENDING_DELETION'
         FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_del_len THEN
          RAISE EXCEPTION 'Credit subject approval aborted: pending deletion record mismatch.';
        END IF;

        UPDATE public.student_subject_records
           SET credit_status = 'REMOVED',
               updated_at = NOW()
         WHERE workflow_id = v_wf.id
           AND id = ANY(v_del_ids)
           AND credit_status = 'PENDING_DELETION';
      END IF;

      -- 2) Lock and verify ALL additions atomically (NO ON CONFLICT DO NOTHING!)
      SELECT COUNT(*)::integer
        INTO v_pending_add_count
        FROM public.student_subject_records
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_ADDITION';

      IF v_pending_add_count <> v_add_len THEN
        RAISE EXCEPTION 'Credit subject approval aborted: expected % pending addition(s), found %.', v_add_len, v_pending_add_count;
      END IF;

      IF v_add_len > 0 THEN
        PERFORM id FROM public.student_subject_records
         WHERE workflow_id = v_wf.id AND id = ANY(v_add_ids) AND credit_status = 'PENDING_ADDITION'
         FOR UPDATE;
        GET DIAGNOSTICS v_matched = ROW_COUNT;
        IF v_matched <> v_add_len THEN
          RAISE EXCEPTION 'Credit subject approval aborted: addition IDs missing or stale.';
        END IF;

        SELECT COUNT(*)::integer
          INTO v_conflict_count
          FROM public.student_subject_records pending_row
          JOIN public.student_subject_records active_row
            ON active_row.workflow_id = pending_row.workflow_id
           AND UPPER(active_row.code) = UPPER(pending_row.code)
           AND active_row.credit_status = 'ACTIVE'
         WHERE pending_row.id = ANY(v_add_ids);

        IF v_conflict_count > 0 THEN
          RAISE EXCEPTION 'Credit subject approval aborted: subject code conflict with active subject.';
        END IF;

        UPDATE public.student_subject_records
           SET credit_status = 'ACTIVE',
               updated_at = NOW()
         WHERE workflow_id = v_wf.id
           AND id = ANY(v_add_ids)
           AND credit_status = 'PENDING_ADDITION';
      END IF;

      UPDATE public.student_semester_workflows
         SET credit_subjects_approved = TRUE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      -- Reject: restore pending deletions to ACTIVE and purge pending additions
      DELETE FROM public.student_subject_records
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_ADDITION';

      UPDATE public.student_subject_records
         SET credit_status = 'ACTIVE',
             updated_at = NOW()
       WHERE workflow_id = v_wf.id
         AND credit_status = 'PENDING_DELETION';

      UPDATE public.student_semester_workflows
         SET credit_subjects_submitted = FALSE,
             credit_subjects_approved = FALSE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'VERIFICATION' THEN
    IF v_decision = 'APPROVE' THEN
      IF NOT (v_wf.cat1_saved AND v_wf.cat2_saved AND v_wf.cat3_saved AND v_wf.credit_subjects_approved) THEN
        RAISE EXCEPTION 'Cannot approve Verification before CAT 1-3 and Credit Subjects are completed.';
      END IF;
      UPDATE public.student_semester_workflows
         SET verification_approved = TRUE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET verification_submitted = FALSE,
             verification_approved = FALSE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'FINAL_CA_GRADES' THEN
    IF v_decision = 'APPROVE' THEN
      SELECT COUNT(*)::integer
        INTO v_invalid_ca
        FROM public.student_subject_records s
       WHERE s.workflow_id = v_wf.id
         AND s.credit_status = 'ACTIVE'
         AND (
           s.final_ca_marks IS NULL
           OR s.final_ca_marks < 0
           OR s.final_ca_marks > 100
           OR s.grade IS NULL
           OR s.grade NOT IN ('S', 'A+', 'A', 'B+', 'B', 'C+', 'C', 'U', 'SC', 'AB', 'WH', 'WC')
         );

      IF v_invalid_ca > 0 THEN
        RAISE EXCEPTION 'Cannot approve Final CA & Grades: % active subject(s) have missing/invalid CA marks or grades.', v_invalid_ca;
      END IF;

      UPDATE public.student_semester_workflows
         SET final_ca_approved = TRUE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_semester_workflows
         SET final_ca_submitted = FALSE,
             final_ca_approved = FALSE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;

  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
    IF v_decision = 'APPROVE' THEN
      UPDATE public.student_academics
         SET approval_status = 'VERIFIED',
             finalized_at = NOW(),
             updated_at = NOW()
       WHERE student_id = v_wf.student_id
         AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_approved = TRUE,
             workflow_status = 'FINALIZED',
             finalized_at = NOW(),
             updated_at = NOW()
       WHERE id = v_wf.id;
    ELSE
      UPDATE public.student_academics
         SET approval_status = 'REJECTED',
             updated_at = NOW()
       WHERE student_id = v_wf.student_id
         AND semester_no = v_wf.semester_no;

      UPDATE public.student_semester_workflows
         SET sgi_submitted = FALSE,
             sgi_approved = FALSE,
             updated_at = NOW()
       WHERE id = v_wf.id;
    END IF;
  END IF;

  UPDATE public.academic_approval_requests
     SET status = CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END,
         reviewed_by_id = v_caller.id,
         reviewer_role = v_caller.role,
         reviewer_remarks = NULLIF(v_remarks, ''),
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    v_decision || '_' || v_req.approval_type,
    'ACADEMIC_APPROVAL',
    v_req.id::text,
    COALESCE(NULLIF(v_remarks, ''), v_decision || ' ' || v_req.approval_type),
    jsonb_build_object('workflow_id', v_wf.id, 'semester_no', v_wf.semester_no)
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id,
    'student',
    'ACADEMIC_APPROVAL',
    v_req.id::text,
    'acad-dec:' || v_req.id::text || ':' || v_decision,
    'Semester ' || v_wf.semester_no::text || ' ' || REPLACE(v_req.approval_type, '_', ' ') || ' ' ||
      CASE WHEN v_decision = 'APPROVE' THEN 'Approved' ELSE 'Rejected' END,
    COALESCE(NULLIF(v_remarks, ''), 'Reviewed by ' || v_caller.name || '.'),
    'ACADEMIC_APPROVAL',
    '/student/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'workflow_id', v_wf.id,
    'approval_type', v_req.approval_type,
    'status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END
  );
END;
$$;

-- Student withdraws own PENDING approval request safely
CREATE OR REPLACE FUNCTION public.withdraw_academic_approval(
  p_request_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_req public.academic_approval_requests%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_req FROM public.academic_approval_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL OR v_req.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'Academic approval request not found for current student.';
  END IF;

  IF v_req.status <> 'PENDING' THEN
    RAISE EXCEPTION 'Only PENDING approval requests can be withdrawn.';
  END IF;

  v_wf := public.lock_own_student_workflow(v_req.workflow_id);

  UPDATE public.academic_approval_requests
     SET status = 'WITHDRAWN',
         reviewer_remarks = NULLIF(TRIM(COALESCE(p_reason, '')), ''),
         reviewed_at = NOW(),
         updated_at = NOW()
   WHERE id = v_req.id;

  IF v_req.approval_type = 'SEMESTER_REGISTRATION' THEN
    UPDATE public.student_semester_workflows
       SET workflow_status = 'REJECTED',
           registration_approved = FALSE,
           registration_rejected_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Withdrawn by student'),
           updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'CREDIT_SUBJECTS' THEN
    DELETE FROM public.student_subject_records
     WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_ADDITION';
    UPDATE public.student_subject_records
       SET credit_status = 'ACTIVE', updated_at = NOW()
     WHERE workflow_id = v_wf.id AND credit_status = 'PENDING_DELETION';
    UPDATE public.student_semester_workflows
       SET credit_subjects_submitted = FALSE, updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'VERIFICATION' THEN
    UPDATE public.student_semester_workflows
       SET verification_submitted = FALSE, updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'FINAL_CA_GRADES' THEN
    UPDATE public.student_semester_workflows
       SET final_ca_submitted = FALSE, updated_at = NOW()
     WHERE id = v_wf.id;
  ELSIF v_req.approval_type = 'SGI_CALCULATION' THEN
    UPDATE public.student_semester_workflows
       SET sgi_submitted = FALSE, updated_at = NOW()
     WHERE id = v_wf.id;
  END IF;

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'status', 'WITHDRAWN'
  );
END;
$$;

-- Authorized, audited workflow reopening (only Active Admin or Assigned Mentor; increments reopened_count)
CREATE OR REPLACE FUNCTION public.reopen_student_semester_step(
  p_workflow_id uuid,
  p_step text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_step text := UPPER(TRIM(COALESCE(p_step, '')));
  v_reason text := TRIM(COALESCE(p_reason, ''));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF v_step NOT IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES', 'SGI_CALCULATION') THEN
    RAISE EXCEPTION 'Reopen step must be CAT_MARKS, CREDIT_SUBJECTS, VERIFICATION, FINAL_CA_GRADES, or SGI_CALCULATION.';
  END IF;

  IF LENGTH(v_reason) < 5 THEN
    RAISE EXCEPTION 'A reopen reason of at least 5 characters is required.';
  END IF;

  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required to reopen workflow steps.';
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = p_workflow_id FOR UPDATE;
  IF v_wf.id IS NULL OR NOT v_wf.registration_approved THEN
    RAISE EXCEPTION 'Approved semester workflow not found.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = v_wf.student_id;

  IF v_caller.role = 'mentor' THEN
    IF v_wf.assigned_mentor_id IS DISTINCT FROM v_caller.id
       OR v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentors may only reopen workflows of their assigned students.';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.academic_approval_requests r
     WHERE r.workflow_id = v_wf.id AND r.status = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'Decide or withdraw pending approval requests before reopening workflow steps.';
  END IF;

  UPDATE public.student_semester_workflows
     SET workflow_status = 'ACTIVE',
         finalized_at = NULL,
         reopened_count = v_wf.reopened_count + 1,
         last_reopened_by = v_caller.id,
         last_reopened_reason = v_reason,
         last_reopened_at = NOW(),
         cat1_saved                = CASE WHEN v_step = 'CAT_MARKS' THEN FALSE ELSE cat1_saved END,
         cat2_saved                = CASE WHEN v_step = 'CAT_MARKS' THEN FALSE ELSE cat2_saved END,
         cat3_saved                = CASE WHEN v_step = 'CAT_MARKS' THEN FALSE ELSE cat3_saved END,
         credit_subjects_submitted = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS') THEN FALSE ELSE credit_subjects_submitted END,
         credit_subjects_approved  = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS') THEN FALSE ELSE credit_subjects_approved END,
         verification_submitted    = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION') THEN FALSE ELSE verification_submitted END,
         verification_approved     = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION') THEN FALSE ELSE verification_approved END,
         final_ca_submitted        = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN FALSE ELSE final_ca_submitted END,
         final_ca_approved         = CASE WHEN v_step IN ('CAT_MARKS', 'CREDIT_SUBJECTS', 'VERIFICATION', 'FINAL_CA_GRADES') THEN FALSE ELSE final_ca_approved END,
         sgi_submitted             = FALSE,
         sgi_approved              = FALSE,
         updated_at                = NOW()
   WHERE id = v_wf.id;

  UPDATE public.student_academics
     SET approval_status = 'PENDING',
         finalized_at = NULL,
         updated_at = NOW()
   WHERE student_id = v_wf.student_id
     AND semester_no = v_wf.semester_no;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, previous_value, updated_value
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    'REOPEN_SEMESTER_WORKFLOW',
    'SEMESTER_WORKFLOW',
    v_wf.id::text,
    v_reason,
    jsonb_build_object('workflow_status', v_wf.workflow_status, 'reopened_count', v_wf.reopened_count),
    jsonb_build_object('reopened_step', v_step, 'reopened_count', v_wf.reopened_count + 1)
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf.id,
    'reopened_step', v_step,
    'reopened_count', v_wf.reopened_count + 1
  );
END;
$$;

-- ============================================================================
-- 6. Row-Level Security Policies (All 0009 Tables)
-- ============================================================================
ALTER TABLE public.student_registration_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_registration_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_semester_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_subject_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_approval_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stu_reg_app_select ON public.student_registration_applications;
CREATE POLICY stu_reg_app_select ON public.student_registration_applications
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND assigned_mentor_id = auth.uid()
    )
    OR (profile_id = auth.uid())
  );

DROP POLICY IF EXISTS stu_reg_audit_select ON public.student_registration_audit_logs;
CREATE POLICY stu_reg_audit_select ON public.student_registration_audit_logs
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR EXISTS (
      SELECT 1 FROM public.student_registration_applications a
       WHERE a.id = student_registration_audit_logs.application_id
         AND public.current_active_sgi_role() = 'mentor'
         AND a.assigned_mentor_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS stu_sem_wf_select ON public.student_semester_workflows;
CREATE POLICY stu_sem_wf_select ON public.student_semester_workflows
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR student_id = auth.uid()
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND assigned_mentor_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = student_semester_workflows.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS stu_subj_rec_select ON public.student_subject_records;
CREATE POLICY stu_subj_rec_select ON public.student_subject_records
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR student_id = auth.uid()
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = student_subject_records.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS acad_req_select ON public.academic_approval_requests;
CREATE POLICY acad_req_select ON public.academic_approval_requests
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR student_id = auth.uid()
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND assigned_mentor_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = academic_approval_requests.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

-- ============================================================================
-- 7. Explicit Privilege Reset & Minimum Required GRANTs (Table + Column + RPC)
-- ============================================================================
-- Preserve postgres and explicit minimum grants for service_role & authenticated.
REVOKE ALL ON TABLE
  public.student_registration_applications,
  public.student_registration_audit_logs,
  public.student_semester_workflows,
  public.student_subject_records,
  public.academic_approval_requests
FROM PUBLIC, anon, authenticated, service_role;

-- Service role needs full table access for Edge Functions & SECURITY DEFINER flows
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.student_registration_applications,
  public.student_registration_audit_logs,
  public.student_semester_workflows,
  public.student_subject_records,
  public.academic_approval_requests
TO service_role;

-- Authenticated clients read via RLS; mutations MUST go through hardened RPCs
GRANT SELECT ON TABLE
  public.student_registration_applications,
  public.student_registration_audit_logs,
  public.student_semester_workflows,
  public.student_subject_records,
  public.academic_approval_requests
TO authenticated;

-- Update column-level profile update grant to permit post-approval signature_path upload
REVOKE UPDATE ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (name, phone, avatar_url, signature_path, profile_completed, updated_at)
  ON public.profiles TO authenticated;

-- Reset function execution grants cleanly before granting minimum callers
REVOKE ALL ON FUNCTION public.tg_protect_profile_privilege_columns() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tg_enforce_academic_workflow_invariants() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.resolve_login_profile_for_broker(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.resolve_batch_mentor_for_registration(text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.emit_workflow_notification(uuid, text, text, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.lookup_rejected_registration_for_resubmit(text, text, text, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_or_resubmit_student_registration_record(uuid, text, text, text, text, text, date, text, text, text, text, text, text, text, text, integer, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.admin_assign_registration_mentor(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.decide_student_registration_application(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.mark_student_registration_auth_activated(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.get_student_registration_status_summary(text, text, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.lock_own_student_workflow(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.register_student_semester(integer, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_credit_subjects_step(uuid, jsonb, uuid[], text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.save_student_cat_marks(uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_verification_step(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.require_valid_sgi_metric(numeric, numeric, numeric, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.withdraw_academic_approval(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Service-role-exclusive RPCs
GRANT EXECUTE ON FUNCTION public.resolve_login_profile_for_broker(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.resolve_batch_mentor_for_registration(text, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.lookup_rejected_registration_for_resubmit(text, text, text, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.submit_or_resubmit_student_registration_record(uuid, text, text, text, text, text, date, text, text, text, text, text, text, text, text, integer, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.decide_student_registration_application(uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_student_registration_auth_activated(uuid, uuid, boolean, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_student_registration_status_summary(text, text, date) TO service_role;

-- Authenticated user RPCs (authorization & ownership strictly verified inside each RPC)
GRANT EXECUTE ON FUNCTION public.admin_assign_registration_mentor(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_student_semester(integer, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_credit_subjects_step(uuid, jsonb, uuid[], text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_student_cat_marks(uuid, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_verification_step(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_final_ca_and_grades(uuid, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_sgi_calculation(uuid, numeric, numeric, numeric, numeric, integer, integer, integer, integer, integer, jsonb, integer, integer, integer, integer, integer, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_academic_approval(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;
