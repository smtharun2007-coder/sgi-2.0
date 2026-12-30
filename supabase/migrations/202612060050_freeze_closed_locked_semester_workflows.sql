-- ============================================================================
-- SGI 2.0 — 0050: Freeze Closed / Locked Semester SGI Applications
-- Ensures that when Admin sets a semester's status to CLOSED or LOCKED in
-- `public.semesters`, NEITHER Students NOR Mentors (nor Admin reopen/decide)
-- can edit, submit, withdraw, delete, upload documents, approve/reject, or
-- reopen workflow steps for that semester unless Admin sets it back to OPEN.
-- Depends on 202612060001–202612060049 (forward-only migration).
-- ============================================================================

-- 1. Central guard checking `public.semesters.status = 'OPEN'` when a semester
--    configuration row exists for the student's batch / department / semester.
CREATE OR REPLACE FUNCTION public.assert_sgi_semester_open_for_workflow(
  p_student_id uuid,
  p_semester_no integer,
  p_wf_batch text DEFAULT NULL,
  p_wf_department text DEFAULT NULL,
  p_action_label text DEFAULT 'modifying this SGI semester application'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_batch text;
  v_dept text;
  v_sem public.semesters%ROWTYPE;
BEGIN
  IF p_student_id IS NULL OR p_semester_no IS NULL THEN
    RETURN;
  END IF;

  SELECT
    COALESCE(NULLIF(TRIM(p.batch_no), ''), NULLIF(TRIM(p_wf_batch), '')),
    COALESCE(NULLIF(TRIM(p.department), ''), NULLIF(TRIM(p_wf_department), ''))
    INTO v_batch, v_dept
    FROM public.profiles p
   WHERE p.id = p_student_id;

  IF v_batch IS NULL OR UPPER(TRIM(v_batch)) = 'ALL' THEN
    RETURN;
  END IF;

  SELECT s.*
    INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(v_batch))
     AND s.semester_no = p_semester_no
     AND (
       v_dept IS NULL
       OR UPPER(TRIM(s.department)) IN (UPPER(TRIM(v_dept)), 'ALL')
     )
   ORDER BY (UPPER(TRIM(s.department)) = UPPER(TRIM(COALESCE(v_dept, '')))) DESC,
            s.updated_at DESC
   LIMIT 1;

  IF v_sem.id IS NOT NULL AND v_sem.status <> 'OPEN' THEN
    RAISE EXCEPTION 'Semester % for batch "%" is %. Reopen the semester in Admin -> Academics before %.',
      p_semester_no,
      v_batch,
      v_sem.status,
      p_action_label;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_sgi_semester_open_for_workflow(uuid, integer, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. Enforce open-semester gate inside `lock_own_student_workflow` (covers all
--    student CAT save, credit subjects, verification, Final CA, SGI submit,
--    withdraw, and unstarted workflow delete RPCs).
CREATE OR REPLACE FUNCTION public.lock_own_student_workflow(p_workflow_id uuid)
RETURNS public.student_semester_workflows
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_student FROM public.profiles WHERE id = auth.uid();
  IF v_student.id IS NULL OR v_student.role <> 'student' OR v_student.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  SELECT * INTO v_wf FROM public.student_semester_workflows WHERE id = p_workflow_id FOR UPDATE;
  IF v_wf.id IS NULL OR v_wf.student_id <> auth.uid() THEN
    RAISE EXCEPTION 'Semester workflow not found for current student.';
  END IF;

  PERFORM public.assert_sgi_semester_open_for_workflow(
    v_wf.student_id,
    v_wf.semester_no,
    v_wf.batch_no,
    v_wf.department,
    'editing, submitting, withdrawing, or deleting this SGI semester application'
  );

  RETURN v_wf;
END;
$$;

REVOKE ALL ON FUNCTION public.lock_own_student_workflow(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3. Trigger guards covering Mentor/Admin approvals (`decide_academic_approval`),
--    step reopens (`reopen_student_semester_step`), subject records, and docs.
--    Note: INSERT/UPDATE only (never DELETE) so cascading user deletions remain safe.
CREATE OR REPLACE FUNCTION public.tg_freeze_closed_locked_semester_workflow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  PERFORM public.assert_sgi_semester_open_for_workflow(
    NEW.student_id,
    NEW.semester_no,
    NEW.batch_no,
    NEW.department,
    'updating, approving, or reopening this SGI semester application'
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_freeze_closed_locked_semester_workflow()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_freeze_closed_locked_semester_workflow ON public.student_semester_workflows;
CREATE TRIGGER trg_freeze_closed_locked_semester_workflow
  BEFORE INSERT OR UPDATE ON public.student_semester_workflows
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_freeze_closed_locked_semester_workflow();

CREATE OR REPLACE FUNCTION public.tg_freeze_closed_locked_workflow_child()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_wf public.student_semester_workflows%ROWTYPE;
BEGIN
  IF NEW.workflow_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT *
    INTO v_wf
    FROM public.student_semester_workflows
   WHERE id = NEW.workflow_id;

  IF v_wf.id IS NOT NULL THEN
    PERFORM public.assert_sgi_semester_open_for_workflow(
      v_wf.student_id,
      v_wf.semester_no,
      v_wf.batch_no,
      v_wf.department,
      'modifying or deciding SGI workflow records or approvals'
    );
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.tg_freeze_closed_locked_workflow_child()
  FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS trg_freeze_closed_locked_approval_requests ON public.academic_approval_requests;
CREATE TRIGGER trg_freeze_closed_locked_approval_requests
  BEFORE INSERT OR UPDATE ON public.academic_approval_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_freeze_closed_locked_workflow_child();

DROP TRIGGER IF EXISTS trg_freeze_closed_locked_subject_records ON public.student_subject_records;
CREATE TRIGGER trg_freeze_closed_locked_subject_records
  BEFORE INSERT OR UPDATE ON public.student_subject_records
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_freeze_closed_locked_workflow_child();

DROP TRIGGER IF EXISTS trg_freeze_closed_locked_semester_documents ON public.student_semester_documents;
CREATE TRIGGER trg_freeze_closed_locked_semester_documents
  BEFORE INSERT OR UPDATE ON public.student_semester_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.tg_freeze_closed_locked_workflow_child();
