-- ============================================================================
-- SGI 2.0 — 0030: Attendance Flow Alignment:
--   1. Mon–Sat Weekly Timetable strictly H1–H7 (`saturdayMode = 'WORKING'`)
--   2. Attendance-Only Subjects (`subjects.attendance_only = TRUE`) creatable
--      by assigned Mentors/Admins, reusable across semester days, and strictly
--      excluded from academic registration & CAT/GPA/SGI calculations
--   3. Date-specific Extra Hours after H7 (H8–H10) & one-off Sunday timetables
--      (`period_no BETWEEN 1 AND 10` on sessions & corrections)
-- Depends on 202612060029_live_attendance_timetable_calendar_corrections.sql
-- ============================================================================

-- 1. Attendance-Only Flag on public.subjects
ALTER TABLE public.subjects
  ADD COLUMN IF NOT EXISTS attendance_only boolean NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_subjects_attendance_only
  ON public.subjects (department, batch_no, semester_no, attendance_only, is_active);

-- 2. Default Mon–Sat Working Week when seeded by 0029
UPDATE public.system_settings
   SET setting_value = jsonb_set(setting_value, '{saturdayMode}', '"WORKING"'::jsonb, TRUE),
       updated_at = NOW()
 WHERE setting_key = 'attendance_calendar_config'
   AND updated_by = 'system-migration-0029';

