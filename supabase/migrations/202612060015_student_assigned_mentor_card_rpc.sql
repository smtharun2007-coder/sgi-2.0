-- ============================================================================
-- Migration 0015: Scoped Read-Only Assigned Mentor Card RPC for Student Portal
-- Preserves strict `profiles_select_policy` (0007) RLS boundaries while enabling
-- active students to inspect ONLY their own assigned active mentor's card and
-- private `sgi-avatars` photograph path (`avatar_url`).
-- Historical migrations 0001-0014 remain unmodified.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_my_assigned_mentor_card()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_student public.profiles%ROWTYPE;
  v_mentor public.profiles%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required.';
  END IF;

  SELECT *
    INTO v_student
    FROM public.profiles
   WHERE id = auth.uid();

  IF v_student.id IS NULL OR v_student.account_status <> 'Active' OR v_student.role <> 'student' THEN
    RAISE EXCEPTION 'Forbidden: Active student account required.';
  END IF;

  IF v_student.assigned_mentor_id IS NULL THEN
    RETURN jsonb_build_object(
      'found', false,
      'reason', 'NO_ASSIGNED_MENTOR',
      'mentor_code', v_student.assigned_mentor_code
    );
  END IF;

  SELECT *
    INTO v_mentor
    FROM public.profiles
   WHERE id = v_student.assigned_mentor_id
     AND role = 'mentor'
     AND account_status = 'Active';

  IF v_mentor.id IS NULL THEN
    RETURN jsonb_build_object(
      'found', false,
      'reason', 'MENTOR_UNAVAILABLE',
      'mentor_code', v_student.assigned_mentor_code
    );
  END IF;

  RETURN jsonb_build_object(
    'found', true,
    'id', v_mentor.id,
    'mentor_id', COALESCE(v_mentor.mentor_code, v_mentor.identifier, v_student.assigned_mentor_code),
    'mentor_code', COALESCE(v_mentor.mentor_code, v_mentor.identifier, v_student.assigned_mentor_code),
    'name', v_mentor.name,
    'department', v_mentor.department,
    'batch_no', v_mentor.batch_no,
    'email', v_mentor.email,
    'phone', v_mentor.phone,
    'avatar_url', v_mentor.avatar_url
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_assigned_mentor_card() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_assigned_mentor_card() TO authenticated;
