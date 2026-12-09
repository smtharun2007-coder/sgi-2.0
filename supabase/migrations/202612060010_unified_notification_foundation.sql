-- ============================================================================
-- SGI 2.0 — 0010: Unified Notification System Foundation (Stage 1)
-- Depends on 202612060001–202612060009 (does NOT modify any prior migration).
--
-- Scope (Stage 1 Local Database & Privacy Foundation Only):
--   1. Notification RLS Privacy Fix (`recipient_id = auth.uid()` strictly;
--      removes cross-user Admin read/update visibility on `public.notifications`).
--   2. Nullable `read_at timestamptz` column + `tg_notifications_sync_read_at`
--      trigger (`is_read` transition sets/preserves/clears `read_at`).
--   3. `public.push_subscriptions` table (no `anon` / `authenticated` access;
--      `p256dh` & `auth` restricted strictly to `service_role`).
--   4. `public.user_notification_preferences` table (`push_enabled` and
--      `push_categories` control external push only; website records remain compulsory).
--   5. `public.notification_push_deliveries` transactional outbox + enqueue trigger.
--   6. Missing notification coverage (`reopen_student_semester_step` student alert,
--      unassigned registration alert to Active Admins) and `target_path` fixes
--      matching React Router definitions (`/dashboard`, `/academics/semester/:semNo`).
-- ============================================================================

-- ============================================================================
-- 1. Notifications Privacy RLS Fix & `read_at` Lifecycle
-- ============================================================================
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS read_at timestamptz;

-- Backfill any pre-existing read rows idempotently only when `read_at` is NULL
UPDATE public.notifications
   SET read_at = COALESCE(read_at, created_at, NOW())
 WHERE is_read = TRUE
   AND read_at IS NULL;

-- Replace 0003/0008 permissive policy that previously allowed Admin cross-user reads
DROP POLICY IF EXISTS notifications_select_update ON public.notifications;
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
DROP POLICY IF EXISTS notifications_update_own ON public.notifications;

CREATE POLICY notifications_select_own ON public.notifications
  FOR SELECT TO authenticated
  USING (
    recipient_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  );

CREATE POLICY notifications_update_own ON public.notifications
  FOR UPDATE TO authenticated
  USING (
    recipient_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  )
  WITH CHECK (
    recipient_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  );

-- Re-affirm least-privilege column grants (SELECT + UPDATE(is_read) only)
REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.notifications TO authenticated;
GRANT UPDATE (is_read) ON public.notifications TO authenticated;

-- Automatically synchronize `read_at` from authoritative `is_read` state:
--   - unread -> read: sets `read_at = NOW()`
--   - already read -> read retry: preserves original `read_at`
--   - read -> unread: clears `read_at = NULL`
-- Trigger runs SECURITY INVOKER so it adds zero privilege elevation.
CREATE OR REPLACE FUNCTION public.tg_notifications_sync_read_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_read = TRUE THEN
      NEW.read_at := COALESCE(NEW.read_at, NOW());
    ELSE
      NEW.read_at := NULL;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.is_read = TRUE THEN
    IF OLD.is_read = FALSE THEN
      NEW.read_at := NOW();
    ELSE
      NEW.read_at := COALESCE(OLD.read_at, NOW());
    END IF;
  ELSE
    NEW.read_at := NULL;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notifications_sync_read_at ON public.notifications;
CREATE TRIGGER trg_notifications_sync_read_at
  BEFORE INSERT OR UPDATE ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_notifications_sync_read_at();

-- ============================================================================
-- 2. Push Subscriptions Table (Service-Role Managed; Secrets Never Exposed)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint          text NOT NULL UNIQUE,
  p256dh            text NOT NULL,
  auth              text NOT NULL,
  user_agent        text,
  device_label      text,
  platform          text,
  is_active         boolean NOT NULL DEFAULT TRUE,
  failed_count      integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  expires_at        timestamptz,
  last_delivered_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT NOW(),
  updated_at        timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_push_sub_endpoint_https CHECK (
    endpoint ~ '^https://'
    AND LENGTH(TRIM(endpoint)) BETWEEN 16 AND 2048
  ),
  CONSTRAINT chk_push_sub_p256dh_nonempty CHECK (LENGTH(TRIM(p256dh)) >= 16),
  CONSTRAINT chk_push_sub_auth_nonempty CHECK (LENGTH(TRIM(auth)) >= 8)
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user_active
  ON public.push_subscriptions (user_id, is_active, updated_at DESC);

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

-- Zero anon/authenticated privileges so `p256dh` & `auth` secrets are never
-- client-readable and endpoints cannot be hijacked via direct REST writes.
REVOKE ALL ON TABLE public.push_subscriptions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO service_role;

