-- ============================================================================
-- SGI 2.0 — 0003: Row Level Security Policies, Storage Policies & Admin Aggregate RPCs
-- Depends on 202612060001_core_schema_profiles_and_shared_tables.sql
-- Strictly enforces role verification on PostgreSQL (never trusting client UI state).
-- ============================================================================

-- Enable RLS across all core tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.semesters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sgi_rule_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_academics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.od_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sap_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coding_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coding_manual_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 1. Profiles RLS (Admin manages all; Mentors see assigned cohort; Users see/edit permitted fields only)
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT USING (
    id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (public.current_sgi_role() = 'mentor' AND assigned_mentor_id = auth.uid())
  );

DROP POLICY IF EXISTS profiles_self_update_policy ON public.profiles;
CREATE POLICY profiles_self_update_policy ON public.profiles
  FOR UPDATE USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = (SELECT p.role FROM public.profiles p WHERE p.id = auth.uid())
    AND account_status = (SELECT p.account_status FROM public.profiles p WHERE p.id = auth.uid())
    AND identifier = (SELECT p.identifier FROM public.profiles p WHERE p.id = auth.uid())
  );

DROP POLICY IF EXISTS profiles_admin_all_policy ON public.profiles;
CREATE POLICY profiles_admin_all_policy ON public.profiles
  FOR ALL USING (public.current_sgi_role() = 'admin')
  WITH CHECK (public.current_sgi_role() = 'admin');

-- 2. Institutional Reference Tables (Read by authenticated; Mutated by Admin only)
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['academic_years', 'batches', 'semesters', 'subjects', 'sgi_rule_versions', 'system_settings']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_read ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_read ON public.%I FOR SELECT USING (auth.uid() IS NOT NULL);', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS %I_admin_write ON public.%I;', tbl, tbl);
    EXECUTE format('CREATE POLICY %I_admin_write ON public.%I FOR ALL USING (public.current_sgi_role() = ''admin'') WITH CHECK (public.current_sgi_role() = ''admin'');', tbl, tbl);
  END LOOP;
END $$;

-- 3. Student Academics & SAP (Student own, Mentor cohort, Admin all)
DROP POLICY IF EXISTS student_academics_access ON public.student_academics;
CREATE POLICY student_academics_access ON public.student_academics
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = student_academics.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS student_academics_admin_write ON public.student_academics;
CREATE POLICY student_academics_admin_write ON public.student_academics
  FOR ALL USING (public.current_sgi_role() = 'admin')
  WITH CHECK (public.current_sgi_role() = 'admin');

DROP POLICY IF EXISTS sap_submissions_select ON public.sap_submissions;
CREATE POLICY sap_submissions_select ON public.sap_submissions
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = sap_submissions.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS sap_submissions_student_insert ON public.sap_submissions;
CREATE POLICY sap_submissions_student_insert ON public.sap_submissions
  FOR INSERT WITH CHECK (student_id = auth.uid() AND public.current_sgi_role() = 'student');

DROP POLICY IF EXISTS sap_submissions_mentor_admin_update ON public.sap_submissions;
CREATE POLICY sap_submissions_mentor_admin_update ON public.sap_submissions
  FOR UPDATE USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = sap_submissions.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

-- 4. Attendance Sessions, Records & OD
DROP POLICY IF EXISTS att_sessions_select ON public.attendance_sessions;
CREATE POLICY att_sessions_select ON public.attendance_sessions
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS att_sessions_mentor_admin_write ON public.attendance_sessions;
CREATE POLICY att_sessions_mentor_admin_write ON public.attendance_sessions
  FOR ALL USING (public.current_sgi_role() IN ('mentor', 'admin'))
  WITH CHECK (public.current_sgi_role() IN ('mentor', 'admin'));

DROP POLICY IF EXISTS att_records_select ON public.attendance_records;
CREATE POLICY att_records_select ON public.attendance_records
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = attendance_records.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS att_records_mentor_admin_write ON public.attendance_records;
CREATE POLICY att_records_mentor_admin_write ON public.attendance_records
  FOR ALL USING (public.current_sgi_role() IN ('mentor', 'admin'))
  WITH CHECK (public.current_sgi_role() IN ('mentor', 'admin'));

DROP POLICY IF EXISTS od_requests_select ON public.od_requests;
CREATE POLICY od_requests_select ON public.od_requests
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = od_requests.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS od_requests_student_insert ON public.od_requests;
CREATE POLICY od_requests_student_insert ON public.od_requests
  FOR INSERT WITH CHECK (student_id = auth.uid() AND public.current_sgi_role() = 'student');

DROP POLICY IF EXISTS od_requests_mentor_admin_update ON public.od_requests;
CREATE POLICY od_requests_mentor_admin_update ON public.od_requests
  FOR UPDATE USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = od_requests.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

