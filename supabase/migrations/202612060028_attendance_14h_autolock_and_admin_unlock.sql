-- ============================================================================
-- SGI 2.0 — 0028: 14-Hour Attendance Session Auto-Lock & Admin-Only Unlock
-- Depends on 202612060026_hierarchy_prerequisites_and_semester_gating.sql
-- Requirements:
--   1. Attendance marked without immediate lock automatically locks 14 hours
--      after first marking (`auto_lock_at = NOW() + interval '14 hours'`).
--   2. Mentors can still choose to lock immediately (`p_lock_session = TRUE`).
--   3. Once locked (immediately OR via the 14-hour deadline), Mentors cannot
--      modify the session; ONLY an Active Admin can unlock it (`admin_set_attendance_session_lock`),
--      which records audit metadata and opens a fresh 14-hour editing window.
-- ============================================================================

ALTER TABLE public.attendance_sessions
  ADD COLUMN IF NOT EXISTS auto_lock_at timestamptz,
  ADD COLUMN IF NOT EXISTS unlocked_by text,
  ADD COLUMN IF NOT EXISTS unlocked_at timestamptz,
  ADD COLUMN IF NOT EXISTS unlock_reason text;

-- Backfill existing unlocked CONDUCTED sessions with the 14-hour auto-lock deadline
UPDATE public.attendance_sessions
   SET auto_lock_at = COALESCE(updated_at, created_at, NOW()) + interval '14 hours',
       locked = CASE
         WHEN NOW() >= COALESCE(updated_at, created_at, NOW()) + interval '14 hours' THEN TRUE
         ELSE locked
       END
 WHERE status = 'CONDUCTED'
   AND locked = FALSE
   AND auto_lock_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_att_sessions_autolock
  ON public.attendance_sessions (auto_lock_at)
  WHERE locked = FALSE AND auto_lock_at IS NOT NULL;

-- Service-role sweep helper to persist overdue 14-hour auto-locks
CREATE OR REPLACE FUNCTION public.auto_lock_expired_attendance_sessions()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_jwt_role text;
  v_now timestamptz := NOW();
  v_locked_ids uuid[];
  v_id uuid;
  v_count integer := 0;
BEGIN
  v_jwt_role := COALESCE(
    NULLIF(current_setting('request.jwt.claim.role', true), ''),
    NULLIF(COALESCE(current_setting('request.jwt.claims', true), '{}')::jsonb ->> 'role', '')
  );
  IF v_jwt_role IS DISTINCT FROM 'service_role'
     AND session_user NOT IN ('postgres', 'supabase_admin', 'service_role') THEN
    RAISE EXCEPTION 'Forbidden: service_role required.';
  END IF;

  WITH locked_rows AS (
    UPDATE public.attendance_sessions
       SET locked = TRUE,
           updated_at = v_now
     WHERE status = 'CONDUCTED'
       AND locked = FALSE
       AND auto_lock_at IS NOT NULL
       AND v_now >= auto_lock_at
     RETURNING id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]) INTO v_locked_ids FROM locked_rows;

  v_count := COALESCE(array_length(v_locked_ids, 1), 0);

  IF v_count > 0 THEN
    FOREACH v_id IN ARRAY v_locked_ids
    LOOP
      INSERT INTO public.audit_logs (
        actor_id,
        actor_identifier,
        actor_role,
        action,
        entity_type,
        entity_id,
        reason,
        updated_value
      ) VALUES (
        NULL,
        'AUTO_14H_LOCK',
        'system',
        'ATTENDANCE_SESSION_AUTO_LOCKED',
        'ATTENDANCE_SESSION',
        v_id::text,
        'Automatically locked 14 hours after attendance marking',
        jsonb_build_object('locked', TRUE, 'auto_locked_at', v_now)
      );
    END LOOP;
  END IF;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_lock_expired_attendance_sessions()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.auto_lock_expired_attendance_sessions()
  TO service_role;

