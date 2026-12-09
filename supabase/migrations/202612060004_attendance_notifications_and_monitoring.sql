-- ============================================================================
-- SGI 2.0 — 0004: Centralized Notifications, Cumulative Attendance Monitoring,
-- Monthly Private Attendance Reports & Scheduled Job Ledger
-- Depends on 202612060001_core_schema_profiles_and_shared_tables.sql
-- ============================================================================

-- 1. Extend notifications with delivery metadata & idempotent deduplication
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS notification_type text NOT NULL DEFAULT 'Announcement',
  ADD COLUMN IF NOT EXISTS related_record_id text,
  ADD COLUMN IF NOT EXISTS dedupe_key text,
  ADD COLUMN IF NOT EXISTS delivery_status text NOT NULL DEFAULT 'DELIVERED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'chk_notifications_delivery_status'
       AND conrelid = 'public.notifications'::regclass
  ) THEN
    ALTER TABLE public.notifications
      ADD CONSTRAINT chk_notifications_delivery_status
      CHECK (delivery_status IN ('SENT', 'DELIVERED', 'FAILED'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_dedupe_recipient
  ON public.notifications (recipient_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_role_type_created
  ON public.notifications (recipient_id, notification_type, is_read, created_at DESC);

-- 2. Compulsory Notification Policy: notifications are mandatory across all roles (no opt-out preference table)

-- 3. Cumulative Attendance Threshold Alert State (Duplicate Prevention + Recovery Support)
CREATE TABLE IF NOT EXISTS public.attendance_threshold_alerts (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll      text NOT NULL,
  academic_year     text NOT NULL,
  semester_no       integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  metric_scope      text NOT NULL, -- 'OVERALL_80' or 'SUBJECT_60:<CODE>'
  subject_code      text,
  subject_name      text,
  threshold_pct     numeric(5,2) NOT NULL,
  last_pct          numeric(5,2) NOT NULL,
  attended_count    integer NOT NULL,
  conducted_count   integer NOT NULL,
  is_active_breach  boolean NOT NULL DEFAULT TRUE,
  breach_epoch      integer NOT NULL DEFAULT 1,
  last_notified_at  timestamptz,
  resolved_at       timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_att_threshold_state UNIQUE (student_id, semester_no, metric_scope)
);

CREATE INDEX IF NOT EXISTS idx_att_threshold_student
  ON public.attendance_threshold_alerts (student_id, is_active_breach);

-- 4. Private Monthly Cumulative Semester Attendance Reports (1st of Every Month)
CREATE TABLE IF NOT EXISTS public.monthly_attendance_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll        text NOT NULL,
  academic_year       text NOT NULL,
  semester_no         integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  reporting_month     text NOT NULL, -- 'YYYY-MM' in institution timezone
  overall_conducted   integer NOT NULL CHECK (overall_conducted >= 0),
  overall_attended    integer NOT NULL CHECK (overall_attended >= 0),
  overall_pct         numeric(5,2) NOT NULL CHECK (overall_pct BETWEEN 0 AND 100),
  requirement_pct     numeric(5,2) NOT NULL DEFAULT 80.00,
  subject_breakdown   jsonb NOT NULL DEFAULT '[]'::jsonb,
  warnings            text[] NOT NULL DEFAULT ARRAY[]::text[],
  report_markdown     text NOT NULL,
  delivery_status     text NOT NULL DEFAULT 'DELIVERED' CHECK (delivery_status IN ('PENDING', 'DELIVERED', 'FAILED')),
  generated_at        timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_monthly_att_report UNIQUE (student_id, semester_no, reporting_month)
);

CREATE INDEX IF NOT EXISTS idx_monthly_att_reports_student
  ON public.monthly_attendance_reports (student_id, reporting_month DESC);

-- 5. Scheduled Backend Job Execution Ledger
CREATE TABLE IF NOT EXISTS public.scheduled_job_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_name        text NOT NULL,
  reporting_key   text,
  status          text NOT NULL CHECK (status IN ('SUCCESS', 'PARTIAL', 'FAILED')),
  processed_count integer NOT NULL DEFAULT 0,
  skipped_count   integer NOT NULL DEFAULT 0,
  error_count     integer NOT NULL DEFAULT 0,
  summary         text,
  executed_at     timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_job_runs_name_time
  ON public.scheduled_job_runs (job_name, executed_at DESC);

-- 6. Strict Row Level Security
ALTER TABLE public.attendance_threshold_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_attendance_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_job_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS att_threshold_alerts_select ON public.attendance_threshold_alerts;
CREATE POLICY att_threshold_alerts_select ON public.attendance_threshold_alerts
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = attendance_threshold_alerts.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

-- Private Monthly Attendance Reports: student sees only own; mentor sees cohort; admin sees institutional; never public
DROP POLICY IF EXISTS monthly_att_reports_select ON public.monthly_attendance_reports;
CREATE POLICY monthly_att_reports_select ON public.monthly_attendance_reports
  FOR SELECT USING (
    student_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = monthly_attendance_reports.student_id AND p.assigned_mentor_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS scheduled_job_runs_admin_select ON public.scheduled_job_runs;
CREATE POLICY scheduled_job_runs_admin_select ON public.scheduled_job_runs
  FOR SELECT USING (public.current_sgi_role() = 'admin');

-- 7. Realtime Publication Setup (Notifications & Announcements)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND tablename = 'notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND tablename = 'announcements'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.announcements;
    END IF;
  END IF;
END $$;
