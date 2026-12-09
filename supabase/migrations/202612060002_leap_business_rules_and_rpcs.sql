-- ============================================================================
-- SGI 2.0 — 0002: LEAP Business Rules, Window Governance & Lock State Machine
-- Depends on 202612060001_core_schema_profiles_and_shared_tables.sql
-- (requires public.profiles, public.batches, and public.current_sgi_role()).
-- ============================================================================

-- Server authoritative time RPC so clients never rely solely on local clocks
CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT NOW();
$$;

-- 1. LEAP Registration Windows (Enrollment + Activities)
CREATE TABLE IF NOT EXISTS public.leap_registration_windows (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title               text NOT NULL,
  target_type         text NOT NULL CHECK (target_type IN ('ENROLLMENT', 'ACTIVITY')),
  activity_id         text,
  batch_no            text NOT NULL,
  opening_at          timestamptz NOT NULL,
  closing_at          timestamptz NOT NULL,
  manually_closed_at  timestamptz,
  manually_closed_by  uuid REFERENCES auth.users(id),
  reopened_count      integer NOT NULL DEFAULT 0 CHECK (reopened_count >= 0),
  created_by          uuid NOT NULL REFERENCES auth.users(id),
  created_role        text NOT NULL CHECK (created_role IN ('mentor', 'admin')),
  created_at          timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_leap_window_dates CHECK (closing_at > opening_at)
);

CREATE INDEX IF NOT EXISTS idx_leap_reg_windows_batch_dates
  ON public.leap_registration_windows (batch_no, target_type, opening_at, closing_at);

-- Immutable Audit Log for creation, closure & authorized reopens (never silent)
CREATE TABLE IF NOT EXISTS public.leap_registration_audit_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  window_id           uuid NOT NULL REFERENCES public.leap_registration_windows(id) ON DELETE CASCADE,
  action              text NOT NULL CHECK (action IN ('CREATED', 'AUTO_CLOSED', 'MANUALLY_CLOSED', 'REOPENED')),
  actor_id            uuid REFERENCES auth.users(id),
  actor_role          text NOT NULL CHECK (actor_role IN ('mentor', 'admin', 'system')),
  previous_closing_at timestamptz,
  new_closing_at      timestamptz,
  reason              text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_reg_audit_window
  ON public.leap_registration_audit_logs (window_id, created_at DESC);

-- Computed status using PostgreSQL server NOW()
CREATE OR REPLACE FUNCTION public.leap_window_effective_status(w public.leap_registration_windows)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN w.manually_closed_at IS NOT NULL THEN 'CLOSED'
    WHEN NOW() < w.opening_at THEN 'UPCOMING'
    WHEN NOW() >= w.closing_at THEN 'CLOSED'
    ELSE 'OPEN'
  END;
$$;

-- 2. LEAP Student Applications & Lock State Machine
CREATE TABLE IF NOT EXISTS public.leap_applications (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id                uuid NOT NULL REFERENCES auth.users(id),
  student_roll              text NOT NULL,
  mentor_id                 uuid NOT NULL REFERENCES auth.users(id),
  window_id                 uuid NOT NULL REFERENCES public.leap_registration_windows(id),
  willing                   text NOT NULL CHECK (willing IN ('YES', 'NO')),
  leetcode_url              text NOT NULL DEFAULT '',
  hackerrank_url            text NOT NULL DEFAULT '',
  declaration_accepted      boolean NOT NULL DEFAULT FALSE,
  lifecycle_state           text NOT NULL DEFAULT 'DRAFT'
    CHECK (lifecycle_state IN ('DRAFT', 'SUBMITTED', 'LOCKED', 'MODIFICATION_REQUESTED', 'APPROVED', 'REJECTED')),
  is_locked                 boolean NOT NULL DEFAULT FALSE,
  editable_fields_unlocked  text[] NOT NULL DEFAULT ARRAY[]::text[],
  enrollment_decision       text NOT NULL DEFAULT 'NOT_SUBMITTED'
    CHECK (enrollment_decision IN ('NOT_SUBMITTED', 'PENDING', 'ACCEPTED', 'REJECTED', 'NOT_WILLING')),
  submitted_at              timestamptz,
  reviewed_by               uuid REFERENCES auth.users(id),
  reviewed_at               timestamptz,
  mentor_remarks            text,
  updated_at                timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leap_app_student_window UNIQUE (student_id, window_id)
);