-- Update mentor_mark_attendance_session with exact 14-hour auto-lock enforcement
CREATE OR REPLACE FUNCTION public.mentor_mark_attendance_session(
  p_batch_no text,
  p_department text,
  p_academic_year text,
  p_semester_no integer,
  p_session_date date,
  p_period_no integer,
  p_half_day_slot text,
  p_subject_code text,
  p_entries jsonb,
  p_lock_session boolean DEFAULT FALSE
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_sem_other public.semesters%ROWTYPE;
  v_sess public.attendance_sessions%ROWTYPE;
  v_session_id uuid;
  v_entry jsonb;
  v_student_id uuid;
  v_seen_student_ids uuid[] := '{}'::uuid[];
  v_mark_status text;
  v_student public.profiles%ROWTYPE;
  v_marked_count integer := 0;
  v_effective_locked boolean := FALSE;
  v_now timestamptz := NOW();
  v_auto_lock_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF UPPER(TRIM(COALESCE(p_batch_no, ''))) = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE b.batch_no = p_batch_no AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE s.batch_no = b.batch_no AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', p_batch_no;
    END IF;
  END IF;

  SELECT *
    INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;

  IF v_sem.id IS NULL THEN
    SELECT *
      INTO v_sem_other
      FROM public.semesters s
     WHERE UPPER(TRIM(s.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
       AND s.semester_no = p_semester_no
     ORDER BY s.updated_at DESC
     LIMIT 1;

    IF v_sem_other.id IS NOT NULL THEN
      RAISE EXCEPTION 'Attendance blocked: Semester % for batch "%" is %. Reopen the semester manually to record attendance.', p_semester_no, p_batch_no, v_sem_other.status;
    END IF;

    RAISE EXCEPTION 'Attendance blocked: Semester % has not been created by Admin for batch "%". Create and open the semester first.', p_semester_no, p_batch_no;
  END IF;

  SELECT * INTO v_sess
    FROM public.attendance_sessions
   WHERE batch_no = p_batch_no AND semester_no = p_semester_no AND session_date = p_session_date AND period_no = p_period_no
   FOR UPDATE;

  IF v_sess.id IS NOT NULL AND v_sess.locked = FALSE AND v_sess.auto_lock_at IS NOT NULL AND v_now >= v_sess.auto_lock_at THEN
    UPDATE public.attendance_sessions
       SET locked = TRUE,
           updated_at = v_now
     WHERE id = v_sess.id;
    v_sess.locked := TRUE;

    INSERT INTO public.audit_logs (
      actor_id,
      actor_identifier,
      actor_role,
      action,
      entity_type,
      entity_id,
      reason,
      updated_value
    ) VALUES (
      NULL,
      'AUTO_14H_LOCK',
      'system',
      'ATTENDANCE_SESSION_AUTO_LOCKED',
      'ATTENDANCE_SESSION',
      v_sess.id::text,
      'Automatically locked 14 hours after attendance marking',
      jsonb_build_object('locked', TRUE, 'auto_locked_at', v_now)
    );
  END IF;

  IF v_sess.id IS NOT NULL AND v_sess.locked = TRUE AND v_caller.role <> 'admin' THEN
    RAISE EXCEPTION 'Attendance session is locked and cannot be modified by Mentors. Contact Admin to unlock.';
  END IF;
  IF v_sess.id IS NOT NULL AND UPPER(COALESCE(v_sess.status, '')) IN ('CANCELLED', 'HOLIDAY') THEN
    RAISE EXCEPTION 'Cannot mark or overwrite a % attendance session.', v_sess.status;
  END IF;

  IF jsonb_typeof(COALESCE(p_entries, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_entries must be a JSON array.';
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_entries, '[]'::jsonb))
  LOOP
    v_student_id := public.parse_safe_json_uuid(v_entry, 'student_id', 'student_id');
    IF v_student_id = ANY(v_seen_student_ids) THEN
      RAISE EXCEPTION 'Duplicate student_id (%) in attendance entries.', v_student_id;
    END IF;
    v_seen_student_ids := array_append(v_seen_student_ids, v_student_id);
  END LOOP;

  IF v_sess.id IS NULL THEN
    v_effective_locked := COALESCE(p_lock_session, FALSE);
    v_auto_lock_at := CASE WHEN v_effective_locked THEN NULL ELSE v_now + interval '14 hours' END;
    INSERT INTO public.attendance_sessions (
      batch_no, department, academic_year, semester_no, session_date, period_no,
      half_day_slot, subject_code, status, marked_by_mentor, locked, auto_lock_at
    ) VALUES (
      p_batch_no,
      COALESCE(NULLIF(TRIM(COALESCE(p_department, '')), ''), v_sem.department),
      COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), p_academic_year),
      p_semester_no,
      p_session_date,
      p_period_no,
      p_half_day_slot,
      p_subject_code,
      'CONDUCTED',
      COALESCE(v_caller.mentor_code, v_caller.identifier),
      v_effective_locked,
      v_auto_lock_at
    )
    RETURNING id INTO v_session_id;
  ELSE
    v_session_id := v_sess.id;
    v_effective_locked := COALESCE(v_sess.locked, FALSE) OR COALESCE(p_lock_session, FALSE);
    v_auto_lock_at := CASE
      WHEN v_effective_locked THEN NULL
      ELSE COALESCE(v_sess.auto_lock_at, v_now + interval '14 hours')
    END;
    UPDATE public.attendance_sessions
       SET status = 'CONDUCTED',
           marked_by_mentor = COALESCE(v_caller.mentor_code, v_caller.identifier),
           locked = v_effective_locked,
           auto_lock_at = v_auto_lock_at,
           updated_at = v_now
     WHERE id = v_session_id;
  END IF;

  FOR v_entry IN SELECT value FROM jsonb_array_elements(COALESCE(p_entries, '[]'::jsonb))
  LOOP
    v_student_id := public.parse_safe_json_uuid(v_entry, 'student_id', 'student_id');
    v_mark_status := UPPER(TRIM(COALESCE(v_entry->>'mark_status', '')));
    IF v_mark_status NOT IN ('PRESENT', 'ABSENT', 'OD') THEN
      RAISE EXCEPTION 'Invalid mark_status "%".', v_mark_status;
    END IF;

    SELECT * INTO v_student FROM public.profiles WHERE id = v_student_id AND role = 'student';
    IF v_student.id IS NULL OR v_student.batch_no IS DISTINCT FROM p_batch_no THEN
      RAISE EXCEPTION 'Student does not belong to batch "%".', p_batch_no;
    END IF;
    IF v_caller.role = 'mentor' AND v_student.assigned_mentor_id IS DISTINCT FROM v_caller.id THEN
      RAISE EXCEPTION 'Forbidden: Mentor may only mark attendance for assigned students.';
    END IF;

    INSERT INTO public.attendance_records (session_id, student_id, roll_no, mark_status, updated_at)
    VALUES (v_session_id, v_student.id, COALESCE(v_student.roll_no, v_student.identifier), v_mark_status, v_now)
    ON CONFLICT (session_id, student_id) DO UPDATE
      SET mark_status = EXCLUDED.mark_status, updated_at = v_now;
    v_marked_count := v_marked_count + 1;
  END LOOP;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_SESSION_MARKED', 'ATTENDANCE_SESSION', v_session_id::text,
    'Marked ' || v_marked_count::text || ' records',
    jsonb_build_object(
      'batch_no', p_batch_no,
      'semester_no', p_semester_no,
      'locked', v_effective_locked,
      'auto_lock_at', v_auto_lock_at,
      'marked_count', v_marked_count
    )
  );

  RETURN jsonb_build_object(
    'session_id', v_session_id,
    'marked_count', v_marked_count,
    'locked', v_effective_locked,
    'auto_lock_at', v_auto_lock_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_mark_attendance_session(text, text, text, integer, date, integer, text, text, jsonb, boolean)
  TO authenticated;

-- Admin-only RPC to unlock (granting a fresh 14h window) or lock an attendance session
CREATE OR REPLACE FUNCTION public.admin_set_attendance_session_lock(
  p_session_id uuid,
  p_locked boolean,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_admin public.profiles%ROWTYPE;
  v_sess public.attendance_sessions%ROWTYPE;
  v_reason text := TRIM(COALESCE(p_reason, ''));
  v_now timestamptz := NOW();
  v_next_auto_lock_at timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT * INTO v_admin FROM public.profiles WHERE id = auth.uid();
  IF v_admin.id IS NULL OR v_admin.role <> 'admin' OR v_admin.account_status <> 'Active' THEN
    RAISE EXCEPTION 'Forbidden: Only Active Admins may lock or unlock attendance sessions.';
  END IF;

  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'session_id is required.';
  END IF;
  IF p_locked IS NULL THEN
    RAISE EXCEPTION 'locked flag is required.';
  END IF;
  IF LENGTH(v_reason) < 5 THEN
    RAISE EXCEPTION 'Provide a mandatory governance reason (at least 5 characters).';
  END IF;

  SELECT * INTO v_sess
    FROM public.attendance_sessions
   WHERE id = p_session_id
   FOR UPDATE;

  IF v_sess.id IS NULL THEN
    RAISE EXCEPTION 'Attendance session not found.';
  END IF;
  IF UPPER(COALESCE(v_sess.status, '')) IN ('CANCELLED', 'HOLIDAY') THEN
    RAISE EXCEPTION 'Cannot change lock state of a % attendance session.', v_sess.status;
  END IF;

  IF p_locked THEN
    v_next_auto_lock_at := NULL;
    UPDATE public.attendance_sessions
       SET locked = TRUE,
           auto_lock_at = NULL,
           updated_at = v_now
     WHERE id = v_sess.id;
  ELSE
    v_next_auto_lock_at := v_now + interval '14 hours';
    UPDATE public.attendance_sessions
       SET locked = FALSE,
           auto_lock_at = v_next_auto_lock_at,
           unlocked_by = COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text),
           unlocked_at = v_now,
           unlock_reason = v_reason,
           updated_at = v_now
     WHERE id = v_sess.id;
  END IF;

  INSERT INTO public.audit_logs (
    actor_id,
    actor_identifier,
    actor_role,
    action,
    entity_type,
    entity_id,
    reason,
    previous_value,
    updated_value
  ) VALUES (
    v_admin.id,
    COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text),
    v_admin.role,
    CASE WHEN p_locked THEN 'ATTENDANCE_SESSION_LOCKED' ELSE 'ATTENDANCE_SESSION_UNLOCKED' END,
    'ATTENDANCE_SESSION',
    v_sess.id::text,
    v_reason,
    jsonb_build_object(
      'locked', v_sess.locked,
      'auto_lock_at', v_sess.auto_lock_at,
      'batch_no', v_sess.batch_no,
      'semester_no', v_sess.semester_no,
      'session_date', v_sess.session_date,
      'period_no', v_sess.period_no
    ),
    jsonb_build_object(
      'locked', p_locked,
      'auto_lock_at', v_next_auto_lock_at
    )
  );

  RETURN jsonb_build_object(
    'id', v_sess.id,
    'locked', p_locked,
    'auto_lock_at', v_next_auto_lock_at,
    'unlocked_by', CASE WHEN p_locked THEN v_sess.unlocked_by ELSE COALESCE(NULLIF(TRIM(v_admin.identifier), ''), v_admin.id::text) END,
    'unlocked_at', CASE WHEN p_locked THEN v_sess.unlocked_at ELSE v_now END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_attendance_session_lock(uuid, boolean, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_set_attendance_session_lock(uuid, boolean, text)
  TO authenticated;
