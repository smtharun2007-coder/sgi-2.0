-- ============================================================================
-- SGI 2.0 — 0007: Least-Privilege Table/Column Privileges, Non-Recursive Profile
--                  RLS, Phase 2/3 RLS Hardening & Audited RPC Security
-- Depends on 202612060001–202612060006 (does NOT modify any applied migration).
--
-- Security guarantees:
--   1. Explicitly revokes ALL table privileges (TRUNCATE, TRIGGER, REFERENCES,
--      DELETE, INSERT, UPDATE, SELECT) AND discovers/revokes any existing
--      column-level privileges (SELECT, INSERT, UPDATE, REFERENCES) from
--      PUBLIC, anon, and authenticated across all 28 managed tables before
--      restoring strictly required privileges to `authenticated` (zero anon
--      grants; postgres and service_role privileges preserved).
--   2. Fixes `profiles_self_update_policy` to be completely non-recursive
--      (`USING (id = auth.uid()) WITH CHECK (id = auth.uid())`), paired with
--      column-level `GRANT UPDATE (name, phone, avatar_url, profile_completed,
--      updated_at) ON public.profiles TO authenticated`.
--   3. Reviews and hardens Phase 2/3 table privileges and RLS policies so
--      students cannot pre-approve OD/claims, mentors cannot mutate unassigned
--      students/batches, and RPC-only tables disallow direct client DML.
--   4. Hardens `admin_create_audit_log` so Mentors can audit only their own
--      announcements/profile or students/batches/records assigned to them.
-- ============================================================================

-- 1. Schema usage & full table privilege reset across all 28 institutional tables
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON TABLE
  public.profiles,
  public.academic_years,
  public.batches,
  public.semesters,
  public.subjects,
  public.sgi_rule_versions,
  public.system_settings,
  public.student_academics,
  public.sap_submissions,
  public.coding_profiles,
  public.leap_applications,
  public.announcements,
  public.notifications,
  public.audit_logs,
  public.attendance_threshold_alerts,
  public.monthly_attendance_reports,
  public.scheduled_job_runs,
  public.attendance_sessions,
  public.attendance_records,
  public.od_requests,
  public.coding_manual_claims,
  public.leap_registration_windows,
  public.leap_registration_audit_logs,
  public.leap_application_modification_requests,
  public.leap_application_history,
  public.leap_activity_registrations,
  public.support_requests,
  public.email_delivery_logs
FROM PUBLIC, anon, authenticated;

-- 1b. Explicitly discover and revoke any surviving column-level privileges
--     (SELECT, INSERT, UPDATE, REFERENCES) from PUBLIC, anon, and authenticated
--     across all 28 tables managed by this migration before restoring grants.
--     Table-level REVOKE ALL does not remove explicit column ACL entries, and
--     privileges belonging to postgres or service_role are intentionally excluded.
DO $$
DECLARE
  v_rec record;
  v_target_tables text[] := ARRAY[
    'profiles',
    'academic_years',
    'batches',
    'semesters',
    'subjects',
    'sgi_rule_versions',
    'system_settings',
    'student_academics',
    'sap_submissions',
    'coding_profiles',
    'leap_applications',
    'announcements',
    'notifications',
    'audit_logs',
    'attendance_threshold_alerts',
    'monthly_attendance_reports',
    'scheduled_job_runs',
    'attendance_sessions',
    'attendance_records',
    'od_requests',
    'coding_manual_claims',
    'leap_registration_windows',
    'leap_registration_audit_logs',
    'leap_application_modification_requests',
    'leap_application_history',
    'leap_activity_registrations',
    'support_requests',
    'email_delivery_logs'
  ];
BEGIN
  FOR v_rec IN
    SELECT DISTINCT
      cp.grantee::text AS grantee,
      cp.table_schema::text AS table_schema,
      cp.table_name::text AS table_name,
      cp.column_name::text AS column_name,
      cp.privilege_type::text AS privilege_type
    FROM information_schema.column_privileges cp
    WHERE cp.table_schema = 'public'
      AND cp.table_name = ANY (v_target_tables)
      AND cp.grantee IN ('PUBLIC', 'anon', 'authenticated')
      AND cp.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
    ORDER BY table_name, column_name, grantee, privilege_type
  LOOP
    IF v_rec.grantee = 'PUBLIC' THEN
      EXECUTE pg_catalog.format(
        'REVOKE %s (%I) ON TABLE %I.%I FROM PUBLIC',
        v_rec.privilege_type,
        v_rec.column_name,
        v_rec.table_schema,
        v_rec.table_name
      );
    ELSE
      EXECUTE pg_catalog.format(
        'REVOKE %s (%I) ON TABLE %I.%I FROM %I',
        v_rec.privilege_type,
        v_rec.column_name,
        v_rec.table_schema,
        v_rec.table_name,
        v_rec.grantee
      );
    END IF;
  END LOOP;
