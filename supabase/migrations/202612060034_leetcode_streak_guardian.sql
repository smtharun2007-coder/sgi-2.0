-- ============================================================================
-- SGI 2.0 — 0034: Automated LeetCode Streak Guardian Settings & Daily Activity
-- Depends on 202612060001 - 202612060033 (forward-only; local migration).
--
-- Scope:
--   1. Per-student `public.leetcode_streak_settings` (defaults: Enabled, 08:00,
--      19:00, Asia/Kolkata). Students access & manage strictly their own row;
--      Mentors cannot alter or inspect another student's reminder settings.
--   2. Per-student per-local-date `public.leetcode_daily_activity_logs`
--      written strictly by `service_role` Edge Functions so daily completion
--      and reminder execution results remain tamper-resistant and idempotent.
--   3. Preserves existing `public.notifications`, `uq_notifications_dedupe_recipient`,
--      `public.insert_deduped_notifications`, `public.user_notification_preferences`,
--      `public.push_subscriptions`, and `public.scheduled_job_runs`.
-- ============================================================================

-- 1. Student LeetCode Streak Guardian Preferences
CREATE TABLE IF NOT EXISTS public.leetcode_streak_settings (
  student_id            uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  reminders_enabled     boolean NOT NULL DEFAULT TRUE,
  morning_reminder_time text NOT NULL DEFAULT '08:00'
                          CHECK (morning_reminder_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  evening_reminder_time text NOT NULL DEFAULT '19:00'
                          CHECK (evening_reminder_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone              text NOT NULL DEFAULT 'Asia/Kolkata'
                          CHECK (LENGTH(TRIM(timezone)) BETWEEN 2 AND 64),
  created_at            timestamptz NOT NULL DEFAULT NOW(),
  updated_at            timestamptz NOT NULL DEFAULT NOW()
);

ALTER TABLE public.leetcode_streak_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leetcode_streak_settings_select ON public.leetcode_streak_settings;
CREATE POLICY leetcode_streak_settings_select ON public.leetcode_streak_settings
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() = 'student')
    OR public.current_sgi_role() = 'admin'
  );

DROP POLICY IF EXISTS leetcode_streak_settings_insert_own ON public.leetcode_streak_settings;
CREATE POLICY leetcode_streak_settings_insert_own ON public.leetcode_streak_settings
  FOR INSERT TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.current_sgi_role() = 'student'
  );

DROP POLICY IF EXISTS leetcode_streak_settings_update_own ON public.leetcode_streak_settings;
CREATE POLICY leetcode_streak_settings_update_own ON public.leetcode_streak_settings
  FOR UPDATE TO authenticated
  USING (
    student_id = auth.uid()
    AND public.current_sgi_role() = 'student'
  )
  WITH CHECK (
    student_id = auth.uid()
    AND public.current_sgi_role() = 'student'
  );

REVOKE ALL ON TABLE public.leetcode_streak_settings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leetcode_streak_settings TO service_role;
GRANT SELECT ON TABLE public.leetcode_streak_settings TO authenticated;
GRANT INSERT (student_id, reminders_enabled, morning_reminder_time, evening_reminder_time, timezone, updated_at)
  ON TABLE public.leetcode_streak_settings TO authenticated;
GRANT UPDATE (reminders_enabled, morning_reminder_time, evening_reminder_time, timezone, updated_at)
  ON TABLE public.leetcode_streak_settings TO authenticated;

-- 2. Daily LeetCode Activity Verification & Reminder Execution Ledger
CREATE TABLE IF NOT EXISTS public.leetcode_daily_activity_logs (
  id                          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id                  uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  local_date                  date NOT NULL,
  timezone                    text NOT NULL DEFAULT 'Asia/Kolkata',
  leetcode_username           text NOT NULL,
  is_completed                boolean NOT NULL DEFAULT FALSE,
  accepted_problem_count      integer NOT NULL DEFAULT 0 CHECK (accepted_problem_count >= 0),
  current_streak              integer CHECK (current_streak IS NULL OR current_streak >= 0),
  last_accepted_submission_at timestamptz,
  last_verified_at            timestamptz,
  verification_status         text NOT NULL DEFAULT 'PENDING'
                                CHECK (verification_status IN ('PENDING', 'VERIFIED_COMPLETED', 'VERIFIED_INCOMPLETE', 'VERIFICATION_FAILED')),
  verification_error          text,
  morning_reminder_status     text NOT NULL DEFAULT 'NONE'
                                CHECK (morning_reminder_status IN ('NONE', 'SENT', 'SUPPRESSED_COMPLETED', 'SKIPPED_DISABLED', 'SKIPPED_FAILED')),
  morning_notified_at         timestamptz,
  evening_reminder_status     text NOT NULL DEFAULT 'NONE'
                                CHECK (evening_reminder_status IN ('NONE', 'SENT', 'SUPPRESSED_COMPLETED', 'SKIPPED_DISABLED', 'SKIPPED_FAILED')),
  evening_notified_at         timestamptz,
  created_at                  timestamptz NOT NULL DEFAULT NOW(),
  updated_at                  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_leetcode_daily_student_date UNIQUE (student_id, local_date)
);

CREATE INDEX IF NOT EXISTS idx_leetcode_daily_logs_date_status
  ON public.leetcode_daily_activity_logs (local_date DESC, verification_status);

CREATE INDEX IF NOT EXISTS idx_leetcode_daily_logs_student_date
  ON public.leetcode_daily_activity_logs (student_id, local_date DESC);

ALTER TABLE public.leetcode_daily_activity_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS leetcode_daily_logs_select ON public.leetcode_daily_activity_logs;
CREATE POLICY leetcode_daily_logs_select ON public.leetcode_daily_activity_logs
  FOR SELECT TO authenticated
  USING (
    (student_id = auth.uid() AND public.current_sgi_role() = 'student')
    OR public.current_sgi_role() = 'admin'
    OR (
      public.current_sgi_role() = 'mentor'
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = leetcode_daily_activity_logs.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

REVOKE ALL ON TABLE public.leetcode_daily_activity_logs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.leetcode_daily_activity_logs TO service_role;
GRANT SELECT ON TABLE public.leetcode_daily_activity_logs TO authenticated;
