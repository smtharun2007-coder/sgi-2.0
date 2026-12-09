-- ============================================================================
-- SGI 2.0 — 0001: Core Institutional Schema, User Profiles & Shared Tables
-- Must execute first so public.profiles and public.current_sgi_role() exist
-- before module migrations (LEAP, Admin RLS, Monitoring, Email & Support).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Core Identity & Profiles (linked to Supabase Auth)
CREATE TABLE IF NOT EXISTS public.profiles (
  id                   uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role                 text NOT NULL CHECK (role IN ('student', 'mentor', 'admin')),
  identifier           text NOT NULL UNIQUE,
  roll_no              text UNIQUE,
  reg_no               text UNIQUE,
  mentor_code          text UNIQUE,
  name                 text NOT NULL,
  email                text NOT NULL UNIQUE,
  phone                text NOT NULL DEFAULT '',
  department           text NOT NULL,
  year_label           text NOT NULL DEFAULT 'III Year',
  section              text NOT NULL DEFAULT 'A',
  batch_no             text NOT NULL DEFAULT 'All',
  current_semester     integer NOT NULL DEFAULT 5 CHECK (current_semester BETWEEN 1 AND 8),
  assigned_mentor_id   uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_mentor_code text,
  account_status       text NOT NULL DEFAULT 'Active' CHECK (account_status IN ('Active', 'Inactive', 'Suspended')),
  avatar_url           text,
  profile_completed    boolean NOT NULL DEFAULT FALSE,
  created_at           timestamptz NOT NULL DEFAULT NOW(),
  updated_at           timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_role_dept_batch
  ON public.profiles (role, department, batch_no, year_label, section, account_status);
CREATE INDEX IF NOT EXISTS idx_profiles_assigned_mentor
  ON public.profiles (assigned_mentor_id, assigned_mentor_code);

-- Authoritative role helper (defined immediately after public.profiles exists)
CREATE OR REPLACE FUNCTION public.current_sgi_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role::text FROM public.profiles WHERE id = auth.uid();
$$;

-- 2. Academic Years, Batches, Semesters & Subjects
CREATE TABLE IF NOT EXISTS public.academic_years (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label       text NOT NULL UNIQUE,
  start_date  date NOT NULL,
  end_date    date NOT NULL,
  status      text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('UPCOMING', 'ACTIVE', 'CLOSED')),
  created_by  uuid REFERENCES public.profiles(id),
  created_at  timestamptz NOT NULL DEFAULT NOW(),
  updated_at  timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_academic_year_dates CHECK (end_date > start_date)
);

CREATE TABLE IF NOT EXISTS public.batches (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no             text NOT NULL UNIQUE,
  academic_year_id     uuid REFERENCES public.academic_years(id) ON DELETE RESTRICT,
  academic_year_label  text NOT NULL,
  department           text NOT NULL,
  year_label           text NOT NULL,
  section              text NOT NULL,
  semester_no          integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  assigned_mentor_code text NOT NULL,
  status               text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'ARCHIVED')),
  created_at           timestamptz NOT NULL DEFAULT NOW(),
  updated_at           timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_batches_lookup ON public.batches (department, year_label, section, semester_no);

CREATE TABLE IF NOT EXISTS public.semesters (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  academic_year_id    uuid REFERENCES public.academic_years(id) ON DELETE CASCADE,
  academic_year_label text NOT NULL,
  semester_no         integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  department          text NOT NULL,
  batch_no            text NOT NULL,
  start_date          date NOT NULL,
  end_date            date NOT NULL,
  status              text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'LOCKED')),
  reopen_count        integer NOT NULL DEFAULT 0 CHECK (reopen_count >= 0),
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_semester_batch UNIQUE (academic_year_label, semester_no, department, batch_no),
  CONSTRAINT chk_sem_dates CHECK (end_date > start_date)
);

