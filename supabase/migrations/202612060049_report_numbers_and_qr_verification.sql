-- ============================================================================
-- Migration 0049: Universal Report Number & QR-Based Document Verification System
--
-- Architecture:
--   1. Private bucket `sgi-issued-reports` (immutable PDF storage; service_role managed)
--   2. Monotonic sequence `public.sgi_report_number_seq` (never reused)
--   3. `public.issued_reports` + immutability trigger + `public.issued_report_audit_logs`
--   4. SECURITY DEFINER server RPCs (`reserve_issued_sgi_report_server`,
--      `seal_issued_sgi_report_pdf_server`, `revoke_issued_sgi_report_server`)
--      callable strictly by `service_role` Edge Functions (`issue-sgi-report`,
--      `verify-sgi-report`).
--   5. Auto-revocation trigger when an approved semester workflow is reopened.
--   6. Strict RLS: zero `anon` table access; authenticated users can only SELECT
--      authorized reports; all writes occur strictly through Edge Functions.
-- ============================================================================

-- 1. Dedicated private Storage bucket for sealed SGI PDF reports
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('sgi-issued-reports', 'sgi-issued-reports', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;

-- 2. Monotonic database sequence for permanent Report Numbers (never reset / reused)
CREATE SEQUENCE IF NOT EXISTS public.sgi_report_number_seq
  AS bigint
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  NO CYCLE;

REVOKE ALL ON SEQUENCE public.sgi_report_number_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.sgi_report_number_seq TO service_role;

-- 3. Deterministic Report Number formatting helpers
CREATE OR REPLACE FUNCTION public.format_sgi_academic_year_code(p_ay text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean text := TRIM(COALESCE(p_ay, ''));
  v_matches text[];
  v_y1 text;
  v_y2 text;
BEGIN
  v_matches := regexp_match(v_clean, '((?:19|20)\d{2})\s*[-–/]\s*((?:19|20)?\d{2})');
  IF v_matches IS NOT NULL THEN
    v_y1 := v_matches[1];
    v_y2 := RIGHT(v_matches[2], 2);
    RETURN v_y1 || '-' || v_y2;
  END IF;
  RETURN to_char(CURRENT_DATE, 'YYYY') || '-' || RIGHT((EXTRACT(YEAR FROM CURRENT_DATE)::int + 1)::text, 2);
END;
$$;

CREATE OR REPLACE FUNCTION public.resolve_sgi_report_type_code(
  p_report_type text,
  p_semester_no integer DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  CASE TRIM(COALESCE(p_report_type, ''))
    WHEN 'semester_academic' THEN
      IF p_semester_no IS NULL OR p_semester_no < 1 OR p_semester_no > 8 THEN
        RAISE EXCEPTION 'Semester number (1-8) is required for semester_academic reports.';
      END IF;
      RETURN 'S' || LPAD(p_semester_no::text, 2, '0');
    WHEN 'overall_sgi' THEN RETURN 'OVR';
    WHEN 'subject_performance' THEN RETURN 'SUB';
    WHEN 'gpa_history' THEN RETURN 'GPA';
    WHEN 'cat_performance' THEN RETURN 'CAT';
    WHEN 'attendance' THEN RETURN 'ATT';
    WHEN 'leap_participation' THEN RETURN 'LPR';
    WHEN 'sap_report' THEN RETURN 'SAP';
    WHEN 'admin_report' THEN RETURN 'ADM';
    ELSE
      RAISE EXCEPTION 'Unsupported report_type: %', p_report_type;
  END CASE;
END;
$$;

-- 4. Permanent Issued Reports registry
CREATE TABLE IF NOT EXISTS public.issued_reports (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id     text NOT NULL UNIQUE CHECK (verification_id ~ '^[a-f0-9]{32}$'),
  report_number       text NOT NULL UNIQUE CHECK (report_number ~ '^SGI/[0-9]{4}-[0-9]{2}/[A-Z0-9]{2,5}/[0-9]{5,}$'),
  report_type         text NOT NULL CHECK (
                        report_type IN (
                          'semester_academic',
                          'overall_sgi',
                          'subject_performance',
                          'gpa_history',
                          'cat_performance',
                          'attendance',
                          'leap_participation',
                          'sap_report',
                          'admin_report'
                        )
                      ),
  report_type_code    text NOT NULL CHECK (report_type_code ~ '^[A-Z0-9]{2,5}$'),
  student_id          uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  workflow_id         uuid REFERENCES public.student_semester_workflows(id) ON DELETE SET NULL,
  semester_no         integer CHECK (semester_no IS NULL OR semester_no BETWEEN 1 AND 8),
  academic_year_label text NOT NULL CHECK (LENGTH(TRIM(academic_year_label)) BETWEEN 1 AND 40),
  academic_year_code  text NOT NULL CHECK (academic_year_code ~ '^[0-9]{4}-[0-9]{2}$'),
  report_version      integer NOT NULL DEFAULT 1 CHECK (report_version >= 1),
  previous_report_id  uuid REFERENCES public.issued_reports(id) ON DELETE SET NULL,
  is_latest           boolean NOT NULL DEFAULT TRUE,
  verification_url    text NOT NULL CHECK (LENGTH(TRIM(verification_url)) BETWEEN 10 AND 500),
  pdf_storage_bucket  text NOT NULL DEFAULT 'sgi-issued-reports' CHECK (pdf_storage_bucket = 'sgi-issued-reports'),
  pdf_storage_path    text UNIQUE,
  pdf_sha256          text CHECK (pdf_sha256 IS NULL OR pdf_sha256 ~ '^[0-9a-f]{64}$'),
  pdf_size_bytes      integer CHECK (pdf_size_bytes IS NULL OR pdf_size_bytes BETWEEN 1 AND 10485760),
  approval_status     text NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('APPROVED', 'PENDING', 'REVOKED')),
  mentor_id           text,
  approved_at         timestamptz,
  seal_id             text,
  cao_status          text NOT NULL DEFAULT 'Not Required' CHECK (cao_status IN ('Not Required', 'Pending Approval', 'Approved')),
  cao_approved_at     timestamptz,
  source_fingerprint  text,
  metadata_snapshot   jsonb NOT NULL DEFAULT '{}'::jsonb,
  issued_by           uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  issued_at           timestamptz NOT NULL DEFAULT NOW(),
  sealed_at           timestamptz,
  revoked_at          timestamptz,
  revoked_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revocation_reason   text,
  created_at          timestamptz NOT NULL DEFAULT NOW(),
  updated_at          timestamptz NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_issued_reports_latest
  ON public.issued_reports (
    COALESCE(student_id, '00000000-0000-0000-0000-000000000000'::uuid),
    report_type,
    COALESCE(semester_no, 0),
    academic_year_code
  )
  WHERE is_latest = TRUE;

CREATE INDEX IF NOT EXISTS idx_issued_reports_student_lookup
  ON public.issued_reports (student_id, report_type, semester_no, issued_at DESC);

CREATE INDEX IF NOT EXISTS idx_issued_reports_workflow
  ON public.issued_reports (workflow_id, is_latest);

CREATE INDEX IF NOT EXISTS idx_issued_reports_verification_id
  ON public.issued_reports (verification_id);

-- 5. Append-only Audit Trail for report issuance, sealing, revision, revocation, verification
CREATE TABLE IF NOT EXISTS public.issued_report_audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id   uuid NOT NULL REFERENCES public.issued_reports(id) ON DELETE RESTRICT,
  actor_id    uuid,
  actor_role  text,
  event_type  text NOT NULL CHECK (
                event_type IN (
                  'ISSUED',
                  'REVISED',
                  'PDF_SEALED',
                  'REVOKED',
                  'VERIFICATION_CHECK',
                  'INTEGRITY_FAILED'
                )
              ),
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_issued_report_audit_report_time
  ON public.issued_report_audit_logs (report_id, created_at DESC);

-- 6. Immutability & no-reuse guard triggers on issued_reports & audit logs
CREATE OR REPLACE FUNCTION public.guard_issued_reports_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Issued report records are permanent and cannot be deleted; revoke instead.';
  END IF;

  IF NEW.report_number IS DISTINCT FROM OLD.report_number
     OR NEW.verification_id IS DISTINCT FROM OLD.verification_id
     OR NEW.student_id IS DISTINCT FROM OLD.student_id
     OR NEW.report_type IS DISTINCT FROM OLD.report_type
     OR NEW.report_type_code IS DISTINCT FROM OLD.report_type_code
     OR NEW.report_version IS DISTINCT FROM OLD.report_version THEN
    RAISE EXCEPTION 'Immutable report identity fields cannot be modified.';
  END IF;

  IF OLD.pdf_sha256 IS NOT NULL AND (
    NEW.pdf_sha256 IS DISTINCT FROM OLD.pdf_sha256
    OR NEW.pdf_storage_path IS DISTINCT FROM OLD.pdf_storage_path
    OR NEW.pdf_size_bytes IS DISTINCT FROM OLD.pdf_size_bytes
  ) THEN
    RAISE EXCEPTION 'Sealed PDF SHA-256 hash and storage path are immutable.';
  END IF;

  IF OLD.approval_status = 'REVOKED' AND NEW.approval_status <> 'REVOKED' THEN
    RAISE EXCEPTION 'Revoked report numbers cannot be un-revoked; issue a new report version.';
  END IF;

  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_issued_reports_immutability ON public.issued_reports;
CREATE TRIGGER trg_guard_issued_reports_immutability
  BEFORE UPDATE OR DELETE ON public.issued_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_issued_reports_immutability();

CREATE OR REPLACE FUNCTION public.guard_issued_report_audit_append_only()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'issued_report_audit_logs is append-only.';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_issued_report_audit_append_only ON public.issued_report_audit_logs;
CREATE TRIGGER trg_guard_issued_report_audit_append_only
  BEFORE UPDATE OR DELETE ON public.issued_report_audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_issued_report_audit_append_only();

-- 7. Strict RLS & Privilege Configuration (zero anon access; clients SELECT authorized rows only)
ALTER TABLE public.issued_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.issued_report_audit_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.issued_reports FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.issued_reports TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.issued_reports TO service_role;

REVOKE ALL ON TABLE public.issued_report_audit_logs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.issued_report_audit_logs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.issued_report_audit_logs TO service_role;

DROP POLICY IF EXISTS issued_reports_select_auth ON public.issued_reports;
CREATE POLICY issued_reports_select_auth ON public.issued_reports
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR (student_id = auth.uid() AND public.current_active_sgi_role() IS NOT NULL)
    OR (
      public.current_active_sgi_role() = 'mentor'
      AND student_id IS NOT NULL
      AND EXISTS (
        SELECT 1
          FROM public.profiles p
         WHERE p.id = issued_reports.student_id
           AND p.assigned_mentor_id = auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS issued_report_audit_select_auth ON public.issued_report_audit_logs;
CREATE POLICY issued_report_audit_select_auth ON public.issued_report_audit_logs
  FOR SELECT TO authenticated
  USING (
    public.current_active_sgi_role() = 'admin'
    OR EXISTS (
      SELECT 1
        FROM public.issued_reports ir
       WHERE ir.id = issued_report_audit_logs.report_id
         AND (
           ir.student_id = auth.uid()
           OR (
             public.current_active_sgi_role() = 'mentor'
             AND EXISTS (
               SELECT 1
                 FROM public.profiles p
                WHERE p.id = ir.student_id
                  AND p.assigned_mentor_id = auth.uid()
             )
           )
         )
    )
  );

-- 8. Server-only SECURITY DEFINER RPCs for Report Number Reservation, Sealing, and Revocation
CREATE OR REPLACE FUNCTION public.reserve_issued_sgi_report_server(
  p_student_id uuid,
  p_workflow_id uuid,
  p_report_type text,
  p_semester_no integer,
  p_academic_year_label text,
  p_approval_status text,
  p_mentor_id text,
  p_approved_at timestamptz,
  p_seal_id text,
  p_cao_status text,
  p_cao_approved_at timestamptz,
  p_source_fingerprint text,
  p_metadata_snapshot jsonb,
  p_verification_base_url text,
  p_issued_by uuid,
  p_actor_role text
)
RETURNS public.issued_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ay_code text;
  v_type_code text;
  v_seq_val bigint;
  v_report_number text;
  v_verification_id text;
  v_verification_url text;
  v_prev_row public.issued_reports%ROWTYPE;
  v_next_ver integer := 1;
  v_prev_id uuid := NULL;
  v_new_row public.issued_reports%ROWTYPE;
BEGIN
  v_ay_code := public.format_sgi_academic_year_code(p_academic_year_label);
  v_type_code := public.resolve_sgi_report_type_code(p_report_type, p_semester_no);

  -- Serialize versioning per (student, report_type, semester, ay_code)
  PERFORM pg_advisory_xact_lock(
    hashtext(
      COALESCE(p_student_id::text, 'institution') || ':' ||
      p_report_type || ':' ||
      COALESCE(p_semester_no, 0)::text || ':' ||
      v_ay_code
    )
  );

  SELECT *
    INTO v_prev_row
    FROM public.issued_reports
   WHERE COALESCE(student_id, '00000000-0000-0000-0000-000000000000'::uuid) =
         COALESCE(p_student_id, '00000000-0000-0000-0000-000000000000'::uuid)
     AND report_type = p_report_type
     AND COALESCE(semester_no, 0) = COALESCE(p_semester_no, 0)
     AND academic_year_code = v_ay_code
     AND is_latest = TRUE
   LIMIT 1;

  IF FOUND THEN
    v_prev_id := v_prev_row.id;
    v_next_ver := v_prev_row.report_version + 1;
    UPDATE public.issued_reports
       SET is_latest = FALSE
     WHERE id = v_prev_row.id;
  END IF;

  v_seq_val := nextval('public.sgi_report_number_seq');
  v_report_number := 'SGI/' || v_ay_code || '/' || v_type_code || '/' || LPAD(v_seq_val::text, 5, '0');
  v_verification_id := replace(gen_random_uuid()::text, '-', '');
  v_verification_url := regexp_replace(TRIM(COALESCE(p_verification_base_url, 'https://tgsgi.vercel.app')), '/+$', '') || '/verify/' || v_verification_id;

  INSERT INTO public.issued_reports (
    verification_id,
    report_number,
    report_type,
    report_type_code,
    student_id,
    workflow_id,
    semester_no,
    academic_year_label,
    academic_year_code,
    report_version,
    previous_report_id,
    is_latest,
    verification_url,
    approval_status,
    mentor_id,
    approved_at,
    seal_id,
    cao_status,
    cao_approved_at,
    source_fingerprint,
    metadata_snapshot,
    issued_by
  )
  VALUES (
    v_verification_id,
    v_report_number,
    p_report_type,
    v_type_code,
    p_student_id,
    p_workflow_id,
    p_semester_no,
    TRIM(p_academic_year_label),
    v_ay_code,
    v_next_ver,
    v_prev_id,
    TRUE,
    v_verification_url,
    p_approval_status,
    NULLIF(TRIM(COALESCE(p_mentor_id, '')), ''),
    p_approved_at,
    NULLIF(TRIM(COALESCE(p_seal_id, '')), ''),
    COALESCE(NULLIF(TRIM(COALESCE(p_cao_status, '')), ''), 'Not Required'),
    p_cao_approved_at,
    NULLIF(TRIM(COALESCE(p_source_fingerprint, '')), ''),
    COALESCE(p_metadata_snapshot, '{}'::jsonb),
    p_issued_by
  )
  RETURNING * INTO v_new_row;

  INSERT INTO public.issued_report_audit_logs (
    report_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    v_new_row.id,
    p_issued_by,
    p_actor_role,
    CASE WHEN v_prev_id IS NOT NULL THEN 'REVISED' ELSE 'ISSUED' END,
    jsonb_build_object(
      'report_number', v_new_row.report_number,
      'report_type', v_new_row.report_type,
      'report_version', v_new_row.report_version,
      'previous_report_id', v_prev_id,
      'approval_status', v_new_row.approval_status
    )
  );

  RETURN v_new_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.seal_issued_sgi_report_pdf_server(
  p_report_id uuid,
  p_storage_path text,
  p_pdf_sha256 text,
  p_pdf_size_bytes integer,
  p_actor_id uuid,
  p_actor_role text
)
RETURNS public.issued_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.issued_reports%ROWTYPE;
BEGIN
  SELECT * INTO v_row
    FROM public.issued_reports
   WHERE id = p_report_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Issued report record not found.';
  END IF;

  IF v_row.pdf_sha256 IS NOT NULL THEN
    RAISE EXCEPTION 'Issued report PDF is already sealed and immutable.';
  END IF;

  UPDATE public.issued_reports
     SET pdf_storage_path = p_storage_path,
         pdf_sha256 = LOWER(TRIM(p_pdf_sha256)),
         pdf_size_bytes = p_pdf_size_bytes,
         sealed_at = NOW()
   WHERE id = p_report_id
   RETURNING * INTO v_row;

  INSERT INTO public.issued_report_audit_logs (
    report_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    v_row.id,
    p_actor_id,
    p_actor_role,
    'PDF_SEALED',
    jsonb_build_object(
      'report_number', v_row.report_number,
      'pdf_sha256', v_row.pdf_sha256,
      'pdf_size_bytes', v_row.pdf_size_bytes
    )
  );

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_issued_sgi_report_server(
  p_report_id uuid,
  p_actor_id uuid,
  p_actor_role text,
  p_reason text
)
RETURNS public.issued_reports
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.issued_reports%ROWTYPE;
  v_clean_reason text := NULLIF(TRIM(COALESCE(p_reason, '')), '');
BEGIN
  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'Revocation reason is required.';
  END IF;

  SELECT * INTO v_row
    FROM public.issued_reports
   WHERE id = p_report_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Issued report record not found.';
  END IF;

  IF v_row.approval_status = 'REVOKED' THEN
    RETURN v_row;
  END IF;

  UPDATE public.issued_reports
     SET approval_status = 'REVOKED',
         revoked_at = NOW(),
         revoked_by = p_actor_id,
         revocation_reason = v_clean_reason
   WHERE id = p_report_id
   RETURNING * INTO v_row;

  INSERT INTO public.issued_report_audit_logs (
    report_id,
    actor_id,
    actor_role,
    event_type,
    details
  )
  VALUES (
    v_row.id,
    p_actor_id,
    p_actor_role,
    'REVOKED',
    jsonb_build_object(
      'report_number', v_row.report_number,
      'reason', v_clean_reason
    )
  );

  RETURN v_row;
END;
$$;

REVOKE ALL ON FUNCTION public.format_sgi_academic_year_code(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.format_sgi_academic_year_code(text) TO service_role;

REVOKE ALL ON FUNCTION public.resolve_sgi_report_type_code(text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_sgi_report_type_code(text, integer) TO service_role;

REVOKE ALL ON FUNCTION public.reserve_issued_sgi_report_server(
  uuid, uuid, text, integer, text, text, text, timestamptz, text, text, timestamptz, text, jsonb, text, uuid, text
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reserve_issued_sgi_report_server(
  uuid, uuid, text, integer, text, text, text, timestamptz, text, text, timestamptz, text, jsonb, text, uuid, text
) TO service_role;

REVOKE ALL ON FUNCTION public.seal_issued_sgi_report_pdf_server(uuid, text, text, integer, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.seal_issued_sgi_report_pdf_server(uuid, text, text, integer, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_issued_sgi_report_server(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.revoke_issued_sgi_report_server(uuid, uuid, text, text) TO service_role;

-- 9. Auto-revoke existing approved reports if an academic workflow is reopened
CREATE OR REPLACE FUNCTION public.auto_revoke_reports_on_workflow_reopen()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rep RECORD;
  v_reason text;
BEGIN
  IF (OLD.sgi_approved IS TRUE AND NEW.sgi_approved IS FALSE)
     OR (NEW.reopened_count IS DISTINCT FROM OLD.reopened_count AND NEW.reopened_count > OLD.reopened_count) THEN
    v_reason := COALESCE(NULLIF(TRIM(COALESCE(NEW.last_reopened_reason, '')), ''), 'Semester workflow reopened for correction.');
    FOR v_rep IN
      SELECT id, report_number
        FROM public.issued_reports
       WHERE workflow_id = NEW.id
         AND approval_status <> 'REVOKED'
         FOR UPDATE
    LOOP
      UPDATE public.issued_reports
         SET approval_status = 'REVOKED',
             revoked_at = NOW(),
             revoked_by = NEW.last_reopened_by,
             revocation_reason = 'Superseded / Revoked: ' || v_reason
       WHERE id = v_rep.id;

      INSERT INTO public.issued_report_audit_logs (
        report_id,
        actor_id,
        actor_role,
        event_type,
        details
      )
      VALUES (
        v_rep.id,
        NEW.last_reopened_by,
        'system',
        'REVOKED',
        jsonb_build_object(
          'report_number', v_rep.report_number,
          'reason', v_reason,
          'trigger', 'workflow_reopened'
        )
      );
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_revoke_reports_on_workflow_reopen ON public.student_semester_workflows;
CREATE TRIGGER trg_auto_revoke_reports_on_workflow_reopen
  AFTER UPDATE ON public.student_semester_workflows
  FOR EACH ROW
  EXECUTE FUNCTION public.auto_revoke_reports_on_workflow_reopen();
