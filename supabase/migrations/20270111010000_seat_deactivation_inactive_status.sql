-- Seat status is constrained to pending, active, inactive, and revoked.
-- Replacing the routine keeps the existing authorization/tenant boundary and
-- records deactivation as inactive while revoking invitations and assignments.
CREATE OR REPLACE FUNCTION public.deactivate_seat_atomic(
  p_company_id uuid,
  p_actor_user_id uuid,
  p_seat_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_company record;
  v_seat public.seats%ROWTYPE;
BEGIN
  -- Serialize tenant seat mutations so quota usage remains consistent.
  SELECT c.id, c.user_id, c.deleted_at
  INTO v_company
  FROM public.companies c
  WHERE c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND OR v_company.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF v_company.user_id IS DISTINCT FROM p_actor_user_id AND NOT EXISTS (
    SELECT 1
    FROM public.seats actor_seat
    WHERE actor_seat.company_id = p_company_id
      AND actor_seat.user_id = p_actor_user_id
      AND actor_seat.status = 'active'
      AND coalesce(actor_seat.active, false) = true
      AND actor_seat.role IN ('admin', 'company_admin')
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT *
  INTO v_seat
  FROM public.seats s
  WHERE s.id = p_seat_id
    AND s.company_id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SEAT_NOT_FOUND';
  END IF;

  IF v_seat.user_id IS NOT NULL AND v_seat.user_id = p_actor_user_id THEN
    RAISE EXCEPTION 'OWNER_SEAT_CANNOT_BE_DEACTIVATED';
  END IF;

  UPDATE public.seats
  SET status = 'inactive',
      active = false,
      user_id = NULL,
      updated_at = now()
  WHERE id = p_seat_id
    AND company_id = p_company_id
  RETURNING * INTO v_seat;

  UPDATE public.seat_plant_assignments
  SET status = 'deactivated', updated_at = now()
  WHERE company_id = p_company_id
    AND seat_id = p_seat_id
    AND status IN ('pending', 'active');

  UPDATE public.seat_line_assignments
  SET status = 'deactivated', updated_at = now()
  WHERE company_id = p_company_id
    AND seat_id = p_seat_id
    AND status IN ('pending', 'active');

  UPDATE public.seat_invitations
  SET status = 'revoked'
  WHERE company_id = p_company_id
    AND seat_id = p_seat_id
    AND status = 'pending';

  INSERT INTO public.audit_logs (
    action, company_id, actor, status, metadata, created_at
  ) VALUES (
    'SEAT_DEACTIVATED',
    p_company_id,
    p_actor_user_id::text,
    'success',
    jsonb_build_object('seat_id', p_seat_id),
    now()
  );

  RETURN jsonb_build_object('success', true, 'seat', to_jsonb(v_seat));
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_seat_atomic(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_seat_atomic(uuid, uuid, uuid) TO service_role;
