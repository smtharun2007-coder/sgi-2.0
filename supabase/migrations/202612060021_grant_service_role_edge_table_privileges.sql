-- ============================================================================
-- SGI 2.0 — 0021: Minimum Scoped service_role Table Privileges
-- Preserves anon/authenticated restrictions and existing RLS policies.
-- ============================================================================

GRANT USAGE ON SCHEMA public TO service_role;

-- Interactive Edge Functions
GRANT SELECT, INSERT, UPDATE ON TABLE public.profiles TO service_role;
GRANT INSERT ON TABLE public.audit_logs TO service_role;
GRANT SELECT ON TABLE public.announcements TO service_role;
GRANT SELECT, UPDATE ON TABLE public.coding_profiles TO service_role;
GRANT SELECT, INSERT ON TABLE public.email_delivery_logs TO service_role;

-- Institutional governance lookup
GRANT SELECT ON TABLE public.system_settings TO service_role;

-- Scheduled, retention and monitoring Edge Functions
GRANT SELECT, UPDATE ON TABLE public.od_requests TO service_role;
GRANT INSERT ON TABLE public.scheduled_job_runs TO service_role;
GRANT SELECT ON TABLE public.semesters TO service_role;
GRANT SELECT ON TABLE public.subjects TO service_role;
GRANT SELECT ON TABLE public.attendance_records TO service_role;
GRANT SELECT ON TABLE public.attendance_sessions TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.attendance_threshold_alerts TO service_role;
GRANT SELECT, INSERT ON TABLE public.monthly_attendance_reports TO service_role;
GRANT INSERT ON TABLE public.leap_registration_audit_logs TO service_role;