CREATE TABLE IF NOT EXISTS public.subjects (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL,
  full_name     text NOT NULL,
  short_name    text NOT NULL,
  subject_type  text NOT NULL CHECK (subject_type IN ('Theory', 'Lab', 'Integrated', 'Elective')),
  credits       integer NOT NULL CHECK (credits BETWEEN 0 AND 10),
  semester_no   integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  department    text NOT NULL,
  batch_no      text NOT NULL,
  faculty_name  text NOT NULL,
  is_active     boolean NOT NULL DEFAULT TRUE,
  created_at    timestamptz NOT NULL DEFAULT NOW(),
  updated_at    timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_subject_batch_sem UNIQUE (code, department, batch_no, semester_no)
);

CREATE INDEX IF NOT EXISTS idx_subjects_dept_sem_batch ON public.subjects (department, semester_no, batch_no, is_active);

-- 3. Versioned Academic & SGI Rules + System Settings
CREATE TABLE IF NOT EXISTS public.sgi_rule_versions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_number           integer NOT NULL UNIQUE,
  effective_from           timestamptz NOT NULL DEFAULT NOW(),
  academic_weight          numeric(4,2) NOT NULL DEFAULT 0.40 CHECK (academic_weight >= 0),
  skills_weight            numeric(4,2) NOT NULL DEFAULT 0.20 CHECK (skills_weight >= 0),
  projects_weight          numeric(4,2) NOT NULL DEFAULT 0.10 CHECK (projects_weight >= 0),
  activities_weight        numeric(4,2) NOT NULL DEFAULT 0.20 CHECK (activities_weight >= 0),
  discipline_weight        numeric(4,2) NOT NULL DEFAULT 0.10 CHECK (discipline_weight >= 0),
  cat1_max_marks           integer NOT NULL DEFAULT 50 CHECK (cat1_max_marks > 0),
  cat2_max_marks           integer NOT NULL DEFAULT 50 CHECK (cat2_max_marks > 0),
  cat3_max_marks           integer NOT NULL DEFAULT 100 CHECK (cat3_max_marks > 0),
  ca_max_marks             integer NOT NULL DEFAULT 100 CHECK (ca_max_marks > 0),
  attendance_warning_pct   numeric(5,2) NOT NULL DEFAULT 75.00 CHECK (attendance_warning_pct BETWEEN 0 AND 100),
  attendance_excellent_pct numeric(5,2) NOT NULL DEFAULT 90.00 CHECK (attendance_excellent_pct BETWEEN 0 AND 100),
  projects_enabled         boolean NOT NULL DEFAULT TRUE,
  notes                    text NOT NULL DEFAULT '',
  updated_by               text NOT NULL,
  is_active                boolean NOT NULL DEFAULT TRUE,
  created_at               timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_sgi_weights_sum CHECK (academic_weight + skills_weight + projects_weight + activities_weight + discipline_weight = 1.00)
);

CREATE TABLE IF NOT EXISTS public.system_settings (
  setting_key   text PRIMARY KEY,
  category      text NOT NULL,
  setting_value jsonb NOT NULL,
  updated_by    text NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT NOW()
);

-- 4. Student Academic & SGI Records (No duplicate calculation source of truth)
CREATE TABLE IF NOT EXISTS public.student_academics (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  roll_no             text NOT NULL,
  academic_year_label text NOT NULL,
  semester_no         integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  cat1_avg            numeric(5,2),
  cat2_avg            numeric(5,2),
  cat3_avg            numeric(5,2),
  ca_percent          numeric(5,2),
  prev_gpa            numeric(4,2) NOT NULL DEFAULT 0,
  gpa                 numeric(4,2) NOT NULL DEFAULT 0,
  cgpa                numeric(4,2) NOT NULL DEFAULT 0,
  attendance_pct      numeric(5,2) NOT NULL DEFAULT 0,
  academic_score      numeric(4,2) NOT NULL DEFAULT 0,
  skills_score        numeric(4,2) NOT NULL DEFAULT 0,
  projects_score      numeric(4,2) NOT NULL DEFAULT 0,
  activities_score    numeric(4,2) NOT NULL DEFAULT 0,
  discipline_score    numeric(4,2) NOT NULL DEFAULT 0,
  final_sgi           numeric(4,2) NOT NULL DEFAULT 0,
  sgi_grade           text NOT NULL DEFAULT 'D',
  rule_version        integer NOT NULL DEFAULT 1,
  approval_status     text NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'VERIFIED', 'REJECTED')),
  updated_at          timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_student_sem_academic UNIQUE (student_id, semester_no)
);