CREATE INDEX IF NOT EXISTS idx_leap_apps_mentor_state
  ON public.leap_applications (mentor_id, lifecycle_state, enrollment_decision);

-- Modification Requests (Student -> Assigned Mentor)
CREATE TABLE IF NOT EXISTS public.leap_application_modification_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id        uuid NOT NULL REFERENCES public.leap_applications(id) ON DELETE CASCADE,
  student_id            uuid NOT NULL REFERENCES auth.users(id),
  mentor_id             uuid NOT NULL REFERENCES auth.users(id),
  request_date          timestamptz NOT NULL DEFAULT NOW(),
  reason                text NOT NULL,
  original_values       jsonb NOT NULL,
  requested_changes     jsonb NOT NULL,
  allowed_fields        text[] NOT NULL,
  decision              text NOT NULL DEFAULT 'PENDING' CHECK (decision IN ('PENDING', 'APPROVED', 'REJECTED')),
  decided_by_mentor_id  uuid REFERENCES auth.users(id),
  decision_date         timestamptz,
  remarks               text
);

CREATE INDEX IF NOT EXISTS idx_leap_mod_req_app
  ON public.leap_application_modification_requests (application_id, decision, request_date DESC);

-- Immutable Modification & Submission History
CREATE TABLE IF NOT EXISTS public.leap_application_history (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id  uuid NOT NULL REFERENCES public.leap_applications(id) ON DELETE CASCADE,
  actor_id        uuid REFERENCES auth.users(id),
  actor_role      text NOT NULL CHECK (actor_role IN ('student', 'mentor', 'admin', 'system')),
  action          text NOT NULL,
  state_after     text NOT NULL,
  snapshot        jsonb NOT NULL,
  remarks         text,
  created_at      timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_leap_app_history
  ON public.leap_application_history (application_id, created_at DESC);

-- Activity Registrations table (enforces server deadline via trigger + RPC)
CREATE TABLE IF NOT EXISTS public.leap_activity_registrations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activity_id    text NOT NULL,
  window_id      uuid NOT NULL REFERENCES public.leap_registration_windows(id),
  student_id     uuid NOT NULL REFERENCES auth.users(id),
  registered_at  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leap_act_reg UNIQUE (activity_id, student_id)
);

-- 3. Authorization Helper for LEAP Registration Window Management (Role + Cohort/Batch)
CREATE OR REPLACE FUNCTION public.assert_leap_window_authority(p_batch_no text)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := public.current_sgi_role();
  v_clean_batch text := trim(COALESCE(p_batch_no, ''));
