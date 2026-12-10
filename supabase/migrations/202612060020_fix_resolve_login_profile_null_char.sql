-- ============================================================================
-- SGI 2.0 — 0020: Forward-Only Fix for resolve_login_profile_for_broker(text)
--
-- Fixes runtime SQLSTATE 54000 ("null character not permitted") caused by
-- evaluating CHR(0) in Migration 0009's resolve_login_profile_for_broker(text).
-- Historical migrations 0008 and 0009 remain untouched.
--
-- Scope:
--   - Replaces only public.resolve_login_profile_for_broker(p_identifier text).
--   - Removes invalid `OR POSITION(CHR(0) IN v_clean) > 0` validation.
--   - Preserves `%` rejection, identifier normalization, ambiguity handling,
--     registration application lookup, returned JSON shape, SECURITY DEFINER,
--     restricted search_path, and service_role-exclusive execution grants.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.resolve_login_profile_for_broker(p_identifier text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  v_clean text := LOWER(TRIM(COALESCE(p_identifier, '')));
  v_count integer := 0;
  v_profile public.profiles%ROWTYPE;
  v_reg_status text := NULL;
  v_reg_activation_state text := NULL;
BEGIN
  IF v_clean = '' THEN
    RETURN jsonb_build_object('match_count', 0);
  END IF;

  IF POSITION('%' IN v_clean) > 0 THEN
    RETURN jsonb_build_object('match_count', 0);
  END IF;

  SELECT COUNT(*)::integer
    INTO v_count
    FROM public.profiles
   WHERE LOWER(identifier) = v_clean
      OR LOWER(COALESCE(roll_no, '')) = v_clean
      OR LOWER(COALESCE(reg_no, '')) = v_clean
      OR LOWER(COALESCE(mentor_code, '')) = v_clean
      OR LOWER(email) = v_clean;

  IF v_count <> 1 THEN
    RETURN jsonb_build_object('match_count', v_count);
  END IF;

  SELECT *
    INTO v_profile
    FROM public.profiles
   WHERE LOWER(identifier) = v_clean
      OR LOWER(COALESCE(roll_no, '')) = v_clean
      OR LOWER(COALESCE(reg_no, '')) = v_clean
      OR LOWER(COALESCE(mentor_code, '')) = v_clean
      OR LOWER(email) = v_clean
   LIMIT 1;

  SELECT a.status, a.auth_activation_state
    INTO v_reg_status, v_reg_activation_state
    FROM public.student_registration_applications a
   WHERE a.profile_id = v_profile.id
   ORDER BY a.attempt_number DESC, a.created_at DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'match_count', 1,
    'profile', jsonb_build_object(
      'id', v_profile.id,
      'role', v_profile.role,
      'identifier', v_profile.identifier,
      'roll_no', v_profile.roll_no,
      'reg_no', v_profile.reg_no,
      'mentor_code', v_profile.mentor_code,
      'name', v_profile.name,
      'email', v_profile.email,
      'phone', v_profile.phone,
      'department', v_profile.department,
      'year_label', v_profile.year_label,
      'section', v_profile.section,
      'batch_no', v_profile.batch_no,
      'current_semester', v_profile.current_semester,
      'assigned_mentor_id', v_profile.assigned_mentor_id,
      'assigned_mentor_code', v_profile.assigned_mentor_code,
      'account_status', v_profile.account_status,
      'avatar_url', v_profile.avatar_url,
      'profile_completed', v_profile.profile_completed,
      'registration_status', v_reg_status,
      'registration_activation_state', v_reg_activation_state
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_login_profile_for_broker(text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.resolve_login_profile_for_broker(text)
  TO service_role;