CREATE INDEX IF NOT EXISTS idx_student_academics_lookup ON public.student_academics (roll_no, semester_no, final_sgi);

-- 5. Attendance Administration & OD Tables (Half-Day Rules Preserved)
CREATE TABLE IF NOT EXISTS public.attendance_sessions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_no          text NOT NULL,
  department        text NOT NULL,
  academic_year     text NOT NULL,
  semester_no       integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  session_date      date NOT NULL,
  period_no         integer NOT NULL CHECK (period_no BETWEEN 1 AND 8),
  half_day_slot     text NOT NULL CHECK (half_day_slot IN ('AM_H1', 'AM_OTHER', 'PM_H5', 'PM_OTHER')),
  subject_code      text NOT NULL,
  status            text NOT NULL DEFAULT 'SCHEDULED' CHECK (status IN ('SCHEDULED', 'CONDUCTED', 'CANCELLED', 'HOLIDAY')),
  marked_by_mentor  text,
  locked            boolean NOT NULL DEFAULT FALSE,
  created_at        timestamptz NOT NULL DEFAULT NOW(),
  updated_at        timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_att_session UNIQUE (batch_no, semester_no, session_date, period_no)
);

CREATE INDEX IF NOT EXISTS idx_att_sessions_query ON public.attendance_sessions (batch_no, semester_no, session_date, status);

CREATE TABLE IF NOT EXISTS public.attendance_records (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id        uuid NOT NULL REFERENCES public.attendance_sessions(id) ON DELETE CASCADE,
  student_id        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  roll_no           text NOT NULL,
  mark_status       text NOT NULL CHECK (mark_status IN ('PRESENT', 'ABSENT', 'OD')),
  original_status   text,
  correction_reason text,
  corrected_by      text,
  corrected_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_att_record_student UNIQUE (session_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_att_records_student ON public.attendance_records (student_id, mark_status);

CREATE TABLE IF NOT EXISTS public.od_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  roll_no           text NOT NULL,
  assigned_mentor   text NOT NULL,
  from_date         date NOT NULL,
  to_date           date NOT NULL,
  session_scope     text NOT NULL CHECK (session_scope IN ('MORNING', 'AFTERNOON', 'FULL_DAY')),
  category          text NOT NULL,
  reason            text NOT NULL,
  proof_url         text,
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  mentor_remarks    text,
  reviewed_by       text,
  reviewed_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT NOW()
);

-- 6. SAP Independent Assessment Tables
CREATE TABLE IF NOT EXISTS public.sap_submissions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id        uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll      text NOT NULL,
  academic_year     text NOT NULL,
  semester_no       integer NOT NULL CHECK (semester_no BETWEEN 1 AND 8),
  category_number   integer NOT NULL CHECK (category_number BETWEEN 1 AND 9),
  event_title       text NOT NULL,
  claimed_points    numeric(6,2) NOT NULL CHECK (claimed_points >= 0),
  awarded_points    numeric(6,2) CHECK (awarded_points >= 0),
  proof_url         text NOT NULL,
  status            text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'CLARIFICATION_REQUESTED', 'APPROVED', 'REJECTED')),
  assigned_mentor   text NOT NULL,
  mentor_remarks    text,
  created_at        timestamptz NOT NULL DEFAULT NOW(),
  updated_at        timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sap_sub_student_sem ON public.sap_submissions (student_id, semester_no, status);