BEGIN
  IF auth.uid() IS NULL OR v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an authorized Mentor or Admin may manage LEAP registration windows.';
  END IF;

  IF v_clean_batch = '' THEN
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
      JOIN public.profiles m ON m.id = auth.uid()
     WHERE b.batch_no = v_clean_batch
       AND b.assigned_mentor_code = m.mentor_code
       AND b.status = 'ACTIVE'
  ) AND NOT EXISTS (
    SELECT 1
      FROM public.profiles s
     WHERE s.batch_no = v_clean_batch
       AND s.assigned_mentor_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'Mentors can manage LEAP registration windows only for their assigned batches.';
  END IF;

  RETURN v_role;
END;
$$;

-- 4. Database Trigger: Enforce Registration Deadlines on Activity Registrations
CREATE OR REPLACE FUNCTION public.tg_enforce_leap_activity_deadline()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_win public.leap_registration_windows;
  v_status text;
  v_window_id uuid;
BEGIN
  v_window_id := COALESCE(NEW.window_id, OLD.window_id);
  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = v_window_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Registration updates are blocked because window status is % (opening: %, closing: %).',
      v_status, v_win.opening_at, v_win.closing_at;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_leap_activity_deadline ON public.leap_activity_registrations;
CREATE TRIGGER trg_leap_activity_deadline
  BEFORE INSERT OR UPDATE OR DELETE ON public.leap_activity_registrations
  FOR EACH ROW EXECUTE FUNCTION public.tg_enforce_leap_activity_deadline();

-- 5. Database Trigger: Block Direct Mutations & Unauthorized Deletes on Student Applications
CREATE OR REPLACE FUNCTION public.tg_enforce_leap_application_lock()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_role text;
  v_in_rpc text;
BEGIN
  v_in_rpc := COALESCE(current_setting('sgi.bypass_app_lock_rpc', true), 'false');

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

  -- Prevent students from elevating status/enrollment_decision directly outside RPC
  IF NEW.enrollment_decision <> OLD.enrollment_decision
     OR NEW.lifecycle_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'Use submit_leap_application RPC to submit or modify LEAP application states.';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_leap_application_lock ON public.leap_applications;
CREATE TRIGGER trg_leap_application_lock
  BEFORE UPDATE OR DELETE ON public.leap_applications
  FOR EACH ROW EXECUTE FUNCTION public.tg_enforce_leap_application_lock();

-- 6. SECURITY DEFINER Authoritative RPCs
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
SET search_path = public
AS $$
DECLARE
  v_win public.leap_registration_windows;
  v_status text;
  v_existing public.leap_applications;
  v_result public.leap_applications;
  v_is_approved_mod boolean := FALSE;
  v_roll text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_mentor_id
       AND p.role IN ('mentor', 'admin')
       AND p.account_status = 'Active'
  ) THEN
    RAISE EXCEPTION 'Selected mentor must reference an active Mentor profile.';
  END IF;

  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP registration window not found.';
  END IF;

  v_status := public.leap_window_effective_status(v_win);
  IF v_status <> 'OPEN' THEN
    RAISE EXCEPTION 'Registration period is % (deadline enforcement triggered).', v_status;
  END IF;

  IF p_willing = 'YES' THEN
    IF p_declaration IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Declaration acceptance is mandatory.';
    END IF;
    IF p_leetcode_url !~* '^https?://([a-z0-9-]+\.)*leetcode\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid LeetCode profile URL.';
    END IF;
    IF p_hackerrank_url !~* '^https?://([a-z0-9-]+\.)*hackerrank\.com(/|$)' THEN
      RAISE EXCEPTION 'Invalid HackerRank profile URL.';
    END IF;
  END IF;

  SELECT roll_no INTO v_roll FROM public.profiles WHERE id = auth.uid();
  SELECT * INTO v_existing
    FROM public.leap_applications
   WHERE student_id = auth.uid() AND window_id = p_window_id
   FOR UPDATE;

  IF FOUND THEN
    v_is_approved_mod := (
      v_existing.lifecycle_state = 'APPROVED'
      AND COALESCE(array_length(v_existing.editable_fields_unlocked, 1), 0) > 0
    );

    IF v_existing.is_locked = TRUE AND NOT v_is_approved_mod THEN
      RAISE EXCEPTION 'Application is LOCKED and cannot be modified without Mentor approval.';
    END IF;

    IF v_is_approved_mod THEN
      IF NOT ('willing' = ANY(v_existing.editable_fields_unlocked)) AND p_willing <> v_existing.willing THEN
        RAISE EXCEPTION 'Field "willing" was not approved for modification.';
      END IF;
      IF NOT ('mentorId' = ANY(v_existing.editable_fields_unlocked)) AND p_mentor_id <> v_existing.mentor_id THEN
        RAISE EXCEPTION 'Field "mentorId" was not approved for modification.';
      END IF;
      IF NOT ('leetcodeUrl' = ANY(v_existing.editable_fields_unlocked)) AND p_leetcode_url <> v_existing.leetcode_url THEN
        RAISE EXCEPTION 'Field "leetcodeUrl" was not approved for modification.';
      END IF;
      IF NOT ('hackerrankUrl' = ANY(v_existing.editable_fields_unlocked)) AND p_hackerrank_url <> v_existing.hackerrank_url THEN
        RAISE EXCEPTION 'Field "hackerrankUrl" was not approved for modification.';
      END IF;
    END IF;

    PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
    UPDATE public.leap_applications
       SET willing = p_willing,
           mentor_id = p_mentor_id,
           leetcode_url = p_leetcode_url,
           hackerrank_url = p_hackerrank_url,
           declaration_accepted = p_declaration,
           lifecycle_state = 'LOCKED',
           is_locked = TRUE,
           editable_fields_unlocked = ARRAY[]::text[],
           enrollment_decision = CASE WHEN p_willing = 'NO' THEN 'NOT_WILLING' WHEN enrollment_decision = 'ACCEPTED' THEN 'ACCEPTED' ELSE 'PENDING' END,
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
      auth.uid(), COALESCE(v_roll, ''), p_mentor_id, p_window_id, p_willing, p_leetcode_url, p_hackerrank_url,
      p_declaration, 'LOCKED', TRUE,
      CASE WHEN p_willing = 'NO' THEN 'NOT_WILLING' ELSE 'PENDING' END, NOW()
    )
    RETURNING * INTO v_result;
  END IF;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_result.id,
    auth.uid(),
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
SET search_path = public
AS $$
DECLARE
  v_app public.leap_applications;
  v_req public.leap_application_modification_requests;