-- ============================================================================
-- 3. User Notification Preferences Table (External Push Preferences Only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.user_notification_preferences (
  user_id               uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  push_enabled          boolean NOT NULL DEFAULT TRUE,
  website_sound_enabled boolean NOT NULL DEFAULT FALSE,
  push_categories       jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at            timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_user_notif_prefs_categories_object CHECK (jsonb_typeof(push_categories) = 'object')
);

ALTER TABLE public.user_notification_preferences ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_notif_prefs_own_select ON public.user_notification_preferences;
CREATE POLICY user_notif_prefs_own_select ON public.user_notification_preferences
  FOR SELECT TO authenticated
  USING (
    user_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  );

DROP POLICY IF EXISTS user_notif_prefs_own_insert ON public.user_notification_preferences;
CREATE POLICY user_notif_prefs_own_insert ON public.user_notification_preferences
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  );

DROP POLICY IF EXISTS user_notif_prefs_own_update ON public.user_notification_preferences;
CREATE POLICY user_notif_prefs_own_update ON public.user_notification_preferences
  FOR UPDATE TO authenticated
  USING (
    user_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  )
  WITH CHECK (
    user_id = auth.uid()
    AND public.current_sgi_role() IS NOT NULL
  );

REVOKE ALL ON TABLE public.user_notification_preferences FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_notification_preferences TO service_role;
GRANT SELECT ON TABLE public.user_notification_preferences TO authenticated;
GRANT INSERT (user_id, push_enabled, website_sound_enabled, push_categories, updated_at)
  ON public.user_notification_preferences TO authenticated;
GRANT UPDATE (push_enabled, website_sound_enabled, push_categories, updated_at)
  ON public.user_notification_preferences TO authenticated;

-- ============================================================================
-- 4. Push Delivery Transactional Outbox (`notification_push_deliveries`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.notification_push_deliveries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id  uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES public.push_subscriptions(id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'EXPIRED_ENDPOINT')),
  attempt_count    integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at  timestamptz NOT NULL DEFAULT NOW(),
  locked_at        timestamptz,
  sent_at          timestamptz,
  last_http_status integer,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT NOW(),
  updated_at       timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_push_delivery_notif_sub UNIQUE (notification_id, subscription_id)
);

CREATE INDEX IF NOT EXISTS idx_push_deliveries_due
  ON public.notification_push_deliveries (status, next_attempt_at)
  WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_push_deliveries_processing_lock
  ON public.notification_push_deliveries (locked_at)
  WHERE status = 'PROCESSING';

CREATE INDEX IF NOT EXISTS idx_push_deliveries_subscription
  ON public.notification_push_deliveries (subscription_id, status);

ALTER TABLE public.notification_push_deliveries ENABLE ROW LEVEL SECURITY;

-- Outbox queue is strictly service_role only (zero anon/authenticated access)
REVOKE ALL ON TABLE public.notification_push_deliveries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_push_deliveries TO service_role;

-- ============================================================================
-- 5. Transactional Push Enqueue Trigger (`tg_enqueue_notification_push_deliveries`)
-- ============================================================================
-- Runs AFTER INSERT on `public.notifications` inside the same ACID transaction.
-- SECURITY DEFINER (owned by `postgres`, search_path = pg_catalog, public, pg_temp)
-- because institutional inserts invoked inside SECURITY DEFINER workflow RPCs or
-- service_role Edge Functions must read `push_subscriptions` / `user_notification_preferences`
-- and insert into service-role-only `notification_push_deliveries`.
-- Never called directly by clients (all privileges revoked via REVOKE ALL below).
-- Never performs external HTTP calls; never inserts duplicate `notifications` rows.
-- Preference defaults when absent or partially populated:
--   - Missing `user_notification_preferences` row -> `push_enabled = TRUE`, `push_categories = '{}'::jsonb` (push allowed)
--   - Category only suppressed when key matching `NEW.category` or `NEW.notification_type` is explicitly `false`.
CREATE OR REPLACE FUNCTION public.tg_enqueue_notification_push_deliveries()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_pref public.user_notification_preferences%ROWTYPE;
  v_push_enabled boolean := TRUE;
  v_push_categories jsonb := '{}'::jsonb;
