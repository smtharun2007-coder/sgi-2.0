-- ============================================================================
-- SGI 2.0 — 0032: Authenticated Read-Only-Cleanup RPC for Notifications
-- Allows authenticated Students, Mentors, and Admins to permanently clear
-- ONLY their own ALREADY-READ (`is_read = TRUE`) notifications from the DB.
-- Preserves unread notifications (`is_read = FALSE`) and keeps table-level
-- DELETE privileges revoked from `authenticated`.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.clear_read_notifications()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := public.current_sgi_role();
  v_cleared_ids uuid[] := '{}'::uuid[];
  v_deleted_count integer := 0;
  v_remaining_count integer := 0;
BEGIN
  IF v_uid IS NULL OR v_role IS NULL OR v_role NOT IN ('student', 'mentor', 'admin') THEN
    RAISE EXCEPTION 'Active authenticated account is required to clear read notifications.';
  END IF;

  WITH deleted_rows AS (
    DELETE FROM public.notifications n
     WHERE n.recipient_id = v_uid
       AND n.is_read = TRUE
    RETURNING n.id
  )
  SELECT COALESCE(array_agg(id), '{}'::uuid[]), COUNT(*)::integer
    INTO v_cleared_ids, v_deleted_count
    FROM deleted_rows;

  SELECT COUNT(*)::integer
    INTO v_remaining_count
    FROM public.notifications n
   WHERE n.recipient_id = v_uid;

  RETURN jsonb_build_object(
    'deleted_count', COALESCE(v_deleted_count, 0),
    'remaining_count', COALESCE(v_remaining_count, 0),
    'cleared_ids', to_jsonb(COALESCE(v_cleared_ids, '{}'::uuid[]))
  );
END;
$$;

REVOKE ALL ON FUNCTION public.clear_read_notifications()
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.clear_read_notifications()
  TO authenticated;
