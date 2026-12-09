-- ============================================================================
-- SGI 2.0 — 0012: Stage 5.1A Staging-Readiness Security Hardening
-- Depends on 202612060001–202612060011 (does NOT modify migrations 0001–0011).
--
-- Applies local security fixes identified in the Stage 5 Staging Readiness Audit:
--   1. Include `pg_temp` explicitly in Migration 0011 SECURITY DEFINER search_path.
--   2. Enforce active-account checks (`current_active_sgi_role() IS NOT NULL`) on
--      Migration 0009 student self-SELECT policies and Storage owner DELETE policies.
--   3. Replace whole-table authenticated UPDATE grants on `od_requests`,
--      `coding_manual_claims`, and `support_requests` with review-column-only grants.
--   4. Close direct REST client INSERT/UPDATE bypass on `leap_registration_windows`
--      so all client mutations flow through hardened audited RPCs.
-- ============================================================================

-- 1. Include pg_temp in Migration 0011 SECURITY DEFINER search_path
ALTER FUNCTION public.claim_due_push_deliveries(integer, integer, integer)
  SET search_path = pg_catalog, public, pg_temp;

ALTER FUNCTION public.finalize_push_delivery_attempt(
  uuid, timestamptz, text, integer, text, timestamptz, integer
)
  SET search_path = pg_catalog, public, pg_temp;

-- 2. Enforce active-account check on Migration 0009 student self-SELECT policies
DROP POLICY IF EXISTS stu_sem_wf_select ON public.student_semester_workflows;
CREATE POLICY stu_sem_wf_select ON public.student_semester_workflows
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR (student_id = auth.uid() AND public.current_active_sgi_role() IS NOT NULL)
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
    OR (student_id = auth.uid() AND public.current_active_sgi_role() IS NOT NULL)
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
    OR (student_id = auth.uid() AND public.current_active_sgi_role() IS NOT NULL)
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

-- 3. Enforce active-account check on Storage owner DELETE policies
DROP POLICY IF EXISTS sgi_avatars_owner_delete ON storage.objects;
CREATE POLICY sgi_avatars_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'sgi-avatars'
    AND public.current_active_sgi_role() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

DROP POLICY IF EXISTS sgi_attachments_owner_delete ON storage.objects;
CREATE POLICY sgi_attachments_owner_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'sgi-attachments'
    AND public.current_active_sgi_role() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- 4. Column-restrict authenticated UPDATE grants on reviewable operational tables
--    Prevents authenticated reviewers from mutating student_id, payloads, dates, or content.
REVOKE UPDATE ON TABLE public.od_requests FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status, mentor_remarks, reviewed_by, reviewed_at)
  ON TABLE public.od_requests TO authenticated;

REVOKE UPDATE ON TABLE public.coding_manual_claims FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status, mentor_remarks, reviewed_by, reviewed_at)
  ON TABLE public.coding_manual_claims TO authenticated;

REVOKE UPDATE ON TABLE public.support_requests FROM PUBLIC, anon, authenticated;
GRANT UPDATE (status, admin_remarks, reviewed_by, reviewed_at, updated_at)
  ON TABLE public.support_requests TO authenticated;

-- 5. Close direct REST client writes on leap_registration_windows (RPC + service_role only)
REVOKE INSERT, UPDATE ON TABLE public.leap_registration_windows FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.leap_registration_windows TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leap_registration_windows TO service_role;

DROP POLICY IF EXISTS leap_windows_manage_mentor_admin ON public.leap_registration_windows;
DROP POLICY IF EXISTS leap_windows_update_admin_mentor ON public.leap_registration_windows;