END
$$;

-- 2. `public.profiles`: SELECT + Column-Level Self-Update Only (Non-Recursive)
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (name, phone, avatar_url, profile_completed, updated_at)
  ON public.profiles TO authenticated;

-- 3. Phase 1 Admin Academic & System Configuration Tables
-- Writes enforced by `<tbl>_admin_write` RLS (`current_sgi_role() = 'admin'`).
GRANT SELECT, INSERT, UPDATE ON public.academic_years TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.batches TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.semesters TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.subjects TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.sgi_rule_versions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.system_settings TO authenticated;

-- 4. Immutable Audit Logs & Scheduled/RPC-Only Read Tables
-- Direct INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES remain revoked.
GRANT SELECT ON
  public.audit_logs,
  public.student_academics,
  public.coding_profiles,
  public.sap_submissions,
  public.announcements,
  public.scheduled_job_runs,
  public.attendance_threshold_alerts,
  public.monthly_attendance_reports,
  public.leap_applications,
  public.leap_application_modification_requests,
  public.leap_application_history,
  public.leap_registration_audit_logs,
  public.email_delivery_logs
TO authenticated;

-- Notifications: read & mark own `is_read` only (inserts remain service_role RPC-only)
GRANT SELECT ON public.notifications TO authenticated;
GRANT UPDATE (is_read) ON public.notifications TO authenticated;

-- 5. Phase 2/3 Operational Tables With Explicit RLS-Scoped Client Operations
GRANT SELECT, INSERT, UPDATE ON public.attendance_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.attendance_records TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.od_requests TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.coding_manual_claims TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.leap_registration_windows TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.leap_activity_registrations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.support_requests TO authenticated;

-- 6. Profile RLS Policies (Non-Recursive Self-Update + Cohort Read Governance)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_admin_all_policy ON public.profiles;
DROP POLICY IF EXISTS profiles_admin_insert_policy ON public.profiles;
DROP POLICY IF EXISTS profiles_admin_update_policy ON public.profiles;
DROP POLICY IF EXISTS profiles_admin_delete_policy ON public.profiles;
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
DROP POLICY IF EXISTS profiles_self_update_policy ON public.profiles;

CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (public.current_sgi_role() = 'mentor' AND assigned_mentor_id = auth.uid())
  );

-- Non-recursive self-update policy: column-level GRANT restricts updates strictly
-- to (name, phone, avatar_url, profile_completed, updated_at), keeping role,
-- identifier, account_status, and mentor assignments completely uneditable by clients.
CREATE POLICY profiles_self_update_policy ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid())
  WITH CHECK (id = auth.uid());

-- 7. Phase 2/3 RLS Hardening (Close Missing Mentor-Scope & Student-Insert Gaps)

