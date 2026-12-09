-- ============================================================================
-- SGI 2.0 — 0005: Email Services, Support Requests, Private Attachments & Delivery Logs
-- Depends on 202612060001_core_schema_profiles_and_shared_tables.sql
-- Preserves complete Phase 14 schema, constraints, bucket & RLS protections.
-- ============================================================================

-- 1. Support Requests Table
CREATE TABLE IF NOT EXISTS public.support_requests (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_code          text NOT NULL UNIQUE,
  user_id               uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  student_name          text NOT NULL,
  roll_number           text NOT NULL,
  email                 text NOT NULL,
  category              text NOT NULL CHECK (
    category IN (
      'Login and Account',
      'Attendance',
      'Academics',
      'OD Applications',
      'LEAP',
      'SAP',
      'Coding Profiles',
      'Technical Issue',
      'Other'
    )
  ),
  subject               text NOT NULL,
  message               text NOT NULL,
  attachment_path       text,
  attachment_name       text,
  status                text NOT NULL DEFAULT 'Submitted'
    CHECK (status IN ('Submitted', 'Received', 'In Progress', 'Resolved', 'Closed')),
  email_delivery_status text NOT NULL DEFAULT 'PENDING'
    CHECK (email_delivery_status IN ('PENDING', 'DELIVERED', 'FAILED')),
  email_error           text,
  admin_remarks         text,
  reviewed_by           text,
  reviewed_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT NOW(),
  updated_at            timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_requests_user_time
  ON public.support_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_support_requests_admin_filter
  ON public.support_requests (status, category, created_at DESC);

-- 2. Email Delivery Logs (Never stores SMTP passwords, App Passwords, or OAuth tokens)
CREATE TABLE IF NOT EXISTS public.email_delivery_logs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  support_request_id  uuid REFERENCES public.support_requests(id) ON DELETE SET NULL,
  template_key        text NOT NULL,
  recipient_email     text NOT NULL,
  provider            text NOT NULL, -- 'gmail_smtp' | 'gmail_api' | 'resend'
  status              text NOT NULL CHECK (status IN ('SENT', 'FAILED')),
  provider_message_id text,
  error_message       text,
  created_at          timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_email_delivery_logs_req
  ON public.email_delivery_logs (support_request_id, created_at DESC);

-- 3. Private Storage Bucket for Support Attachments (<= 5 MB)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'sgi-support-attachments',
  'sgi-support-attachments',
  false,
  5242880,
  ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
)
ON CONFLICT (id) DO NOTHING;

-- 4. Strict Row Level Security
ALTER TABLE public.support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_delivery_logs ENABLE ROW LEVEL SECURITY;

-- Students read ONLY their own support requests; Mentors cannot view institutional support; Admins view all
DROP POLICY IF EXISTS support_requests_select ON public.support_requests;
CREATE POLICY support_requests_select ON public.support_requests
  FOR SELECT USING (
    user_id = auth.uid()
    OR public.current_sgi_role() = 'admin'
  );

-- Students submit ONLY for themselves; cannot set Admin status/remarks on insert
DROP POLICY IF EXISTS support_requests_student_insert ON public.support_requests;
CREATE POLICY support_requests_student_insert ON public.support_requests
  FOR INSERT WITH CHECK (
    user_id = auth.uid()
    AND public.current_sgi_role() = 'student'
    AND status = 'Submitted'
    AND admin_remarks IS NULL
  );

-- Only Admins can update status / remarks
DROP POLICY IF EXISTS support_requests_admin_update ON public.support_requests;
CREATE POLICY support_requests_admin_update ON public.support_requests
  FOR UPDATE USING (public.current_sgi_role() = 'admin')
  WITH CHECK (public.current_sgi_role() = 'admin');

-- Email delivery logs readable strictly by Admin
DROP POLICY IF EXISTS email_logs_admin_select ON public.email_delivery_logs;
CREATE POLICY email_logs_admin_select ON public.email_delivery_logs
  FOR SELECT USING (public.current_sgi_role() = 'admin');

-- Support Attachment Storage Policies (Owner folder + Admin only)
DROP POLICY IF EXISTS support_attachments_select ON storage.objects;
CREATE POLICY support_attachments_select ON storage.objects
  FOR SELECT USING (
    bucket_id = 'sgi-support-attachments'
    AND (
      public.current_sgi_role() = 'admin'
      OR (storage.foldername(name))[1] = auth.uid()::text
    )
  );

DROP POLICY IF EXISTS support_attachments_insert ON storage.objects;
CREATE POLICY support_attachments_insert ON storage.objects
  FOR INSERT WITH CHECK (
    bucket_id = 'sgi-support-attachments'
    AND auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  );