BEGIN
  -- Never enqueue anonymous/broadcast records without a concrete verified recipient
  IF NEW.recipient_id IS NULL OR NEW.recipient_role = 'all' THEN
    RETURN NEW;
  END IF;

  SELECT *
    INTO v_pref
    FROM public.user_notification_preferences p
   WHERE p.user_id = NEW.recipient_id;

  IF FOUND THEN
    v_push_enabled := COALESCE(v_pref.push_enabled, TRUE);
    v_push_categories := COALESCE(v_pref.push_categories, '{}'::jsonb);
  END IF;

  -- External push opt-out suppresses ONLY outbox delivery rows, never `public.notifications`
  IF NOT v_push_enabled THEN
    RETURN NEW;
  END IF;

  IF (v_push_categories ? NEW.category AND LOWER(COALESCE(v_push_categories->>NEW.category, '')) = 'false')
     OR (v_push_categories ? NEW.notification_type AND LOWER(COALESCE(v_push_categories->>NEW.notification_type, '')) = 'false') THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.notification_push_deliveries (
    notification_id,
    subscription_id,
    status,
    next_attempt_at
  )
  SELECT
    NEW.id,
    s.id,
    'PENDING',
    NOW()
  FROM public.push_subscriptions s
  WHERE s.user_id = NEW.recipient_id
    AND s.is_active = TRUE
    AND (s.expires_at IS NULL OR s.expires_at > NOW())
  ON CONFLICT (notification_id, subscription_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enqueue_notification_push_deliveries ON public.notifications;
CREATE TRIGGER trg_enqueue_notification_push_deliveries
  AFTER INSERT ON public.notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_enqueue_notification_push_deliveries();

-- ============================================================================
-- 6. Forward-Only Notification Event Coverage & Target Route Corrections
-- ============================================================================

-- 6A. Fix `target_path` `/student/dashboard` -> `/dashboard` in `mark_student_registration_auth_activated`
-- Intended caller: service_role (`review-student-registration` Edge Function).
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
      '/dashboard'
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

-- 6B. Add Unassigned Registration Admin Alert in `submit_or_resubmit_student_registration_record`
-- Intended caller: service_role (`student-register` Edge Function).
-- Notifies all Active Admins (`role = 'admin' AND account_status = 'Active'`) with stable
-- per-application dedupe key `stu-reg-unassigned:<app_id>` when `v_mentor_id IS NULL`.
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
  v_admin record;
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
  ELSE
    -- Alert Active Admins when cohort mentor mapping is absent or ambiguous
    FOR v_admin IN
      SELECT p.id
        FROM public.profiles p
       WHERE p.role = 'admin'
         AND p.account_status = 'Active'
       ORDER BY p.id
    LOOP
      PERFORM public.emit_workflow_notification(
        v_admin.id,
        'admin',
        'REGISTRATION',
        v_new_app_id::text,
        'stu-reg-unassigned:' || v_new_app_id::text,
        'Unassigned Student Registration Alert',
        v_name || ' (' || v_roll || ') submitted registration attempt #' || v_attempt::text || ' with no matched batch mentor.',
        'REGISTRATION',
        '/admin/users'
      );
    END LOOP;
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

-- 6C. Fix `target_path` `/student/academics/semester/...` -> `/academics/semester/...` in `decide_academic_approval`
-- Intended caller: authenticated (verified Active Admin or assigned Active Mentor).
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
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'request_id', v_req.id,
    'workflow_id', v_wf.id,
    'approval_type', v_req.approval_type,
    'status', CASE WHEN v_decision = 'APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END
  );
END;
$$;

-- 6D. Notify student atomically when authorized workflow step is reopened
-- Intended caller: authenticated (verified Active Admin or assigned Active Mentor).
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
  v_next_reopen integer := 0;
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

  v_next_reopen := v_wf.reopened_count + 1;

  UPDATE public.student_semester_workflows
     SET workflow_status = 'ACTIVE',
         finalized_at = NULL,
         reopened_count = v_next_reopen,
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
    jsonb_build_object('reopened_step', v_step, 'reopened_count', v_next_reopen)
  );

  PERFORM public.emit_workflow_notification(
    v_wf.student_id,
    'student',
    'ACADEMIC_APPROVAL',
    v_wf.id::text,
    'sem-reopen:' || v_wf.id::text || ':' || v_next_reopen::text,
    'Semester ' || v_wf.semester_no::text || ' Workflow Reopened',
    'Step ' || REPLACE(v_step, '_', ' ') || ' was reopened by ' || v_caller.name || '. Reason: ' || v_reason,
    'ACADEMIC_APPROVAL',
    '/academics/semester/' || v_wf.semester_no::text
  );

  RETURN jsonb_build_object(
    'workflow_id', v_wf.id,
    'reopened_step', v_step,
    'reopened_count', v_next_reopen
  );
END;
$$;

-- ============================================================================
-- 7. Explicit Function Privilege Resets & Minimum EXECUTE Grants
-- ============================================================================
REVOKE ALL ON FUNCTION public.tg_notifications_sync_read_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.tg_enqueue_notification_push_deliveries() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.mark_student_registration_auth_activated(uuid, uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mark_student_registration_auth_activated(uuid, uuid, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.submit_or_resubmit_student_registration_record(uuid, text, text, text, text, text, date, text, text, text, text, text, text, text, text, integer, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_or_resubmit_student_registration_record(uuid, text, text, text, text, text, date, text, text, text, text, text, text, text, text, integer, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.decide_academic_approval(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_academic_approval(uuid, text, text) TO authenticated;

REVOKE ALL ON FUNCTION public.reopen_student_semester_step(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_student_semester_step(uuid, text, text) TO authenticated;