-- A. Attendance Sessions: Mentors may only insert/update sessions for ACTIVE batches
--    where they are assigned via `batches.assigned_mentor_code` OR via an assigned student.
--    Note: `att_sessions_select` (`0003`: `FOR SELECT USING (auth.uid() IS NOT NULL)`)
--    is intentionally left unchanged; its broad authenticated SELECT visibility stays
--    in effect because PostgreSQL permissive RLS policies combine using `OR`.
DROP POLICY IF EXISTS att_sessions_mentor_admin_write ON public.attendance_sessions;
CREATE POLICY att_sessions_mentor_admin_write ON public.attendance_sessions
  FOR ALL TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND UPPER(attendance_sessions.batch_no) <> 'ALL'
      AND EXISTS (
        SELECT 1
          FROM public.batches b
         WHERE b.batch_no = attendance_sessions.batch_no
           AND b.status = 'ACTIVE'
           AND (
             EXISTS (
               SELECT 1
                 FROM public.profiles m
                WHERE m.id = auth.uid()
                  AND m.mentor_code = b.assigned_mentor_code
             )
             OR EXISTS (
               SELECT 1
                 FROM public.profiles s
                WHERE s.batch_no = b.batch_no
                  AND s.role = 'student'
                  AND s.assigned_mentor_id = auth.uid()
             )
           )
      )
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND UPPER(attendance_sessions.batch_no) <> 'ALL'
      AND EXISTS (
        SELECT 1
          FROM public.batches b
         WHERE b.batch_no = attendance_sessions.batch_no
           AND b.status = 'ACTIVE'
           AND (
             EXISTS (
               SELECT 1
                 FROM public.profiles m
                WHERE m.id = auth.uid()
                  AND m.mentor_code = b.assigned_mentor_code
             )
             OR EXISTS (
               SELECT 1
                 FROM public.profiles s
                WHERE s.batch_no = b.batch_no
                  AND s.role = 'student'
                  AND s.assigned_mentor_id = auth.uid()
             )
           )
      )
    )
  );

-- B. Attendance Records: Mentors may only insert/update records of their assigned students
DROP POLICY IF EXISTS att_records_mentor_admin_write ON public.attendance_records;
CREATE POLICY att_records_mentor_admin_write ON public.attendance_records
  FOR ALL TO authenticated
  USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = attendance_records.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  )
  WITH CHECK (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = attendance_records.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

-- C. OD Requests: Students can insert only PENDING requests with NULL review columns
DROP POLICY IF EXISTS od_requests_student_insert ON public.od_requests;
CREATE POLICY od_requests_student_insert ON public.od_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.current_sgi_role() = 'student'
    AND status = 'PENDING'
    AND mentor_remarks IS NULL
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
  );

-- D. Coding Manual Claims: Students can insert only 'Student Submitted' claims with NULL review columns
DROP POLICY IF EXISTS coding_claims_student_insert ON public.coding_manual_claims;
CREATE POLICY coding_claims_student_insert ON public.coding_manual_claims
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.current_sgi_role() = 'student'
    AND status = 'Student Submitted'
    AND mentor_remarks IS NULL
    AND reviewed_by IS NULL
    AND reviewed_at IS NULL
  );

-- E. LEAP Registration Windows Update: Enforce Mentor batch ownership in WITH CHECK too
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
  );

-- 8. Hardened RPC Authorization & Function Execution Privileges
-- Note: `public.current_sgi_role()` in 0001 remains untouched (owned by postgres with BYPASSRLS).