-- 3. Narrow weekly timetable to H1–H7 and expand date sessions/corrections to H1–H10
DELETE FROM public.attendance_weekly_timetable WHERE period_no > 7;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.attendance_weekly_timetable'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ~* 'period_no'
  LOOP
    EXECUTE format('ALTER TABLE public.attendance_weekly_timetable DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE public.attendance_weekly_timetable
    ADD CONSTRAINT chk_att_weekly_period_h1_h7 CHECK (period_no BETWEEN 1 AND 7);

  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.attendance_sessions'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ~* 'period_no'
  LOOP
    EXECUTE format('ALTER TABLE public.attendance_sessions DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE public.attendance_sessions
    ADD CONSTRAINT chk_att_sessions_period_h1_h10 CHECK (period_no BETWEEN 1 AND 10);

  FOR r IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.attendance_correction_requests'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ~* 'period_no'
  LOOP
    EXECUTE format('ALTER TABLE public.attendance_correction_requests DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE public.attendance_correction_requests
    ADD CONSTRAINT chk_att_corrections_period_h1_h10 CHECK (period_no BETWEEN 1 AND 10);
END $$;

-- 4. Strictly exclude attendance-only subjects from Semester Academic Registration
CREATE OR REPLACE FUNCTION public.parse_semester_registration_subjects(
  p_subjects jsonb,
  p_department text,
  p_batch_no text,
  p_semester_no integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_elem jsonb;
  v_code text;
  v_full_name text;
  v_short_name text;
  v_raw_type text;
  v_subject_type text;
  v_credits integer;
  v_is_internal boolean;
  v_subject_id uuid;
  v_seen_codes text[] := ARRAY[]::text[];
  v_result jsonb := '[]'::jsonb;
  v_catalog_row record;
BEGIN
  IF p_subjects IS NOT NULL THEN
    IF jsonb_typeof(p_subjects) <> 'array' THEN
      RAISE EXCEPTION 'Semester registration subjects payload must be a JSON array.';
    END IF;

    IF jsonb_array_length(p_subjects) > 30 THEN
      RAISE EXCEPTION 'At most 30 subjects can be registered per semester.';
    END IF;

    IF jsonb_array_length(p_subjects) > 0 THEN
      FOR v_elem IN SELECT value FROM jsonb_array_elements(p_subjects)
      LOOP
        IF jsonb_typeof(v_elem) <> 'object' THEN
          RAISE EXCEPTION 'Each semester subject entry must be a JSON object.';
        END IF;

        v_code := UPPER(TRIM(COALESCE(v_elem->>'code', '')));
        v_full_name := TRIM(COALESCE(v_elem->>'full_name', v_elem->>'name', ''));
        v_short_name := NULLIF(TRIM(COALESCE(v_elem->>'short_name', '')), '');
        IF v_short_name IS NULL THEN
          v_short_name := LEFT(v_full_name, 16);
        END IF;

        IF v_code = '' OR LENGTH(v_code) > 32 THEN
          RAISE EXCEPTION 'Every semester subject requires a valid subject code (1-32 characters).';
        END IF;
        IF v_full_name = '' OR LENGTH(v_full_name) > 160 THEN
          RAISE EXCEPTION 'Every semester subject (%) requires a valid subject name.', v_code;
        END IF;
        IF v_code = ANY(v_seen_codes) THEN
          RAISE EXCEPTION 'Duplicate subject code (%) in semester registration.', v_code;
        END IF;
        v_seen_codes := array_append(v_seen_codes, v_code);

        IF EXISTS (
          SELECT 1
            FROM public.subjects subj
           WHERE UPPER(TRIM(subj.code)) = v_code
             AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
             AND subj.semester_no = p_semester_no
             AND (
               UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
               OR UPPER(TRIM(subj.batch_no)) = 'ALL'
             )
             AND COALESCE(subj.attendance_only, FALSE) = TRUE
        ) THEN
          RAISE EXCEPTION 'Subject % is attendance-only and cannot be registered for academic mark calculations.', v_code;
        END IF;

        v_raw_type := LOWER(TRIM(COALESCE(v_elem->>'subject_type', v_elem->>'subjectType', 'theory')));
        v_subject_type := CASE v_raw_type
          WHEN 'lab' THEN 'Lab'
          WHEN 'integrated' THEN 'Integrated'
          WHEN 'elective' THEN 'Elective'
          ELSE 'Theory'
        END;

        BEGIN
          v_credits := FLOOR(public.parse_safe_json_numeric(v_elem, 'credits', 'Subject credits'))::integer;
        EXCEPTION
          WHEN OTHERS THEN
            RAISE EXCEPTION 'Invalid credits for subject %: %', v_code, SQLERRM;
        END;
        IF v_credits < 0 OR v_credits > 10 THEN
          RAISE EXCEPTION 'Credits for subject % must be between 0 and 10.', v_code;
        END IF;

        v_is_internal := COALESCE(
          CASE
            WHEN jsonb_typeof(v_elem->'is_internal') = 'boolean' THEN (v_elem->>'is_internal')::boolean
            WHEN jsonb_typeof(v_elem->'isInternal') = 'boolean' THEN (v_elem->>'isInternal')::boolean
            ELSE TRUE
          END,
          TRUE
        );

        SELECT subj.id
          INTO v_subject_id
          FROM public.subjects subj
         WHERE subj.is_active = TRUE
           AND COALESCE(subj.attendance_only, FALSE) = FALSE
           AND UPPER(TRIM(subj.code)) = v_code
           AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
           AND subj.semester_no = p_semester_no
           AND (
             UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
             OR UPPER(TRIM(subj.batch_no)) = 'ALL'
           )
         ORDER BY CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))) THEN 0 ELSE 1 END, subj.id
         LIMIT 1;

        v_result := v_result || jsonb_build_array(
          jsonb_build_object(
            'subject_id', v_subject_id,
            'code', v_code,
            'full_name', v_full_name,
            'short_name', v_short_name,
            'subject_type', v_subject_type,
            'credits', v_credits,
            'is_internal', v_is_internal
          )
        );
      END LOOP;

      RETURN v_result;
    END IF;
  END IF;

  -- Default: resolve strictly from active academic subjects (never attendance_only)
  FOR v_catalog_row IN
    SELECT DISTINCT ON (UPPER(TRIM(subj.code)))
      subj.id AS subject_id,
      UPPER(TRIM(subj.code)) AS code,
      subj.full_name,
      subj.short_name,
      subj.subject_type,
      subj.credits,
      TRUE AS is_internal
    FROM public.subjects subj
    WHERE subj.is_active = TRUE
      AND COALESCE(subj.attendance_only, FALSE) = FALSE
      AND UPPER(TRIM(subj.department)) = UPPER(TRIM(COALESCE(p_department, '')))
      AND subj.semester_no = p_semester_no
      AND (
        UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
        OR UPPER(TRIM(subj.batch_no)) = 'ALL'
      )
    ORDER BY
      UPPER(TRIM(subj.code)),
      CASE WHEN UPPER(TRIM(subj.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))) THEN 0 ELSE 1 END,
      subj.id
  LOOP
    v_result := v_result || jsonb_build_array(
      jsonb_build_object(
        'subject_id', v_catalog_row.subject_id,
        'code', v_catalog_row.code,
        'full_name', v_catalog_row.full_name,
        'short_name', v_catalog_row.short_name,
        'subject_type', v_catalog_row.subject_type,
        'credits', v_catalog_row.credits,
        'is_internal', v_catalog_row.is_internal
      )
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.parse_semester_registration_subjects(jsonb, text, text, integer) FROM PUBLIC, anon, authenticated, service_role;

-- 5. RPC for Mentor/Admin to create an Attendance-Only Subject reusable across semester days
CREATE OR REPLACE FUNCTION public.mentor_or_admin_create_attendance_only_subject(
  p_code text,
  p_full_name text,
  p_short_name text,
  p_subject_type text,
  p_credits integer,
  p_semester_no integer,
  p_department text,
  p_batch_no text,
  p_faculty_name text DEFAULT ''
)
RETURNS public.subjects
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_code text := UPPER(TRIM(COALESCE(p_code, '')));
  v_full_name text := TRIM(COALESCE(p_full_name, ''));
  v_short_name text := NULLIF(TRIM(COALESCE(p_short_name, '')), '');
  v_type text := INITCAP(LOWER(TRIM(COALESCE(p_subject_type, 'Theory'))));
  v_dept text := UPPER(TRIM(COALESCE(p_department, '')));
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_faculty text := TRIM(COALESCE(p_faculty_name, ''));
  v_saved public.subjects%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_batch = '' OR v_batch = 'ALL' OR v_dept = '' THEN
    RAISE EXCEPTION 'Department and specific batch number are required.';
  END IF;

  IF v_caller.role = 'mentor' AND NOT EXISTS (
    SELECT 1 FROM public.batches b
     WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
       AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
            OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
  ) THEN
    RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
  END IF;

  IF v_code = '' OR LENGTH(v_code) > 32 OR v_full_name = '' THEN
    RAISE EXCEPTION 'Subject code (1-32 chars) and full name are required.';
  END IF;
  IF v_type NOT IN ('Theory', 'Lab', 'Integrated', 'Elective') THEN
    RAISE EXCEPTION 'Subject type must be Theory, Lab, Integrated, or Elective.';
  END IF;
  IF p_credits IS NULL OR p_credits NOT BETWEEN 0 AND 10 THEN
    RAISE EXCEPTION 'Credits must be between 0 and 10.';
  END IF;
  IF p_semester_no IS NULL OR p_semester_no NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Semester must be between 1 and 8.';
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'Attendance-only subject blocked: No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  IF v_short_name IS NULL THEN
    v_short_name := LEFT(v_full_name, 16);
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.subjects s
     WHERE UPPER(TRIM(s.code)) = v_code
       AND UPPER(TRIM(s.department)) = v_dept
       AND UPPER(TRIM(s.batch_no)) = v_batch
       AND s.semester_no = p_semester_no
  ) THEN
    RAISE EXCEPTION 'Subject code "%" already exists for % batch "%" semester %.', v_code, v_dept, v_batch, p_semester_no;
  END IF;

  INSERT INTO public.subjects (
    code, full_name, short_name, subject_type, credits, semester_no,
    department, batch_no, faculty_name, is_active, attendance_only
  ) VALUES (
    v_code,
    v_full_name,
    v_short_name,
    v_type,
    p_credits,
    p_semester_no,
    v_dept,
    v_batch,
    COALESCE(NULLIF(v_faculty, ''), COALESCE(NULLIF(TRIM(v_caller.name), ''), v_caller.identifier)),
    TRUE,
    TRUE
  )
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id,
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    v_caller.role,
    'ATTENDANCE_ONLY_SUBJECT_CREATED',
    'SUBJECT',
    v_code,
    'Created attendance-only subject for semester schedule',
    jsonb_build_object(
      'full_name', v_full_name,
      'batch_no', v_batch,
      'department', v_dept,
      'semester_no', p_semester_no,
      'attendance_only', TRUE
    )
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.mentor_or_admin_create_attendance_only_subject(text, text, text, text, integer, integer, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.mentor_or_admin_create_attendance_only_subject(text, text, text, text, integer, integer, text, text, text) TO authenticated;

-- 6. Enforce H1–H7 on Weekly Timetable Slots
CREATE OR REPLACE FUNCTION public.upsert_live_weekly_timetable_slot(
  p_batch_no text,
  p_department text,
  p_academic_year text,
  p_semester_no integer,
  p_day_of_week text,
  p_period_no integer,
  p_start_time text,
  p_end_time text,
  p_subject_code text,
  p_subject_name text,
  p_faculty_name text DEFAULT '',
  p_room text DEFAULT ''
)
RETURNS public.attendance_weekly_timetable
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_caller public.profiles%ROWTYPE;
  v_sem public.semesters%ROWTYPE;
  v_saved public.attendance_weekly_timetable%ROWTYPE;
  v_batch text := UPPER(TRIM(COALESCE(p_batch_no, '')));
  v_day text := INITCAP(LOWER(TRIM(COALESCE(p_day_of_week, ''))));
  v_code text := UPPER(TRIM(COALESCE(p_subject_code, '')));
  v_name text := TRIM(COALESCE(p_subject_name, ''));
  v_period_code text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  SELECT * INTO v_caller FROM public.profiles WHERE id = auth.uid();
  IF v_caller.id IS NULL OR v_caller.account_status <> 'Active' OR v_caller.role NOT IN ('mentor', 'admin') THEN
    RAISE EXCEPTION 'Forbidden: Active Mentor or Admin required.';
  END IF;

  IF v_caller.role = 'mentor' THEN
    IF v_batch = 'ALL' OR NOT EXISTS (
      SELECT 1 FROM public.batches b
       WHERE UPPER(TRIM(b.batch_no)) = v_batch AND b.status = 'ACTIVE'
         AND (b.assigned_mentor_code = COALESCE(v_caller.mentor_code, v_caller.identifier)
              OR EXISTS (SELECT 1 FROM public.profiles s WHERE UPPER(TRIM(s.batch_no)) = v_batch AND s.role = 'student' AND s.assigned_mentor_id = v_caller.id))
    ) THEN
      RAISE EXCEPTION 'Forbidden: Mentor not assigned to batch "%".', v_batch;
    END IF;
  END IF;

  IF p_semester_no NOT BETWEEN 1 AND 8 THEN
    RAISE EXCEPTION 'Semester must be between 1 and 8.';
  END IF;
  IF v_day NOT IN ('Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat') THEN
    RAISE EXCEPTION 'Invalid day_of_week "%". Use Mon..Sat for weekly timetable.', v_day;
  END IF;
  IF p_period_no NOT BETWEEN 1 AND 7 THEN
    RAISE EXCEPTION 'Weekly timetable supports H1 to H7 only (period 1–7). Use Extra Hours for H8–H10 on specific dates.';
  END IF;
  IF v_code = '' OR v_name = '' THEN
    RAISE EXCEPTION 'Subject code and subject name are required.';
  END IF;

  SELECT * INTO v_sem
    FROM public.semesters s
   WHERE UPPER(TRIM(s.batch_no)) = v_batch
     AND s.semester_no = p_semester_no
     AND s.status = 'OPEN'
   ORDER BY s.updated_at DESC
   LIMIT 1;
  IF v_sem.id IS NULL THEN
    RAISE EXCEPTION 'Timetable blocked: No OPEN semester exists for batch "%" semester %.', v_batch, p_semester_no;
  END IF;

  v_period_code := 'H' || p_period_no::text;

  INSERT INTO public.attendance_weekly_timetable (
    batch_no, department, academic_year, semester_no, day_of_week, period_no,
    period_code, start_time, end_time, subject_code, subject_name, faculty_name, room,
    created_by, created_at, updated_at
  ) VALUES (
    v_batch,
    COALESCE(NULLIF(TRIM(COALESCE(p_department, '')), ''), v_sem.department),
    COALESCE(NULLIF(TRIM(COALESCE(v_sem.academic_year_label, '')), ''), p_academic_year),
    p_semester_no,
    v_day,
    p_period_no,
    v_period_code,
    COALESCE(NULLIF(TRIM(COALESCE(p_start_time, '')), ''), '09:00'),
    COALESCE(NULLIF(TRIM(COALESCE(p_end_time, '')), ''), '09:50'),
    v_code,
    v_name,
    TRIM(COALESCE(p_faculty_name, '')),
    TRIM(COALESCE(p_room, '')),
    COALESCE(v_caller.mentor_code, v_caller.identifier),
    NOW(),
    NOW()
  )
  ON CONFLICT (batch_no, semester_no, day_of_week, period_no) DO UPDATE
    SET department = EXCLUDED.department,
        academic_year = EXCLUDED.academic_year,
        start_time = EXCLUDED.start_time,
        end_time = EXCLUDED.end_time,
        subject_code = EXCLUDED.subject_code,
        subject_name = EXCLUDED.subject_name,
        faculty_name = EXCLUDED.faculty_name,
        room = EXCLUDED.room,
        updated_at = NOW()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
  ) VALUES (
    v_caller.id, COALESCE(v_caller.mentor_code, v_caller.identifier), v_caller.role,
    'ATTENDANCE_TIMETABLE_UPDATED', 'ATTENDANCE_TIMETABLE', v_saved.id::text,
    v_batch || ' ' || v_day || ' ' || v_period_code,
    jsonb_build_object('batch_no', v_batch, 'semester_no', p_semester_no, 'day', v_day, 'period', v_period_code, 'subject_code', v_code)
  );

  RETURN v_saved;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_live_weekly_timetable_slot(text, text, text, integer, text, integer, text, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.upsert_live_weekly_timetable_slot(text, text, text, integer, text, integer, text, text, text, text, text, text) TO authenticated;

-- 7. Support H1–H10 & date-specific Extra/Sunday classes in mentor_mark_attendance_session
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
  v_holiday_name text;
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

  IF p_period_no IS NULL OR p_period_no NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'Period number must be between 1 (H1) and 10 (H10).';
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

  SELECT name_reason INTO v_holiday_name
    FROM public.attendance_calendar_rules r
   WHERE r.rule_kind = 'HOLIDAY'
     AND r.rule_date = p_session_date
     AND (r.batch_no IS NULL OR UPPER(TRIM(r.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))))
     AND NOT EXISTS (
       SELECT 1 FROM public.attendance_calendar_rules sw
        WHERE sw.rule_kind = 'SPECIAL_WORKING'
          AND sw.rule_date = p_session_date
          AND (sw.batch_no IS NULL OR UPPER(TRIM(sw.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, ''))))
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.attendance_daily_alterations a
        WHERE UPPER(TRIM(a.batch_no)) = UPPER(TRIM(COALESCE(p_batch_no, '')))
          AND a.effective_date = p_session_date
          AND a.alteration_type IN ('EXTRA_CLASS', 'COLLEGE_EVENT')
     )
   LIMIT 1;
  IF v_holiday_name IS NOT NULL THEN
    RAISE EXCEPTION 'Attendance blocked: % is configured as a Holiday (%).', p_session_date, v_holiday_name;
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
      actor_id, actor_identifier, actor_role, action, entity_type, entity_id, reason, updated_value
    ) VALUES (
      NULL, 'AUTO_14H_LOCK', 'system', 'ATTENDANCE_SESSION_AUTO_LOCKED', 'ATTENDANCE_SESSION', v_sess.id::text,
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
           subject_code = COALESCE(NULLIF(TRIM(COALESCE(p_subject_code, '')), ''), subject_code),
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