-- 5. Coding Profiles & Claims
DROP POLICY IF EXISTS coding_profiles_select ON public.coding_profiles;
CREATE POLICY coding_profiles_select ON public.coding_profiles
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_profiles.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS coding_profiles_student_write ON public.coding_profiles;
CREATE POLICY coding_profiles_student_write ON public.coding_profiles
  FOR ALL USING (student_id = auth.uid())
  WITH CHECK (student_id = auth.uid());

DROP POLICY IF EXISTS coding_claims_select ON public.coding_manual_claims;
CREATE POLICY coding_claims_select ON public.coding_manual_claims
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_manual_claims.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS coding_claims_student_insert ON public.coding_manual_claims;
CREATE POLICY coding_claims_student_insert ON public.coding_manual_claims
  FOR INSERT WITH CHECK (student_id = auth.uid() AND public.current_sgi_role() = 'student');

DROP POLICY IF EXISTS coding_claims_mentor_update ON public.coding_manual_claims;
CREATE POLICY coding_claims_mentor_update ON public.coding_manual_claims
  FOR UPDATE USING (
    public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = coding_manual_claims.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

-- 6. Announcements & Notifications
DROP POLICY IF EXISTS announcements_select ON public.announcements;
CREATE POLICY announcements_select ON public.announcements
  FOR SELECT USING (
    public.current_sgi_role() = 'admin'
    OR author_id = auth.uid()
    OR (status = 'PUBLISHED' AND (publish_at IS NULL OR publish_at <= NOW()) AND (expires_at IS NULL OR expires_at >= NOW()))
  );

DROP POLICY IF EXISTS announcements_author_write ON public.announcements;
CREATE POLICY announcements_author_write ON public.announcements
  FOR ALL USING (public.current_sgi_role() = 'admin' OR (public.current_sgi_role() = 'mentor' AND author_id = auth.uid()))
  WITH CHECK (public.current_sgi_role() IN ('admin', 'mentor'));

DROP POLICY IF EXISTS notifications_select_update ON public.notifications;
CREATE POLICY notifications_select_update ON public.notifications
  FOR ALL USING (recipient_id = auth.uid() OR public.current_sgi_role() = 'admin');

-- 7. Immutable Audit Logs (Read by Admin; Append-only via SECURITY DEFINER RPC; No UPDATE/DELETE)
REVOKE UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;

DROP POLICY IF EXISTS audit_logs_admin_select ON public.audit_logs;
CREATE POLICY audit_logs_admin_select ON public.audit_logs
  FOR SELECT USING (public.current_sgi_role() = 'admin');

-- 8. Storage Policies for Avatars & Attachments
DROP POLICY IF EXISTS sgi_avatars_read ON storage.objects;
CREATE POLICY sgi_avatars_read ON storage.objects
  FOR SELECT USING (bucket_id = 'sgi-avatars' AND auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS sgi_avatars_owner_write ON storage.objects;
CREATE POLICY sgi_avatars_owner_write ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'sgi-avatars' AND auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS sgi_attachments_read ON storage.objects;
CREATE POLICY sgi_attachments_read ON storage.objects
  FOR SELECT USING (bucket_id = 'sgi-attachments' AND auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS sgi_attachments_auth_write ON storage.objects;
CREATE POLICY sgi_attachments_auth_write ON storage.objects
  FOR INSERT WITH CHECK (bucket_id = 'sgi-attachments' AND auth.uid() IS NOT NULL);

-- 9. Secure RPCs (Aggregate Dashboard + Login Identifier Lookup + Immutable Audit Writer)
CREATE OR REPLACE FUNCTION public.resolve_login_email(p_identifier text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT email
  FROM public.profiles
  WHERE LOWER(identifier) = LOWER(TRIM(p_identifier))
     OR LOWER(COALESCE(roll_no, '')) = LOWER(TRIM(p_identifier))
     OR LOWER(COALESCE(mentor_code, '')) = LOWER(TRIM(p_identifier))
     OR LOWER(email) = LOWER(TRIM(p_identifier))
  LIMIT 1;
$$;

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
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_identifier text;
  v_log_id uuid;
BEGIN
  SELECT role, identifier INTO v_role, v_identifier
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_role NOT IN ('admin', 'mentor') THEN
    RAISE EXCEPTION 'Unauthorized audit log attempt';
  END IF;

  INSERT INTO public.audit_logs (
    action, entity_type, entity_id, actor_id, actor_identifier, actor_role, previous_value, updated_value, reason
  )
  VALUES (
    p_action, p_entity_type, p_entity_id, auth.uid(), v_identifier, v_role, p_previous_value, p_updated_value, p_reason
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
SET search_path = public
AS $$
DECLARE
  v_role text;
  v_result jsonb;
BEGIN
  SELECT public.current_sgi_role() INTO v_role;
  IF v_role <> 'admin' THEN
    RAISE EXCEPTION 'Only authenticated Admins can query institutional dashboard aggregates';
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