CREATE OR REPLACE FUNCTION public.admin_create_audit_log(
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_previous_value jsonb DEFAULT NULL,
  p_updated_value jsonb DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_identifier text;
  v_mentor_code text;
  v_status text;
  v_entity_upper text := UPPER(COALESCE(TRIM(p_entity_type), ''));
  v_entity_id_clean text := NULLIF(TRIM(COALESCE(p_entity_id, '')), '');
  v_authorized_mentor_target boolean := FALSE;
  v_log_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required for audit logging';
  END IF;

  SELECT role, identifier, mentor_code, account_status
    INTO v_role, v_identifier, v_mentor_code, v_status
    FROM public.profiles
   WHERE id = auth.uid();

  IF v_role IS NULL OR v_status IS DISTINCT FROM 'Active' THEN
    RAISE EXCEPTION 'Unauthorized or inactive account audit attempt';
  END IF;

  IF v_role NOT IN ('admin', 'mentor') THEN
    RAISE EXCEPTION 'Unauthorized audit log attempt';
  END IF;

  IF NULLIF(TRIM(COALESCE(p_action, '')), '') IS NULL
     OR v_entity_upper = ''
     OR v_entity_id_clean IS NULL THEN
    RAISE EXCEPTION 'Audit action, entity_type, and entity_id are required';
  END IF;

  IF v_role = 'mentor' THEN
    IF v_entity_upper NOT IN ('ATTENDANCE', 'SAP', 'LEAP', 'ANNOUNCEMENT', 'PROFILE') THEN
      RAISE EXCEPTION 'Mentors cannot create institutional governance audit entries for %', v_entity_upper;
    END IF;

    IF v_entity_upper = 'PROFILE' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE (p.id::text = v_entity_id_clean
                OR UPPER(p.identifier) = UPPER(v_entity_id_clean)
                OR UPPER(COALESCE(p.roll_no, '')) = UPPER(v_entity_id_clean))
           AND (p.id = auth.uid() OR (p.role = 'student' AND p.assigned_mentor_id = auth.uid()))
      ) INTO v_authorized_mentor_target;

    ELSIF v_entity_upper = 'ANNOUNCEMENT' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.announcements a
         WHERE a.id::text = v_entity_id_clean
           AND a.author_id = auth.uid()
      ) INTO v_authorized_mentor_target;

    ELSIF v_entity_upper = 'SAP' THEN
      SELECT (
        EXISTS (
          SELECT 1
            FROM public.sap_submissions s
            JOIN public.profiles p ON p.id = s.student_id
           WHERE s.id::text = v_entity_id_clean
             AND p.assigned_mentor_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles p
           WHERE (p.id::text = v_entity_id_clean
                  OR UPPER(p.identifier) = UPPER(v_entity_id_clean)
                  OR UPPER(COALESCE(p.roll_no, '')) = UPPER(v_entity_id_clean))
             AND p.role = 'student'
             AND p.assigned_mentor_id = auth.uid()
        )
      ) INTO v_authorized_mentor_target;

    ELSIF v_entity_upper = 'LEAP' THEN
      SELECT (
        EXISTS (
          SELECT 1
            FROM public.leap_applications la
            JOIN public.profiles p ON p.id = la.student_id
           WHERE la.id::text = v_entity_id_clean
             AND (la.mentor_id = auth.uid() OR p.assigned_mentor_id = auth.uid())
        )
        OR EXISTS (
          SELECT 1
            FROM public.leap_registration_windows w
           WHERE w.id::text = v_entity_id_clean
             AND UPPER(w.batch_no) <> 'ALL'
             AND (
               EXISTS (
                 SELECT 1 FROM public.batches b
                  WHERE b.batch_no = w.batch_no
                    AND b.assigned_mentor_code = COALESCE(v_mentor_code, v_identifier)
                    AND b.status = 'ACTIVE'
               )
               OR EXISTS (
                 SELECT 1 FROM public.profiles p
                  WHERE p.batch_no = w.batch_no
                    AND p.assigned_mentor_id = auth.uid()
               )
             )
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles p
           WHERE (p.id::text = v_entity_id_clean
                  OR UPPER(p.identifier) = UPPER(v_entity_id_clean)
                  OR UPPER(COALESCE(p.roll_no, '')) = UPPER(v_entity_id_clean))
             AND p.role = 'student'
             AND p.assigned_mentor_id = auth.uid()
        )
      ) INTO v_authorized_mentor_target;

    ELSIF v_entity_upper = 'ATTENDANCE' THEN
      SELECT (
        EXISTS (
          SELECT 1
            FROM public.od_requests od
            JOIN public.profiles p ON p.id = od.student_id
           WHERE od.id::text = v_entity_id_clean
             AND p.assigned_mentor_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
            FROM public.attendance_sessions s
           WHERE s.id::text = v_entity_id_clean
             AND (
               EXISTS (
                 SELECT 1 FROM public.batches b
                  WHERE b.batch_no = s.batch_no
                    AND b.assigned_mentor_code = COALESCE(v_mentor_code, v_identifier)
                    AND b.status = 'ACTIVE'
               )
               OR EXISTS (
                 SELECT 1 FROM public.profiles p
                  WHERE p.batch_no = s.batch_no
                    AND p.assigned_mentor_id = auth.uid()
               )
             )
        )
        OR EXISTS (
          SELECT 1 FROM public.batches b
           WHERE UPPER(b.batch_no) = UPPER(v_entity_id_clean)
             AND b.assigned_mentor_code = COALESCE(v_mentor_code, v_identifier)
             AND b.status = 'ACTIVE'
        )
        OR EXISTS (
          SELECT 1 FROM public.profiles p
           WHERE (p.id::text = v_entity_id_clean
                  OR UPPER(p.identifier) = UPPER(v_entity_id_clean)
                  OR UPPER(COALESCE(p.roll_no, '')) = UPPER(v_entity_id_clean))
             AND p.role = 'student'
             AND p.assigned_mentor_id = auth.uid()
        )
      ) INTO v_authorized_mentor_target;
    END IF;

    IF NOT v_authorized_mentor_target THEN
      RAISE EXCEPTION 'Mentors can create % audit logs only for their own announcements/profile or assigned students/batches', v_entity_upper;
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, previous_value, updated_value, reason
  )
  VALUES (
    TRIM(p_action), v_entity_upper, v_entity_id_clean, auth.uid(), v_identifier, v_role, p_previous_value, p_updated_value, p_reason
  )
  RETURNING id INTO v_log_id;

  RETURN v_log_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary(
  p_department text DEFAULT NULL,
  p_year text DEFAULT NULL,
  p_batch_no text DEFAULT NULL,
  p_semester_no integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_status text;
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Only active authenticated Admins can query institutional dashboard aggregates';
  END IF;

  SELECT role, account_status
    INTO v_role, v_status
    FROM public.profiles
   WHERE id = auth.uid();

  IF v_role IS DISTINCT FROM 'admin' OR v_status IS DISTINCT FROM 'Active' THEN
    RAISE EXCEPTION 'Only active authenticated Admins can query institutional dashboard aggregates';
  END IF;

  SELECT jsonb_build_object(
    'totalStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'activeStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student' AND account_status = 'Active'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'suspendedOrInactiveStudents', (
      SELECT COUNT(*) FROM public.profiles
      WHERE role = 'student' AND account_status <> 'Active'
        AND (p_department IS NULL OR department = p_department)
        AND (p_year IS NULL OR year_label = p_year)
        AND (p_batch_no IS NULL OR batch_no = p_batch_no)
    ),
    'totalMentors', (SELECT COUNT(*) FROM public.profiles WHERE role = 'mentor'),
    'totalBatches', (SELECT COUNT(*) FROM public.batches),
    'avgSgi', (
      SELECT COALESCE(ROUND(AVG(sa.final_sgi)::numeric, 2), 0)
      FROM public.student_academics sa
      JOIN public.profiles p ON p.id = sa.student_id
      WHERE (p_department IS NULL OR p.department = p_department)
        AND (p_batch_no IS NULL OR p.batch_no = p_batch_no)
        AND (p_semester_no IS NULL OR sa.semester_no = p_semester_no)
    )
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.current_sgi_role() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.current_sgi_role() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.resolve_login_email(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_login_email(text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_create_audit_log(text, text, text, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_create_audit_log(text, text, text, jsonb, jsonb, text) TO authenticated;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_summary(text, text, text, integer) TO authenticated;

-- ============================================================================
-- MANUAL VERIFICATION QUERIES (Execute in Supabase SQL Editor after applying)
-- ============================================================================
-- 1) Verify NO TRUNCATE, TRIGGER, REFERENCES, DELETE or `anon`/`PUBLIC` table grants exist:
--    SELECT grantee, table_name, privilege_type
--    FROM information_schema.role_table_grants
--    WHERE table_schema = 'public'
--      AND grantee IN ('PUBLIC', 'anon', 'authenticated')
--    ORDER BY table_name, grantee, privilege_type;
--
-- 2) Verify column-level UPDATE grants on `public.profiles` (`authenticated` gets ONLY
--    name, phone, avatar_url, profile_completed, updated_at):
--    SELECT grantee, table_name, column_name, privilege_type
--    FROM information_schema.column_privileges
--    WHERE table_schema = 'public' AND table_name = 'profiles' AND privilege_type = 'UPDATE'
--    ORDER BY grantee, column_name;
--
-- 3) Verify RLS enabled & non-recursive self-update policy on `public.profiles`:
--    SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'profiles';
--    SELECT policyname, cmd, roles, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles' ORDER BY policyname;
--
-- 4) Verify simulated `authenticated` SELECT + safe self-UPDATE for bootstrap Admin UID:
--    BEGIN;
--      SET LOCAL ROLE authenticated;
--      SELECT set_config('request.jwt.claims', '{"sub":"35d2e297-3b40-4001-ab55-d43eb36df87d","role":"authenticated"}', true);
--      SELECT id, role, identifier, email, account_status FROM public.profiles WHERE id = auth.uid();
--      UPDATE public.profiles SET updated_at = NOW() WHERE id = auth.uid();
--    ROLLBACK;