BEGIN
  SELECT * INTO v_app FROM public.leap_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND OR v_app.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized or application not found.';
  END IF;
  IF v_app.is_locked = FALSE OR v_app.lifecycle_state = 'DRAFT' THEN
    RAISE EXCEPTION 'Only submitted locked applications require a modification request.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.leap_application_modification_requests
     WHERE application_id = p_application_id AND decision = 'PENDING'
  ) THEN
    RAISE EXCEPTION 'A pending modification request already exists.';
  END IF;
  IF trim(COALESCE(p_reason, '')) = '' OR COALESCE(array_length(p_allowed_fields, 1), 0) = 0 THEN
    RAISE EXCEPTION 'Reason and requested editable fields are required.';
  END IF;

  INSERT INTO public.leap_application_modification_requests (
    application_id, student_id, mentor_id, reason, original_values, requested_changes, allowed_fields
  ) VALUES (
    v_app.id,
    v_app.student_id,
    v_app.mentor_id,
    trim(p_reason),
    jsonb_build_object(
      'willing', v_app.willing,
      'mentorId', v_app.mentor_id,
      'leetcodeUrl', v_app.leetcode_url,
      'hackerrankUrl', v_app.hackerrank_url
    ),
    p_requested_changes,
    p_allowed_fields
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
    v_app.id, auth.uid(), 'student', 'MOD_REQUESTED', 'MODIFICATION_REQUESTED', v_req.original_values, trim(p_reason)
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
SET search_path = public
AS $$
DECLARE
  v_role text := public.current_sgi_role();
  v_req public.leap_application_modification_requests;
  v_app public.leap_applications;
BEGIN
  IF v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an authorized Mentor or Admin may decide modification requests.';
  END IF;

  SELECT * INTO v_req FROM public.leap_application_modification_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.decision <> 'PENDING' THEN
    RAISE EXCEPTION 'Pending modification request not found.';
  END IF;

  SELECT * INTO v_app FROM public.leap_applications WHERE id = v_req.application_id FOR UPDATE;
  IF v_role = 'mentor'
     AND v_app.mentor_id <> auth.uid()
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = v_app.student_id
          AND p.assigned_mentor_id = auth.uid()
     ) THEN
    RAISE EXCEPTION 'Mentors can review modification requests only for their assigned students.';
  END IF;

  IF p_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Decision must be APPROVED or REJECTED.';
  END IF;
  IF p_decision = 'REJECTED' AND trim(COALESCE(p_remarks, '')) = '' THEN
    RAISE EXCEPTION 'Rejection remarks are mandatory.';
  END IF;

  UPDATE public.leap_application_modification_requests
     SET decision = p_decision,
         decided_by_mentor_id = auth.uid(),
         decision_date = NOW(),
         remarks = NULLIF(trim(COALESCE(p_remarks, '')), '')
   WHERE id = p_request_id
   RETURNING * INTO v_req;

  PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
  IF p_decision = 'APPROVED' THEN
    UPDATE public.leap_applications
       SET lifecycle_state = 'APPROVED',
           is_locked = FALSE,
           editable_fields_unlocked = v_req.allowed_fields,
           reviewed_by = auth.uid(),
           reviewed_at = NOW(),
           mentor_remarks = p_remarks,
           updated_at = NOW()
     WHERE id = v_app.id;
  ELSE
    UPDATE public.leap_applications
       SET lifecycle_state = 'REJECTED',
           is_locked = TRUE,
           editable_fields_unlocked = ARRAY[]::text[],
           reviewed_by = auth.uid(),
           reviewed_at = NOW(),
           mentor_remarks = p_remarks,
           updated_at = NOW()
     WHERE id = v_app.id;
  END IF;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_app.id,
    auth.uid(),
    v_role,
    CASE WHEN p_decision = 'APPROVED' THEN 'MOD_APPROVED' ELSE 'MOD_REJECTED' END,
    p_decision,
    v_req.original_values,
    p_remarks
  );

  RETURN v_req;
