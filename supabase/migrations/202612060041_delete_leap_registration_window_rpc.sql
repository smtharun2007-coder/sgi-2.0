-- ============================================================================
-- SGI 2.0 — 0041: Delete Unused LEAP Registration Window RPC (Admin & Mentor)
-- Depends on 202612060002, 202612060008, 202612060022.
--
-- Allows an authorized Admin (any batch) or assigned Mentor (assigned active
-- batch only) to delete a LEAP registration window ONLY when zero student
-- applications (`leap_applications`) and zero activity registrations
-- (`leap_activity_registrations`) exist for that window, while recording an
-- immutable audit entry in `public.audit_logs`.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.delete_leap_registration_window(
  p_window_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_role text;
  v_win public.leap_registration_windows%ROWTYPE;
  v_actor public.profiles%ROWTYPE;
  v_app_count integer := 0;
  v_reg_count integer := 0;
  v_reason text := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'Deleted LEAP registration window.');
BEGIN
  IF p_window_id IS NULL THEN
    RAISE EXCEPTION 'Window id is required.';
  END IF;

  IF char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Audit reason must not exceed 1000 characters.';
  END IF;

  SELECT *
    INTO v_win
    FROM public.leap_registration_windows
   WHERE id = p_window_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registration window not found.';
  END IF;

  v_role := public.assert_leap_window_authority(v_win.batch_no);

  SELECT COUNT(*)::integer
    INTO v_app_count
    FROM public.leap_applications
   WHERE window_id = p_window_id;

  SELECT COUNT(*)::integer
    INTO v_reg_count
    FROM public.leap_activity_registrations
   WHERE window_id = p_window_id;

  IF v_app_count > 0 OR v_reg_count > 0 THEN
    RAISE EXCEPTION 'Cannot delete registration window: % student application(s) and % activity registration(s) already exist. Close the window instead.',
      v_app_count, v_reg_count;
  END IF;

  SELECT *
    INTO v_actor
    FROM public.profiles
   WHERE id = auth.uid();

  INSERT INTO public.audit_logs (
    actor_id,
    actor_identifier,
    actor_role,
    action,
    entity_type,
    entity_id,
    previous_value,
    reason
  ) VALUES (
    auth.uid(),
    COALESCE(
      NULLIF(TRIM(COALESCE(v_actor.mentor_code, '')), ''),
      NULLIF(TRIM(COALESCE(v_actor.identifier, '')), ''),
      NULLIF(TRIM(COALESCE(v_actor.email, '')), ''),
      auth.uid()::text
    ),
    v_role,
    'LEAP_WINDOW_DELETED',
    'LEAP_REGISTRATION_WINDOW',
    p_window_id::text,
    jsonb_build_object(
      'title', v_win.title,
      'target_type', v_win.target_type,
      'batch_no', v_win.batch_no,
      'opening_at', v_win.opening_at,
      'closing_at', v_win.closing_at
    ),
    v_reason
  );

  DELETE FROM public.leap_registration_windows
   WHERE id = p_window_id;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'deleted_id', p_window_id,
    'title', v_win.title,
    'batch_no', v_win.batch_no
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_leap_registration_window(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_leap_registration_window(uuid, text) TO authenticated, service_role;