-- 7. Coding Profiles (URL-only + 24h sync metadata; separate from SGI score)
CREATE TABLE IF NOT EXISTS public.coding_profiles (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id              uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll            text NOT NULL,
  platform                text NOT NULL CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub')),
  profile_url             text NOT NULL,
  username                text NOT NULL,
  sync_status             text NOT NULL DEFAULT 'Connected' CHECK (sync_status IN ('Connected', 'Syncing', 'Synced', 'Sync Failed', 'Data Unavailable')),
  snapshot_data           jsonb,
  last_attempted_sync_at  timestamptz,
  last_successful_sync_at timestamptz,
  next_scheduled_sync_at  timestamptz,
  last_error              text,
  updated_at              timestamptz NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_coding_student_platform UNIQUE (student_id, platform),
  CONSTRAINT uq_coding_platform_username UNIQUE (platform, username)
);

CREATE TABLE IF NOT EXISTS public.coding_manual_claims (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_roll    text NOT NULL,
  assigned_mentor text NOT NULL,
  platform        text NOT NULL CHECK (platform IN ('LeetCode', 'HackerRank', 'GitHub')),
  profile_url     text NOT NULL,
  statistic_label text NOT NULL,
  claimed_value   text NOT NULL,
  evidence_url    text NOT NULL,
  explanation     text NOT NULL,
  status          text NOT NULL DEFAULT 'Student Submitted' CHECK (status IN ('Student Submitted', 'Mentor Verified', 'Rejected')),
  mentor_remarks  text,
  reviewed_by     text,
  reviewed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT NOW()
);

-- 8. Announcements & Notifications
CREATE TABLE IF NOT EXISTS public.announcements (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title              text NOT NULL,
  body_sanitized     text NOT NULL,
  category_type      text NOT NULL,
  badge_color        text NOT NULL DEFAULT '#3B82F6',
  priority           text NOT NULL DEFAULT 'Normal' CHECK (priority IN ('Normal', 'Important', 'Urgent')),
  status             text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'PUBLISHED', 'ARCHIVED')),
  target_role        text NOT NULL DEFAULT 'All' CHECK (target_role IN ('All', 'Students', 'Mentors')),
  target_departments text[] NOT NULL DEFAULT ARRAY['All']::text[],
  target_batches     text[] NOT NULL DEFAULT ARRAY['All']::text[],
  target_years       text[] NOT NULL DEFAULT ARRAY['All']::text[],
  target_sections    text[] NOT NULL DEFAULT ARRAY['All']::text[],
  recipient_rolls    text[] NOT NULL DEFAULT ARRAY[]::text[],
  attachments        jsonb NOT NULL DEFAULT '[]'::jsonb,
  publish_at         timestamptz,
  expires_at         timestamptz,
  author_id          uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  author_role        text NOT NULL CHECK (author_role IN ('mentor', 'admin')),
  created_at         timestamptz NOT NULL DEFAULT NOW(),
  updated_at         timestamptz NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id    uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_role  text NOT NULL CHECK (recipient_role IN ('student', 'mentor', 'admin', 'all')),
  title           text NOT NULL,
  message_plain   text NOT NULL,
  category        text NOT NULL,
  target_path     text NOT NULL DEFAULT '/notifications',
  attachment_name text,
  is_read         boolean NOT NULL DEFAULT FALSE,
  created_at      timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_recipient ON public.notifications (recipient_id, is_read, created_at DESC);

-- 9. Centralized Immutable Audit Logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action           text NOT NULL,
  entity_type      text NOT NULL,
  entity_id        text NOT NULL,
  actor_id         uuid REFERENCES auth.users(id),
  actor_identifier text NOT NULL,
  actor_role       text NOT NULL CHECK (actor_role IN ('admin', 'mentor', 'system')),
  previous_value   jsonb,
  updated_value    jsonb,
  reason           text,
  created_at       timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity_time ON public.audit_logs (entity_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_time ON public.audit_logs (actor_identifier, created_at DESC);

-- 10. Storage Buckets (Private / Scoped)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('sgi-avatars', 'sgi-avatars', false, 2097152, ARRAY['image/png', 'image/jpeg', 'image/webp']),
  ('sgi-attachments', 'sgi-attachments', false, 5242880, ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf'])
ON CONFLICT (id) DO NOTHING;