END;
$$;

-- Secure Enrollment Decision RPC for Assigned Mentors & Admins
CREATE OR REPLACE FUNCTION public.decide_leap_enrollment(
  p_application_id uuid,
  p_decision text,
  p_remarks text DEFAULT NULL
)
RETURNS public.leap_applications
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text := public.current_sgi_role();
  v_app public.leap_applications;
  v_updated public.leap_applications;
BEGIN
  IF v_role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Only an authorized Mentor or Admin may decide LEAP enrollment applications.';
  END IF;

  SELECT * INTO v_app FROM public.leap_applications WHERE id = p_application_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'LEAP application not found.';
  END IF;

  IF v_role = 'mentor'
     AND v_app.mentor_id <> auth.uid()
     AND NOT EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = v_app.student_id
          AND p.assigned_mentor_id = auth.uid()
     ) THEN
    RAISE EXCEPTION 'Mentors can review LEAP enrollments only for their assigned students.';
  END IF;

  IF v_app.lifecycle_state = 'DRAFT' OR v_app.enrollment_decision = 'NOT_SUBMITTED' THEN
    RAISE EXCEPTION 'Student must submit the LEAP application before enrollment review.';
  END IF;

  IF v_app.willing = 'NO' OR v_app.enrollment_decision = 'NOT_WILLING' THEN
    RAISE EXCEPTION 'Cannot approve or reject a NOT_WILLING LEAP declaration.';
  END IF;

  IF p_decision NOT IN ('ACCEPTED', 'REJECTED') THEN
    RAISE EXCEPTION 'Enrollment decision must be ACCEPTED or REJECTED.';
  END IF;

  IF p_decision = 'REJECTED' AND trim(COALESCE(p_remarks, '')) = '' THEN
    RAISE EXCEPTION 'Remarks are mandatory when rejecting a LEAP enrollment.';
  END IF;

  PERFORM set_config('sgi.bypass_app_lock_rpc', 'true', true);
  UPDATE public.leap_applications
     SET enrollment_decision = p_decision,
         reviewed_by = auth.uid(),
         reviewed_at = NOW(),
         mentor_remarks = NULLIF(trim(COALESCE(p_remarks, '')), ''),
         updated_at = NOW()
   WHERE id = v_app.id
   RETURNING * INTO v_updated;

  INSERT INTO public.leap_application_history (
    application_id, actor_id, actor_role, action, state_after, snapshot, remarks
  ) VALUES (
    v_updated.id,
    auth.uid(),
    v_role,
    CASE WHEN p_decision = 'ACCEPTED' THEN 'ENROLLMENT_ACCEPTED' ELSE 'ENROLLMENT_REJECTED' END,
    v_updated.lifecycle_state,
    jsonb_build_object(
      'enrollmentDecision', v_updated.enrollment_decision,
      'willing', v_updated.willing,
      'leetcodeUrl', v_updated.leetcode_url,
      'hackerrankUrl', v_updated.hackerrank_url
    ),
    NULLIF(trim(COALESCE(p_remarks, '')), '')
  );

  RETURN v_updated;
END;
$$;

-- Secure Registration Window Lifecycle RPCs (Create, Close, Reopen with Batch Auth + Audit Logs)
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
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows;
BEGIN
  v_role := public.assert_leap_window_authority(p_batch_no);

  IF trim(COALESCE(p_title, '')) = '' THEN
    RAISE EXCEPTION 'Window title is required.';
  END IF;
  IF p_target_type NOT IN ('ENROLLMENT', 'ACTIVITY') THEN
    RAISE EXCEPTION 'Target type must be ENROLLMENT or ACTIVITY.';
  END IF;
  IF p_closing_at <= p_opening_at THEN
    RAISE EXCEPTION 'Closing deadline must be after opening timestamp.';
  END IF;

  INSERT INTO public.leap_registration_windows (
    title, target_type, activity_id, batch_no, opening_at, closing_at, created_by, created_role
  ) VALUES (
    trim(p_title),
    p_target_type,
    NULLIF(trim(COALESCE(p_activity_id, '')), ''),
    trim(p_batch_no),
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
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows;
BEGIN
  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_win.batch_no);

  IF trim(COALESCE(p_reason, '')) = '' THEN
    RAISE EXCEPTION 'Audit reason is required to close a LEAP registration window.';
  END IF;

  UPDATE public.leap_registration_windows
     SET manually_closed_at = NOW(),
         manually_closed_by = auth.uid()
   WHERE id = p_window_id
   RETURNING * INTO v_win;

  INSERT INTO public.leap_registration_audit_logs (
    window_id, action, actor_id, actor_role, previous_closing_at, new_closing_at, reason
  ) VALUES (
    p_window_id, 'MANUALLY_CLOSED', auth.uid(), v_role, v_win.closing_at, NOW(), trim(p_reason)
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
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows;
  v_prev_close timestamptz;
BEGIN
  SELECT * INTO v_win FROM public.leap_registration_windows WHERE id = p_window_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_win.batch_no);

  IF trim(COALESCE(p_reason, '')) = '' THEN
    RAISE EXCEPTION 'Audit reason is required to reopen an expired or closed registration.';
  END IF;

  IF p_new_closing_at <= NOW() OR p_new_closing_at <= v_win.opening_at THEN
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
    p_window_id, 'REOPENED', auth.uid(), v_role, v_prev_close, p_new_closing_at, trim(p_reason)
  );

  RETURN v_win;
END;
$$;

-- 7. Strict Row-Level Security Policies (with idempotent DROP POLICY IF EXISTS guards)
ALTER TABLE public.leap_registration_windows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_registration_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_application_modification_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_application_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leap_activity_registrations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leap_windows_read_authenticated ON public.leap_registration_windows;
CREATE POLICY leap_windows_read_authenticated ON public.leap_registration_windows
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS leap_windows_manage_mentor_admin ON public.leap_registration_windows;
CREATE POLICY leap_windows_manage_mentor_admin ON public.leap_registration_windows
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND (
      public.current_sgi_role() = 'admin'
      OR (
        public.current_sgi_role() = 'mentor'
        AND UPPER(batch_no) <> 'ALL'
        AND (
          EXISTS (
            SELECT 1
              FROM public.batches b
              JOIN public.profiles m ON m.id = auth.uid()
             WHERE b.batch_no = leap_registration_windows.batch_no
               AND b.assigned_mentor_code = m.mentor_code
               AND b.status = 'ACTIVE'
          )
          OR EXISTS (
            SELECT 1
              FROM public.profiles s
             WHERE s.batch_no = leap_registration_windows.batch_no
               AND s.assigned_mentor_id = auth.uid()
          )
        )
      )
    )
  );

DROP POLICY IF EXISTS leap_windows_update_admin_mentor ON public.leap_registration_windows;
CREATE POLICY leap_windows_update_admin_mentor ON public.leap_registration_windows
  FOR UPDATE TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND UPPER(batch_no) <> 'ALL'
      AND (
        EXISTS (
          SELECT 1
            FROM public.batches b
            JOIN public.profiles m ON m.id = auth.uid()
           WHERE b.batch_no = leap_registration_windows.batch_no
             AND b.assigned_mentor_code = m.mentor_code
             AND b.status = 'ACTIVE'
        )
        OR EXISTS (
          SELECT 1
            FROM public.profiles s
           WHERE s.batch_no = leap_registration_windows.batch_no
             AND s.assigned_mentor_id = auth.uid()
        )
      )
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND UPPER(batch_no) <> 'ALL'
    )
  );

DROP POLICY IF EXISTS leap_audit_read_mentor_admin ON public.leap_registration_audit_logs;
CREATE POLICY leap_audit_read_mentor_admin ON public.leap_registration_audit_logs
  FOR SELECT TO authenticated USING (public.current_sgi_role() IN ('mentor', 'admin'));

DROP POLICY IF EXISTS leap_apps_student_read ON public.leap_applications;
CREATE POLICY leap_apps_student_read ON public.leap_applications
  FOR SELECT TO authenticated
  USING (
    student_id = auth.uid()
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
    student_id = auth.uid()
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
           a.student_id = auth.uid()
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
    student_id = auth.uid()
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
  WITH CHECK (student_id = auth.uid());
