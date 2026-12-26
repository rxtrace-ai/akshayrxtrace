-- Supplied definitions. Includes known broken legacy bodies for migration correction tests.
SET check_function_bodies=off;
CREATE OR REPLACE FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_email text;
BEGIN
  SELECT lower(trim(email::text))
  INTO v_email
  FROM auth.users
  WHERE id = p_user_id;

  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'EMAIL_REQUIRED';
  END IF;

  RETURN public.accept_seat_invitation(p_token_hash, p_user_id, v_email);
END;
$function$;
CREATE OR REPLACE FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid, p_email text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_invite record;
  v_seat public.seats%ROWTYPE;
  v_email text;
  v_snapshot jsonb;
  v_alloc int := 0;
  v_active int := 0;
  v_state text := 'NO_ACTIVE_SUBSCRIPTION';
BEGIN
  v_email := lower(trim(coalesce(p_email, '')));
  IF v_email = '' THEN
    RAISE EXCEPTION 'INVALID_EMAIL';
  END IF;

  SELECT
    i.id AS invitation_id,
    i.company_id,
    i.seat_id,
    i.email AS invitation_email,
    i.status AS invitation_status,
    i.expires_at,
    i.consumed_at
  INTO v_invite
  FROM public.seat_invitations i
  WHERE i.token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'INVITATION_NOT_FOUND';
  END IF;

  IF v_invite.invitation_status = 'revoked' THEN
    RAISE EXCEPTION 'INVITATION_REVOKED';
  END IF;

  IF v_invite.invitation_status <> 'pending' OR v_invite.consumed_at IS NOT NULL THEN
    RAISE EXCEPTION 'INVITATION_ALREADY_USED';
  END IF;

  IF now() > v_invite.expires_at THEN
    UPDATE public.seat_invitations
    SET status = 'expired'
    WHERE id = v_invite.invitation_id;
    RAISE EXCEPTION 'INVITATION_EXPIRED';
  END IF;

  IF lower(trim(coalesce(v_invite.invitation_email, ''))) IS DISTINCT FROM v_email THEN
    RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH';
  END IF;

  SELECT *
  INTO v_seat
  FROM public.seats s
  WHERE s.id = v_invite.seat_id
    AND s.company_id = v_invite.company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'SEAT_NOT_FOUND';
  END IF;

  IF v_seat.status <> 'pending' OR coalesce(v_seat.active, false) = true THEN
    RAISE EXCEPTION 'INVITATION_REVOKED';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.seats s
    WHERE s.company_id = v_invite.company_id
      AND s.user_id = p_user_id
      AND s.status = 'active'
      AND coalesce(s.active, false) = true
      AND s.id <> v_seat.id
  ) THEN
    RAISE EXCEPTION 'USER_ALREADY_MEMBER';
  END IF;

  v_snapshot := public.get_company_entitlement_snapshot(v_invite.company_id, now());
  v_state := coalesce(v_snapshot->>'state', 'NO_ACTIVE_SUBSCRIPTION');
  v_alloc := coalesce((v_snapshot #>> '{limits,seat}')::int, 0);

  SELECT count(*)::int INTO v_active
  FROM public.seats s
  WHERE s.company_id = v_invite.company_id
    AND s.status = 'active'
    AND coalesce(s.active, false) = true;

  IF v_state IN ('TRIAL_EXPIRED', 'NO_ACTIVE_SUBSCRIPTION', 'TRIAL_CANCELLED') OR v_active >= v_alloc THEN
    RAISE EXCEPTION 'SEAT_LIMIT_EXCEEDED';
  END IF;

  UPDATE public.seats
  SET
    user_id = p_user_id,
    status = 'active',
    active = true,
    activated_at = now(),
    updated_at = now()
  WHERE id = v_seat.id
  RETURNING * INTO v_seat;

  UPDATE public.seat_invitations
  SET status = 'accepted', consumed_at = now()
  WHERE id = v_invite.invitation_id;

  RETURN jsonb_build_object('success', true, 'seat', to_jsonb(v_seat), 'invitation_id', v_invite.invitation_id);
END;
$function$;
CREATE OR REPLACE FUNCTION public.activate_handset_v2(p_token_hash text, p_device_id text, p_platform text, p_app_version text, p_device_name text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(token_id uuid, company_id uuid, handset_id uuid, activation_count integer, max_activations integer, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_token public.handset_activation_tokens%ROWTYPE;
  v_handset_id uuid;
  v_existing_handset record;
  v_snapshot jsonb;
  v_remaining_handset integer := 0;
  v_existing_is_active boolean := false;
BEGIN
  SELECT *
  INTO v_token
  FROM public.handset_activation_tokens
  WHERE token_hash = p_token_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOKEN_NOT_FOUND';
  END IF;

  IF v_token.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'TOKEN_REVOKED';
  END IF;

  IF v_token.expires_at <= now() THEN
    RAISE EXCEPTION 'TOKEN_EXPIRED';
  END IF;

  IF v_token.activation_count >= v_token.max_activations THEN
    RAISE EXCEPTION 'TOKEN_EXHAUSTED';
  END IF;

  SELECT h.id, h.status, h.disabled_at
  INTO v_existing_handset
  FROM public.handsets h
  WHERE h.company_id = v_token.company_id
    AND h.device_id = p_device_id
  LIMIT 1
  FOR UPDATE;

  v_existing_is_active := (
    v_existing_handset.id IS NOT NULL
    AND upper(coalesce(v_existing_handset.status, '')) = 'ACTIVE'
    AND v_existing_handset.disabled_at IS NULL
  );

  IF NOT v_existing_is_active THEN
    v_snapshot := public.get_company_entitlement_snapshot(v_token.company_id, now());
    v_remaining_handset := greatest(coalesce((v_snapshot -> 'remaining' ->> 'handset')::integer, 0), 0);

    IF v_remaining_handset <= 0 THEN
      RAISE EXCEPTION 'HANDSET_QUOTA_EXCEEDED';
    END IF;
  END IF;

  UPDATE public.handset_activation_tokens
  SET activation_count = activation_count + 1
  WHERE id = v_token.id;

  INSERT INTO public.handsets (
    company_id,
    status,
    device_id,
    platform,
    app_version,
    device_name,
    activated_by,
    activated_at,
    disabled_by,
    disabled_at
  )
  VALUES (
    v_token.company_id,
    'ACTIVE',
    p_device_id,
    lower(coalesce(nullif(p_platform, ''), 'android')),
    nullif(p_app_version, ''),
    nullif(p_device_name, ''),
    p_actor_user_id,
    now(),
    NULL,
    NULL
  )
  ON CONFLICT (company_id, device_id)
  DO UPDATE SET
    status = 'ACTIVE',
    platform = EXCLUDED.platform,
    app_version = EXCLUDED.app_version,
    device_name = EXCLUDED.device_name,
    activated_by = EXCLUDED.activated_by,
    activated_at = now(),
    disabled_by = NULL,
    disabled_at = NULL
  RETURNING id INTO v_handset_id;

  INSERT INTO public.handset_logs (
    company_id,
    handset_id,
    event_type,
    metadata,
    created_by
  )
  VALUES (
    v_token.company_id,
    v_handset_id,
    'token_activated',
    jsonb_build_object(
      'token_id', v_token.id,
      'activation_count', v_token.activation_count + 1,
      'max_activations', v_token.max_activations,
      'device_id', p_device_id,
      'platform', lower(coalesce(nullif(p_platform, ''), 'android'))
    ),
    p_actor_user_id
  );

  RETURN QUERY
  SELECT
    v_token.id,
    v_token.company_id,
    v_handset_id,
    v_token.activation_count + 1,
    v_token.max_activations,
    v_token.expires_at;
END;
$function$;
CREATE OR REPLACE FUNCTION public.activate_plant_atomic(p_company_id uuid, p_actor_user_id uuid, p_name text, p_street_address text, p_city_state text, p_location_description text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company record;
  v_entitlement record;
  v_inserted public.plants%ROWTYPE;
  v_name text;
  v_street text;
  v_city text;
  v_location text;
BEGIN
  v_name := trim(coalesce(p_name, ''));
  v_street := trim(coalesce(p_street_address, ''));
  v_city := trim(coalesce(p_city_state, ''));
  v_location := NULLIF(trim(coalesce(p_location_description, '')), '');

  IF v_name = '' OR v_street = '' OR v_city = '' THEN
    RAISE EXCEPTION 'INVALID_PLANT_PAYLOAD';
  END IF;

  SELECT c.id, c.user_id, c.deleted_at
  INTO v_company
  FROM public.companies c
  WHERE c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF v_company.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  -- Lock active rows to prevent concurrent activation overflow
  PERFORM 1
  FROM public.plants p
  WHERE p.company_id = p_company_id
    AND p.status = 'active'
  FOR UPDATE;

  SELECT * INTO v_entitlement
  FROM public.get_plant_entitlement(p_company_id, now());

  IF v_entitlement.blocked THEN
    IF v_entitlement.reason = 'trial_expired' THEN
      RAISE EXCEPTION 'TRIAL_EXPIRED';
    END IF;
    RAISE EXCEPTION 'PLANT_QUOTA_EXCEEDED';
  END IF;

  INSERT INTO public.plants (
    company_id,
    name,
    street_address,
    city_state,
    location_description,
    status,
    activated_at
  )
  VALUES (
    p_company_id,
    v_name,
    v_street,
    v_city,
    v_location,
    'active',
    now()
  )
  RETURNING * INTO v_inserted;

  INSERT INTO public.audit_logs (
    action,
    company_id,
    actor,
    status,
    metadata,
    created_at
  )
  VALUES (
    'PLANT_ACTIVATED',
    p_company_id,
    p_actor_user_id::text,
    'success',
    jsonb_build_object(
      'plant_id', v_inserted.id,
      'name', v_inserted.name
    ),
    now()
  );

  SELECT * INTO v_entitlement
  FROM public.get_plant_entitlement(p_company_id, now());

  RETURN jsonb_build_object(
    'success', true,
    'plant', to_jsonb(v_inserted),
    'entitlement', jsonb_build_object(
      'allocated', v_entitlement.allocated,
      'active', v_entitlement.active,
      'remaining', v_entitlement.remaining,
      'blocked', v_entitlement.blocked,
      'reason', v_entitlement.reason
    )
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_company_bonus_quota_mutation(p_admin_id uuid, p_box_bonus integer, p_carton_bonus integer, p_company_id uuid, p_correlation_id text, p_endpoint text, p_hard_max integer, p_idempotency_key text, p_pallet_bonus integer, p_request_hash text, p_unit_bonus integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_company_exists boolean;
  v_before jsonb;
  v_after jsonb;
  v_inserted public.company_bonus_quota%ROWTYPE;
  v_payload jsonb;
  v_existing record;
BEGIN
  IF p_unit_bonus IS NULL OR p_box_bonus IS NULL OR p_carton_bonus IS NULL OR p_pallet_bonus IS NULL THEN
    RAISE EXCEPTION 'INVALID_QUOTA_TYPE';
  END IF;
  IF p_unit_bonus < 0 OR p_box_bonus < 0 OR p_carton_bonus < 0 OR p_pallet_bonus < 0 THEN
    RAISE EXCEPTION 'NEGATIVE_QUOTA_NOT_ALLOWED';
  END IF;
  IF p_unit_bonus > p_hard_max OR p_box_bonus > p_hard_max OR p_carton_bonus > p_hard_max OR p_pallet_bonus > p_hard_max THEN
    RAISE EXCEPTION 'QUOTA_HARD_MAX_EXCEEDED';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.companies WHERE id = p_company_id AND deleted_at IS NULL
  ) INTO v_company_exists;
  IF NOT v_company_exists THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  SELECT jsonb_build_object(
    'rows', coalesce(jsonb_agg(to_jsonb(cbq.*)), '[]'::jsonb),
    'totals', jsonb_build_object(
      'unit_bonus', coalesce(sum(cbq.unit_bonus), 0),
      'box_bonus', coalesce(sum(cbq.box_bonus), 0),
      'carton_bonus', coalesce(sum(cbq.carton_bonus), 0),
      'pallet_bonus', coalesce(sum(cbq.pallet_bonus), 0)
    )
  )
  INTO v_before
  FROM public.company_bonus_quota cbq
  WHERE cbq.company_id = p_company_id;

  INSERT INTO public.company_bonus_quota (
    company_id, unit_bonus, box_bonus, carton_bonus, pallet_bonus, allocated_by, created_at
  )
  VALUES (
    p_company_id, p_unit_bonus, p_box_bonus, p_carton_bonus, p_pallet_bonus, p_admin_id, now()
  )
  RETURNING * INTO v_inserted;

  SELECT jsonb_build_object(
    'rows', coalesce(jsonb_agg(to_jsonb(cbq.*)), '[]'::jsonb),
    'totals', jsonb_build_object(
      'unit_bonus', coalesce(sum(cbq.unit_bonus), 0),
      'box_bonus', coalesce(sum(cbq.box_bonus), 0),
      'carton_bonus', coalesce(sum(cbq.carton_bonus), 0),
      'pallet_bonus', coalesce(sum(cbq.pallet_bonus), 0)
    )
  )
  INTO v_after
  FROM public.company_bonus_quota cbq
  WHERE cbq.company_id = p_company_id;

  v_payload := jsonb_build_object(
    'success', true,
    'allocation', to_jsonb(v_inserted)
  );

  INSERT INTO public.audit_logs (
    action, company_id, actor, performed_by, status,
    old_value, new_value, before_state_json, after_state_json,
    entity_type, entity_id, correlation_id, metadata, created_at
  )
  VALUES (
    'COMPANY_BONUS_QUOTA_ALLOCATED',
    p_company_id,
    p_admin_id,
    p_admin_id,
    'success',
    v_before,
    v_after,
    v_before,
    v_after,
    'company_bonus_quota',
    v_inserted.id::text,
    p_correlation_id,
    jsonb_build_object('endpoint', p_endpoint),
    now()
  );

  BEGIN
    INSERT INTO public.admin_idempotency_keys (
      admin_id, endpoint, idempotency_key, request_hash,
      response_snapshot_json, status_code, correlation_id, created_at
    )
    VALUES (
      p_admin_id, p_endpoint, p_idempotency_key, p_request_hash,
      v_payload, 200, p_correlation_id, now()
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT request_hash, response_snapshot_json, status_code
    INTO v_existing
    FROM public.admin_idempotency_keys
    WHERE admin_id = p_admin_id AND endpoint = p_endpoint AND idempotency_key = p_idempotency_key;
    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN v_existing.response_snapshot_json;
  END;

  RETURN v_payload;
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_company_bonus_quota_mutation(p_company_id uuid, p_admin_id uuid, p_unit_bonus integer, p_sscc_bonus integer, p_reason text, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_company_before public.companies%ROWTYPE;
  v_company_after public.companies%ROWTYPE;
  v_payload jsonb;
BEGIN
  -- Validation
  IF p_unit_bonus < 0 OR p_sscc_bonus < 0 THEN
    RAISE EXCEPTION 'INVALID_BONUS_AMOUNT';
  END IF;

  IF p_unit_bonus = 0 AND p_sscc_bonus = 0 THEN
    RAISE EXCEPTION 'BONUS_REQUIRED';
  END IF;

  -- Lock company row
  SELECT * INTO v_company_before
  FROM public.companies
  WHERE id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  -- Update balances
  UPDATE public.companies
  SET add_on_unit_balance = coalesce(add_on_unit_balance,0) + p_unit_bonus,
      add_on_sscc_balance = coalesce(add_on_sscc_balance,0) + p_sscc_bonus,
      updated_at = now()
  WHERE id = p_company_id;

  SELECT * INTO v_company_after
  FROM public.companies
  WHERE id = p_company_id;

  -- Audit log
  INSERT INTO public.audit_logs (
    company_id,
    actor,
    action,
    status,
    entity_type,
    entity_id,
    before_state_json,
    after_state_json,
    correlation_id,
    created_at
  )
  VALUES (
    p_company_id,
    p_admin_id::text,
    'BONUS_QUOTA_GRANTED',
    'success',
    'company',
    p_company_id::text,
    to_jsonb(v_company_before),
    to_jsonb(v_company_after),
    p_correlation_id,
    now()
  );

  v_payload := jsonb_build_object(
    'success', true,
    'company_id', p_company_id,
    'unit_bonus_added', p_unit_bonus,
    'sscc_bonus_added', p_sscc_bonus
  );

  RETURN v_payload;
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_company_freeze_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text, p_freeze boolean, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_company_before public.companies%ROWTYPE;
  v_company_after public.companies%ROWTYPE;
  v_wallet_status text;
  v_is_frozen boolean;
  v_payload jsonb;
  v_existing record;
  v_audit_company_id uuid;
BEGIN
  SELECT * INTO v_company_before
  FROM public.companies
  WHERE id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  v_audit_company_id := COALESCE(v_company_before.id, p_company_id);
  IF v_audit_company_id IS NULL THEN
    RAISE EXCEPTION 'AUDIT_COMPANY_ID_NULL';
  END IF;

  SELECT status = 'FROZEN' INTO v_is_frozen
  FROM public.company_wallets
  WHERE company_id = p_company_id
  LIMIT 1;
  v_is_frozen := COALESCE(v_is_frozen, false);

  IF (p_freeze AND v_is_frozen) OR ((NOT p_freeze) AND (NOT v_is_frozen)) THEN
    v_payload := jsonb_build_object(
      'success', true,
      'company_id', p_company_id,
      'frozen', p_freeze,
      'already_in_state', true,
      'freeze_reason', CASE WHEN p_freeze THEN COALESCE(p_reason, v_company_before.freeze_reason, 'Frozen by admin') ELSE NULL END
    );

    BEGIN
      INSERT INTO public.admin_idempotency_keys (
        admin_id, endpoint, idempotency_key, request_hash,
        response_snapshot_json, status_code, correlation_id, created_at
      )
      VALUES (
        p_admin_id, p_endpoint, p_idempotency_key, p_request_hash,
        v_payload, 200, p_correlation_id, now()
      );
    EXCEPTION WHEN unique_violation THEN
      SELECT request_hash, response_snapshot_json, status_code
      INTO v_existing
      FROM public.admin_idempotency_keys
      WHERE admin_id = p_admin_id AND endpoint = p_endpoint AND idempotency_key = p_idempotency_key;

      IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
      END IF;
      RETURN v_existing.response_snapshot_json;
    END;

    RETURN v_payload;
  END IF;

  UPDATE public.companies
  SET freeze_reason = CASE WHEN p_freeze THEN COALESCE(NULLIF(p_reason, ''), 'Frozen by admin') ELSE NULL END,
      updated_at = now()
  WHERE id = p_company_id;

  INSERT INTO public.company_wallets (company_id, status, updated_at)
  VALUES (p_company_id, CASE WHEN p_freeze THEN 'FROZEN' ELSE 'ACTIVE' END, now())
  ON CONFLICT (company_id) DO UPDATE
    SET status = EXCLUDED.status,
        updated_at = EXCLUDED.updated_at;

  SELECT * INTO v_company_after
  FROM public.companies
  WHERE id = p_company_id;

  v_audit_company_id := COALESCE(v_company_after.id, v_audit_company_id);
  IF v_audit_company_id IS NULL THEN
    RAISE EXCEPTION 'AUDIT_COMPANY_ID_NULL';
  END IF;

  v_wallet_status := CASE WHEN p_freeze THEN 'FROZEN' ELSE 'ACTIVE' END;
  v_payload := jsonb_build_object(
    'success', true,
    'company_id', p_company_id,
    'frozen', p_freeze,
    'freeze_reason', CASE WHEN p_freeze THEN COALESCE(NULLIF(p_reason, ''), 'Frozen by admin') ELSE NULL END,
    'wallet_status', v_wallet_status
  );

  INSERT INTO public.audit_logs (
    action, company_id, actor, performed_by, status,
    old_value, new_value, before_state_json, after_state_json,
    entity_type, entity_id, correlation_id, metadata, created_at
  )
  VALUES (
    CASE WHEN p_freeze THEN 'COMPANY_FREEZE' ELSE 'COMPANY_UNFREEZE' END,
    v_audit_company_id,
    p_admin_id,
    p_admin_id,
    'success',
    to_jsonb(v_company_before),
    to_jsonb(v_company_after),
    jsonb_build_object('company', to_jsonb(v_company_before), 'wallet_status', CASE WHEN v_is_frozen THEN 'FROZEN' ELSE 'ACTIVE' END),
    jsonb_build_object('company', to_jsonb(v_company_after), 'wallet_status', v_wallet_status),
    'company',
    p_company_id::text,
    p_correlation_id,
    jsonb_build_object('endpoint', p_endpoint),
    now()
  );

  BEGIN
    INSERT INTO public.admin_idempotency_keys (
      admin_id, endpoint, idempotency_key, request_hash,
      response_snapshot_json, status_code, correlation_id, created_at
    )
    VALUES (
      p_admin_id, p_endpoint, p_idempotency_key, p_request_hash,
      v_payload, 200, p_correlation_id, now()
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT request_hash, response_snapshot_json, status_code
    INTO v_existing
    FROM public.admin_idempotency_keys
    WHERE admin_id = p_admin_id AND endpoint = p_endpoint AND idempotency_key = p_idempotency_key;

    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN v_existing.response_snapshot_json;
  END;

  RETURN v_payload;
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_company_reset_trial_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_company_before public.companies%ROWTYPE;
  v_company_after public.companies%ROWTYPE;
  v_payload jsonb;
BEGIN
  SELECT * INTO v_company_before
  FROM public.companies
  WHERE id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF lower(coalesce(v_company_before.subscription_status,'')) <> 'trial' THEN
    RAISE EXCEPTION 'INVALID_TRIAL_STATE';
  END IF;

  UPDATE public.companies
  SET trial_start_date = NULL,
      trial_end_date = NULL,
      updated_at = now()
  WHERE id = p_company_id;

  SELECT * INTO v_company_after
  FROM public.companies
  WHERE id = p_company_id;

  INSERT INTO public.audit_logs (
    company_id,
    actor,
    action,
    status,
    entity_type,
    entity_id,
    before_state_json,
    after_state_json,
    correlation_id,
    created_at
  )
  VALUES (
    p_company_id,
    p_admin_id::text,
    'TRIAL_RESET',
    'success',
    'company',
    p_company_id::text,
    to_jsonb(v_company_before),
    to_jsonb(v_company_after),
    p_correlation_id,
    now()
  );

  v_payload := jsonb_build_object(
    'success', true,
    'company_id', p_company_id
  );

  RETURN v_payload;
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_company_soft_delete_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
DECLARE
  v_company_before public.companies%ROWTYPE;
  v_company_after public.companies%ROWTYPE;
  v_payload jsonb;
  v_existing record;
BEGIN
  SELECT * INTO v_company_before
  FROM public.companies
  WHERE id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF v_company_before.deleted_at IS NOT NULL THEN
    v_payload := jsonb_build_object(
      'success', true,
      'company_id', p_company_id,
      'already_deleted', true
    );
  ELSE
    UPDATE public.companies
    SET deleted_at = now(),
        updated_at = now()
    WHERE id = p_company_id;

    SELECT * INTO v_company_after
    FROM public.companies
    WHERE id = p_company_id;

    INSERT INTO public.audit_logs (
      action, entity_type, entity_id,
      before_state_json, after_state_json,
      correlation_id, created_at
    )
    VALUES (
      'COMPANY_SOFT_DELETE',
      'company',
      p_company_id::text,
      to_jsonb(v_company_before),
      to_jsonb(v_company_after),
      p_correlation_id,
      now()
    );

    v_payload := jsonb_build_object(
      'success', true,
      'company_id', p_company_id
    );
  END IF;

  BEGIN
    INSERT INTO public.admin_idempotency_keys (
      admin_id, endpoint, idempotency_key, request_hash,
      response_snapshot_json, status_code,
      correlation_id, created_at
    )
    VALUES (
      p_admin_id, p_endpoint, p_idempotency_key, p_request_hash,
      v_payload, 200, p_correlation_id, now()
    );
  EXCEPTION WHEN unique_violation THEN
    SELECT request_hash, response_snapshot_json
    INTO v_existing
    FROM public.admin_idempotency_keys
    WHERE admin_id = p_admin_id
      AND endpoint = p_endpoint
      AND idempotency_key = p_idempotency_key;

    IF v_existing.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;

    RETURN v_existing.response_snapshot_json;
  END;

  RETURN v_payload;
END;
$function$;
CREATE OR REPLACE FUNCTION public.allocate_sscc_serials(p_sequence_key text, p_count integer)
 RETURNS bigint
 LANGUAGE plpgsql
AS $function$
DECLARE
  first_serial bigint;
BEGIN
  IF p_count <= 0 THEN
    RAISE EXCEPTION 'Count must be > 0';
  END IF;

  LOOP
    UPDATE sscc_counters
    SET last_serial = last_serial + p_count,
        updated_at = now()
    WHERE sequence_key = p_sequence_key
    RETURNING (last_serial - p_count + 1)
    INTO first_serial;

    IF FOUND THEN
      RETURN first_serial;
    END IF;

    BEGIN
      INSERT INTO sscc_counters(sequence_key, last_serial)
      VALUES (p_sequence_key, p_count);

      RETURN 1;
    EXCEPTION WHEN unique_violation THEN
      CONTINUE;
    END;
  END LOOP;
END;
$function$;
CREATE OR REPLACE FUNCTION public.consume_entitlement(p_company_id uuid, p_metric entitlement_key_enum, p_qty integer, p_request_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing jsonb;
  v_snapshot jsonb;
  v_state text;
  v_remaining_before bigint;
  v_remaining_after bigint;
  v_base_limit int;
  v_base_used int;
  v_topup_to_consume bigint;
  v_base_to_consume int;
  v_metric_type text;
  v_period_start date;
  v_period_end date;
  v_left bigint;
  v_topup_row record;
  v_response jsonb;
BEGIN
  IF p_request_id IS NULL OR btrim(p_request_id) = '' THEN
    RAISE EXCEPTION 'MISSING_REQUEST_ID';
  END IF;

  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;

  IF p_metric NOT IN ('unit', 'box', 'carton', 'pallet') THEN
    RAISE EXCEPTION 'UNSUPPORTED_METRIC';
  END IF;

  SELECT response_json INTO v_existing
  FROM public.entitlement_operation_log e
  WHERE e.company_id = p_company_id
    AND e.operation = 'consume'
    AND e.request_id = p_request_id;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  PERFORM 1 FROM public.companies c WHERE c.id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  SELECT response_json INTO v_existing
  FROM public.entitlement_operation_log e
  WHERE e.company_id = p_company_id
    AND e.operation = 'consume'
    AND e.request_id = p_request_id;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
  v_state := coalesce(v_snapshot->>'state', 'NO_ACTIVE_SUBSCRIPTION');

  IF v_state = 'TRIAL_EXPIRED' THEN
    RAISE EXCEPTION 'TRIAL_EXPIRED';
  END IF;
  IF v_state = 'NO_ACTIVE_SUBSCRIPTION' THEN
    RAISE EXCEPTION 'NO_ACTIVE_SUBSCRIPTION';
  END IF;

  v_remaining_before := coalesce((v_snapshot #>> ARRAY['remaining', p_metric::text])::bigint, 0);
  IF v_remaining_before < p_qty THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED';
  END IF;

  v_base_limit := coalesce((v_snapshot #>> ARRAY['limits', p_metric::text])::int, 0);
  v_base_used := coalesce((v_snapshot #>> ARRAY['usage', p_metric::text])::int, 0);
  v_base_to_consume := least(greatest(v_base_limit - v_base_used, 0), p_qty);
  v_topup_to_consume := p_qty - v_base_to_consume;

  v_metric_type := CASE
    WHEN p_metric = 'unit' THEN 'UNIT'
    WHEN p_metric = 'box' THEN 'BOX'
    WHEN p_metric = 'carton' THEN 'CARTON'
    WHEN p_metric = 'pallet' THEN 'SSCC'
  END;

  v_period_start := coalesce((v_snapshot->>'period_start')::date, current_date);
  v_period_end := coalesce((v_snapshot->>'period_end')::date, current_date);

  -- Base quota consumption:
  -- - Always update usage_counters for the current period_start (authoritative quota state).
  -- - Optionally log usage_events for audit (if table exists).
  IF v_base_to_consume > 0 THEN
    INSERT INTO public.usage_counters (
      company_id,
      metric_type,
      period_start,
      period_end,
      used_quantity
    )
    VALUES (
      p_company_id,
      v_metric_type,
      v_period_start,
      v_period_end,
      v_base_to_consume
    )
    ON CONFLICT (company_id, metric_type, period_start)
    DO UPDATE
      SET used_quantity = public.usage_counters.used_quantity + EXCLUDED.used_quantity,
          period_end = EXCLUDED.period_end,
          updated_at = now();

    IF to_regclass('public.usage_events') IS NOT NULL THEN
      INSERT INTO public.usage_events (
        company_id,
        metric_type,
        quantity,
        source,
        reference_id,
        created_at
      )
      VALUES (
        p_company_id,
        v_metric_type,
        v_base_to_consume,
        'api',
        p_request_id,
        now()
      );
    END IF;
  END IF;

  v_left := v_topup_to_consume;
  IF v_left > 0 THEN
    FOR v_topup_row IN
      SELECT cat.id, cat.purchased_quantity, cat.consumed_quantity
      FROM public.company_addon_topups cat
      WHERE cat.company_id = p_company_id
        AND cat.entitlement_key = p_metric
        AND cat.status IN ('paid', 'consumed')
        AND cat.purchased_quantity > cat.consumed_quantity
      ORDER BY cat.created_at, cat.id
      FOR UPDATE
    LOOP
      EXIT WHEN v_left <= 0;
      UPDATE public.company_addon_topups
      SET
        consumed_quantity = consumed_quantity + least(v_left, purchased_quantity - consumed_quantity),
        status = CASE
          WHEN consumed_quantity + least(v_left, purchased_quantity - consumed_quantity) >= purchased_quantity THEN 'consumed'
          ELSE status
        END,
        updated_at = now()
      WHERE id = v_topup_row.id;

      v_left := v_left - least(v_left, v_topup_row.purchased_quantity - v_topup_row.consumed_quantity);
    END LOOP;

    IF v_left > 0 THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED';
    END IF;
  END IF;

  v_remaining_after := v_remaining_before - p_qty;
  v_response := jsonb_build_object(
    'ok', true,
    'metric', p_metric,
    'consumed', p_qty,
    'remaining', greatest(v_remaining_after, 0),
    'base_consumed', v_base_to_consume,
    'topup_consumed', v_topup_to_consume
  );

  INSERT INTO public.entitlement_operation_log (
    company_id,
    operation,
    request_id,
    metric,
    quantity,
    response_json
  )
  VALUES (
    p_company_id,
    'consume',
    p_request_id,
    p_metric,
    p_qty,
    v_response
  );

  RETURN v_response;
END;
$function$;
CREATE OR REPLACE FUNCTION public.consume_quota_balance(p_company_id uuid, p_kind text, p_qty integer, p_now timestamp with time zone DEFAULT now())
 RETURNS TABLE(ok boolean, unit_balance integer, sscc_balance integer, unit_addon_balance integer, sscc_addon_balance integer, error text)
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_company RECORD;
  v_current_unit_balance INTEGER;
  v_current_sscc_balance INTEGER;
  v_current_unit_addon INTEGER;
  v_current_sscc_addon INTEGER;
  v_remaining_qty INTEGER;
  v_deducted_from_balance INTEGER;
  v_deducted_from_addon INTEGER;
BEGIN
  -- Validate kind
  IF p_kind NOT IN ('unit', 'sscc') THEN
    RETURN QUERY SELECT false, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, 'Invalid kind. Must be unit or sscc'::TEXT;
    RETURN;
  END IF;

  -- Apply rollover first
  PERFORM apply_quota_rollover(p_company_id, p_now);

  -- Get current balances
  SELECT
    unit_quota_balance,
    sscc_quota_balance,
    add_on_unit_balance,
    add_on_sscc_balance
  INTO v_company
  FROM companies
  WHERE id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, NULL::INTEGER, 'Company not found'::TEXT;
    RETURN;
  END IF;

  v_current_unit_balance := COALESCE(v_company.unit_quota_balance, 0);
  v_current_sscc_balance := COALESCE(v_company.sscc_quota_balance, 0);
  v_current_unit_addon := COALESCE(v_company.add_on_unit_balance, 0);
  v_current_sscc_addon := COALESCE(v_company.add_on_sscc_balance, 0);

  -- Check available quota
  IF p_kind = 'unit' THEN
    IF (v_current_unit_balance + v_current_unit_addon) < p_qty THEN
      RETURN QUERY SELECT
        false,
        v_current_unit_balance,
        v_current_sscc_balance,
        v_current_unit_addon,
        v_current_sscc_addon,
        'Insufficient unit quota balance'::TEXT;
      RETURN;
    END IF;

    -- Deduct from balance first, then addon
    v_remaining_qty := p_qty;
    v_deducted_from_balance := LEAST(v_remaining_qty, v_current_unit_balance);
    v_remaining_qty := v_remaining_qty - v_deducted_from_balance;
    v_deducted_from_addon := v_remaining_qty;

    -- Update balances
    UPDATE companies
    SET
      unit_quota_balance = unit_quota_balance - v_deducted_from_balance,
      add_on_unit_balance = add_on_unit_balance - v_deducted_from_addon
    WHERE id = p_company_id;

    RETURN QUERY SELECT
      true,
      v_current_unit_balance - v_deducted_from_balance,
      v_current_sscc_balance,
      v_current_unit_addon - v_deducted_from_addon,
      v_current_sscc_addon,
      NULL::TEXT;

  ELSIF p_kind = 'sscc' THEN
    IF (v_current_sscc_balance + v_current_sscc_addon) < p_qty THEN
      RETURN QUERY SELECT
        false,
        v_current_unit_balance,
        v_current_sscc_balance,
        v_current_unit_addon,
        v_current_sscc_addon,
        'Insufficient SSCC quota balance'::TEXT;
      RETURN;
    END IF;

    -- Deduct from balance first, then addon
    v_remaining_qty := p_qty;
    v_deducted_from_balance := LEAST(v_remaining_qty, v_current_sscc_balance);
    v_remaining_qty := v_remaining_qty - v_deducted_from_balance;
    v_deducted_from_addon := v_remaining_qty;

    -- Update balances
    UPDATE companies
    SET
      sscc_quota_balance = sscc_quota_balance - v_deducted_from_balance,
      add_on_sscc_balance = add_on_sscc_balance - v_deducted_from_addon
    WHERE id = p_company_id;

    RETURN QUERY SELECT
      true,
      v_current_unit_balance,
      v_current_sscc_balance - v_deducted_from_balance,
      v_current_unit_addon,
      v_current_sscc_addon - v_deducted_from_addon,
      NULL::TEXT;
  END IF;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_full_hierarchy(p_company_id uuid, p_sku_id uuid, p_packing_rule_id uuid, p_total_strips bigint, p_request_id text, p_strip_codes text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  rule_row RECORD;

  -- packing params
  strips_per_box int;
  boxes_per_carton int;
  cartons_per_pallet int;

  -- totals
  total_boxes int;
  total_cartons int;
  total_pallets int;

  -- sscc allocation
  seq_key text;
  ext_digit int;
  first_serial bigint;

  -- loop counters
  pallet_idx int := 0;
  carton_number int := 0;
  box_idx int := 0;
  strip_idx int := 0;
  pallet_for_carton_index int := 0;

  -- arrays to hold created ids / ssccs
  pallet_ids uuid[] := ARRAY[]::uuid[];
  pallet_ssccs text[] := ARRAY[]::text[];
  carton_ids uuid[] := ARRAY[]::uuid[];
  box_ids uuid[] := ARRAY[]::uuid[];

  -- temporary vars for inserts
  pallet_id uuid;
  carton_id uuid;
  box_id uuid;

  generated_strip_code text;
  serial bigint;
  sscc_val text;

  gen_job_id uuid;
  gen_status text;
  ret jsonb;
BEGIN
  -- idempotency: check existing job
  IF p_request_id IS NOT NULL THEN
    SELECT id, status INTO gen_job_id, gen_status
    FROM generation_jobs
    WHERE request_id = p_request_id
    LIMIT 1;

    IF gen_job_id IS NOT NULL THEN
      IF gen_status = 'COMPLETED' THEN
        SELECT jsonb_build_object('status','ALREADY_DONE','generation_job_id', gen_job_id) INTO ret;
        RETURN ret;
      ELSE
        RAISE EXCEPTION 'Generation job with request_id % already exists with status %', p_request_id, gen_status;
      END IF;
    END IF;
  END IF;

  -- 1) load packing rule
  SELECT * INTO rule_row FROM packing_rules WHERE id = p_packing_rule_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Packing rule % not found', p_packing_rule_id;
  END IF;

  strips_per_box := rule_row.strips_per_box;
  boxes_per_carton := rule_row.boxes_per_carton;
  cartons_per_pallet := rule_row.cartons_per_pallet;
  seq_key := rule_row.sscc_sequence_key;
  ext_digit := rule_row.sscc_extension_digit;

  -- 2) validate and compute totals
  IF p_total_strips <= 0 THEN
    RAISE EXCEPTION 'total_strips must be > 0';
  END IF;

  total_boxes := CEIL(p_total_strips::numeric / strips_per_box)::int;
  total_cartons := CEIL(total_boxes::numeric / boxes_per_carton)::int;
  total_pallets := CEIL(total_cartons::numeric / cartons_per_pallet)::int;

  -- 3) create generation_jobs row (RUNNING)
  INSERT INTO generation_jobs (
    company_id, request_id, sku_id, packing_rule_id,
    total_strips, expected_boxes, expected_cartons, expected_pallets, status, created_at, updated_at
  ) VALUES (
    p_company_id, p_request_id, p_sku_id, p_packing_rule_id,
    p_total_strips, total_boxes, total_cartons, total_pallets, 'RUNNING', now(), now()
  ) RETURNING id INTO gen_job_id;

  BEGIN
    -- 4) allocate SSCC serials for pallets
    first_serial := allocate_sscc_serials(seq_key, total_pallets);

    -- 5) create pallets and collect ids & ssccs
    FOR pallet_idx IN 1..total_pallets LOOP
      serial := first_serial + (pallet_idx - 1);
      sscc_val := make_sscc(ext_digit, rule_row.sscc_company_prefix, serial);

      INSERT INTO pallets (company_id, sku_id, packing_rule_id, sscc, sscc_with_ai, created_at)
      VALUES (p_company_id, p_sku_id, p_packing_rule_id, sscc_val, ('(00)' || sscc_val), now())
      RETURNING id INTO pallet_id;

      pallet_ids := array_append(pallet_ids, pallet_id);
      pallet_ssccs := array_append(pallet_ssccs, sscc_val);
    END LOOP;

    -- 6) create cartons and boxes, map strips
    box_idx := 0;
    strip_idx := 0;

    FOR carton_number IN 1..total_cartons LOOP
      -- determine pallet for this carton (1-based arrays)
      pallet_for_carton_index := CEIL(carton_number::numeric / cartons_per_pallet)::int;

      -- fetch pallet id from array (ensure index within array bounds)
      IF pallet_for_carton_index < 1 OR pallet_for_carton_index > array_length(pallet_ids,1) THEN
        RAISE EXCEPTION 'Invalid pallet index % for carton %', pallet_for_carton_index, carton_number;
      END IF;
      pallet_id := pallet_ids[pallet_for_carton_index];

      -- insert carton
      INSERT INTO cartons (company_id, pallet_id, sku_id, code, created_at)
      VALUES (p_company_id, pallet_id, p_sku_id, ('C' || lpad(carton_number::text, 6, '0')), now())
      RETURNING id INTO carton_id;

      carton_ids := array_append(carton_ids, carton_id);

      -- create boxes under this carton
      FOR b_in_carton IN 1..boxes_per_carton LOOP
        box_idx := box_idx + 1;
        EXIT WHEN box_idx > total_boxes; -- last carton may be partial

        INSERT INTO boxes (carton_id, company_id, code, created_at)
        VALUES (carton_id, p_company_id, ('B' || lpad(box_idx::text, 6, '0')), now())
        RETURNING id INTO box_id;

        box_ids := array_append(box_ids, box_id);

        -- map strips into this box
        FOR s_in_box IN 1..strips_per_box LOOP
          strip_idx := strip_idx + 1;
          EXIT WHEN strip_idx > p_total_strips;

          IF p_strip_codes IS NOT NULL AND array_length(p_strip_codes, 1) IS NOT NULL THEN
            generated_strip_code := p_strip_codes[strip_idx];
          ELSE
            generated_strip_code := 'S' || lpad(strip_idx::text, 8, '0');
          END IF;

          INSERT INTO strips_map (strip_code, box_id, carton_id, pallet_id, sku_id, created_at)
          VALUES (
            generated_strip_code,
            box_id,
            carton_id,
            pallet_id,
            p_sku_id,
            now()
          );
        END LOOP; -- strips per box
      END LOOP; -- boxes per carton
    END LOOP; -- cartons

    -- 7) mark generation job completed
    UPDATE generation_jobs SET status = 'COMPLETED', updated_at = now() WHERE id = gen_job_id;

    -- 8) build return payload
    ret := jsonb_build_object(
      'status', 'OK',
      'generation_job_id', gen_job_id,
      'total_strips', p_total_strips,
      'total_boxes', total_boxes,
      'total_cartons', total_cartons,
      'total_pallets', total_pallets,
      'pallet_ssccs', to_jsonb(pallet_ssccs)
    );

    RETURN ret;

  EXCEPTION WHEN OTHERS THEN
    -- mark job as failed and rethrow
    UPDATE generation_jobs SET status = 'FAILED', error_text = SQLERRM, updated_at = now() WHERE id = gen_job_id;
    RAISE;
  END;
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_role text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_company public.companies%ROWTYPE;
  v_snapshot jsonb;
  v_is_owner boolean := false;
  v_is_admin_seat boolean := false;
  v_seat public.seats%ROWTYPE;
  v_email text;
  v_role text;
  v_invitation_id uuid;
  v_expires_at timestamptz := now() + interval '7 days';
  v_raw_token text;
  v_token_hash text;
  v_alloc int := 0;
  v_active int := 0;
  v_state text := 'NO_ACTIVE_SUBSCRIPTION';
  v_plant_count integer := 0;
BEGIN
  v_email := lower(trim(coalesce(p_email, '')));
  v_role := lower(trim(coalesce(p_role, 'operator')));

  IF v_email = '' OR position('@' IN v_email) = 0 THEN
    RAISE EXCEPTION 'INVALID_EMAIL';
  END IF;

  IF v_role NOT IN ('admin', 'operator', 'viewer') THEN
    RAISE EXCEPTION 'INVALID_ROLE';
  END IF;

  IF p_plant_ids IS NULL OR coalesce(array_length(p_plant_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'PLANT_SELECTION_REQUIRED';
  END IF;

  SELECT c.*
  INTO v_company
  FROM public.companies c
  WHERE c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND OR v_company.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  v_is_owner := (v_company.user_id = p_invited_by);

  SELECT EXISTS (
    SELECT 1
    FROM public.seats s
    WHERE s.company_id = p_company_id
      AND s.user_id = p_invited_by
      AND s.status = 'active'
      AND s.active = true
      AND s.role = 'admin'
  )
  INTO v_is_admin_seat;

  IF NOT v_is_owner AND NOT v_is_admin_seat THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;

  SELECT count(*)::int INTO v_plant_count
  FROM public.plants p
  WHERE p.company_id = p_company_id
    AND p.status = 'active'
    AND p.id = ANY(p_plant_ids);

  IF v_plant_count <> array_length(p_plant_ids, 1) THEN
    RAISE EXCEPTION 'INVALID_PLANT_SELECTION';
  END IF;

  v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
  v_state := coalesce(v_snapshot->>'state', 'NO_ACTIVE_SUBSCRIPTION');
  v_alloc := coalesce((v_snapshot #>> '{limits,seat}')::int, 0);

  SELECT count(*)::int INTO v_active
  FROM public.seats s
  WHERE s.company_id = p_company_id
    AND s.status = 'active'
    AND coalesce(s.active, false) = true;

  IF v_state = 'TRIAL_EXPIRED' THEN
    RAISE EXCEPTION 'TRIAL_EXPIRED';
  END IF;

  IF v_state IN ('NO_ACTIVE_SUBSCRIPTION', 'TRIAL_CANCELLED') OR v_active >= v_alloc THEN
    RAISE EXCEPTION 'SEAT_QUOTA_EXCEEDED';
  END IF;

  SELECT *
  INTO v_seat
  FROM public.seats s
  WHERE s.company_id = p_company_id
    AND s.normalized_email = v_email
    AND s.status IN ('active', 'pending')
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'SEAT_ALREADY_EXISTS';
  END IF;

  INSERT INTO public.seats (
    company_id,
    user_id,
    email,
    full_name,
    role,
    active,
    status,
    invited_at,
    activated_at,
    created_at,
    updated_at
  )
  VALUES (
    p_company_id,
    NULL,
    v_email,
    NULL,
    v_role,
    false,
    'pending',
    now(),
    NULL,
    now(),
    now()
  )
  RETURNING * INTO v_seat;

  INSERT INTO public.seat_plant_assignments (
    company_id,
    seat_id,
    plant_id,
    status
  )
  SELECT
    p_company_id,
    v_seat.id,
    p_id,
    'active'
  FROM unnest(p_plant_ids) AS p_id;

  v_raw_token := gen_random_uuid()::text;
  v_token_hash := encode(digest(v_raw_token, 'sha256'), 'hex');

  INSERT INTO public.seat_invitations (
    seat_id,
    company_id,
    email,
    role,
    token_hash,
    sent_to_email,
    status,
    expires_at,
    created_at,
    created_by
  )
  VALUES (
    v_seat.id,
    p_company_id,
    v_email,
    v_role,
    v_token_hash,
    v_email,
    'pending',
    v_expires_at,
    now(),
    p_invited_by
  )
  RETURNING id INTO v_invitation_id;

  RETURN jsonb_build_object(
    'success', true,
    'seat', to_jsonb(v_seat),
    'invitation_id', v_invitation_id,
    'token', v_raw_token,
    'invite_url', '/invite/accept?token=' || v_raw_token,
    'expires_at', v_expires_at
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_role text, p_created_by uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plant_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(p.id), '{}'::uuid[])
  INTO v_plant_ids
  FROM public.plants p
  WHERE p.company_id = p_company_id
    AND p.status = 'active';

  IF coalesce(array_length(v_plant_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'PLANT_SELECTION_REQUIRED';
  END IF;

  RETURN public.create_seat_invitation_atomic(
    p_company_id,
    p_email,
    p_created_by,
    v_plant_ids,
    p_role
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.deactivate_seat_atomic(p_company_id uuid, p_actor_user_id uuid, p_seat_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_company record;
  v_seat public.seats%ROWTYPE;
BEGIN
  SELECT c.id, c.user_id, c.deleted_at
  INTO v_company
  FROM public.companies c
  WHERE c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND OR v_company.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN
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
  SET
    status = 'deactivated',
    active = false,
    user_id = NULL,
    updated_at = now()
  WHERE id = p_seat_id
  RETURNING * INTO v_seat;

  UPDATE public.seat_plant_assignments
  SET
    status = 'deactivated',
    updated_at = now()
  WHERE company_id = p_company_id
    AND seat_id = p_seat_id
    AND status = 'active';

  UPDATE public.seat_invitations
  SET status = 'revoked'
  WHERE company_id = p_company_id
    AND seat_id = p_seat_id
    AND status = 'pending';

  INSERT INTO public.audit_logs (
    action,
    company_id,
    actor,
    status,
    metadata,
    created_at
  )
  VALUES (
    'SEAT_DEACTIVATED',
    p_company_id,
    p_actor_user_id::text,
    'success',
    jsonb_build_object(
      'seat_id', p_seat_id
    ),
    now()
  );

  RETURN jsonb_build_object(
    'success', true,
    'seat', to_jsonb(v_seat)
  );
END;
$function$;
CREATE OR REPLACE FUNCTION public.enforce_billing_invoice_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  -- Allow one-time PDF attachment update when invoice_pdf_url was previously null.
  if old.invoice_pdf_url is null and new.invoice_pdf_url is not null then
    if new.company_id is distinct from old.company_id
      or new.invoice_type is distinct from old.invoice_type
      or new.status is distinct from old.status
      or new.reference is distinct from old.reference
      or new.plan is distinct from old.plan
      or new.amount is distinct from old.amount
      or new.base_amount is distinct from old.base_amount
      or new.addons_amount is distinct from old.addons_amount
      or new.discount_amount is distinct from old.discount_amount
      or new.tax_amount is distinct from old.tax_amount
      or new.currency is distinct from old.currency
      or new.provider is distinct from old.provider
      or new.provider_invoice_id is distinct from old.provider_invoice_id
      or new.provider_payment_id is distinct from old.provider_payment_id
      or new.provider_subscription_id is distinct from old.provider_subscription_id
      or new.period_start is distinct from old.period_start
      or new.period_end is distinct from old.period_end
      or new.due_at is distinct from old.due_at
      or new.issued_at is distinct from old.issued_at
      or new.paid_at is distinct from old.paid_at
      or new.checkout_session_id is distinct from old.checkout_session_id
      or new.metadata is distinct from old.metadata
      or new.created_at is distinct from old.created_at then
      raise exception 'BILLING_INVOICE_IMMUTABLE';
    end if;
    return new;
  end if;

  raise exception 'BILLING_INVOICE_IMMUTABLE';
end;
$function$;
CREATE OR REPLACE FUNCTION public.finalize_paid_quote(p_quote_id uuid, p_expected_company_id uuid DEFAULT NULL::uuid, p_expected_user_id uuid DEFAULT NULL::uuid, p_correlation_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_quote public.quotes%rowtype;
  v_intent public.payment_intents%rowtype;
  v_existing_sub public.company_subscriptions%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_company_id uuid;
  v_user_id uuid;
  v_invoice_reference text;
  v_plan_snapshot jsonb;
  v_totals_snapshot jsonb;
  v_addons_snapshot jsonb;
  v_has_plan boolean;
  v_now timestamptz := now();
  v_now_iso text := v_now::text;
  v_billing_cycle text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_provider_subscription_id text;
  v_provider_customer_id text;
  v_addon_line jsonb;
  v_resource text;
  v_amount integer;
  v_capacity_addon_id uuid;
  v_capacity_duration_days integer;
  v_capacity_expires_at timestamptz;
begin
  if p_quote_id is null then
    raise exception 'QUOTE_ID_REQUIRED';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = p_quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  v_company_id := v_quote.company_id;
  v_user_id := v_quote.user_id;

  if p_expected_company_id is not null and v_company_id <> p_expected_company_id then
    raise exception 'QUOTE_FORBIDDEN';
  end if;
  if p_expected_user_id is not null and v_user_id <> p_expected_user_id then
    raise exception 'QUOTE_FORBIDDEN';
  end if;

  v_invoice_reference := 'quote:' || p_quote_id::text;
  if v_quote.fulfilled_at is not null then
    select *
    into v_invoice
    from public.billing_invoices
    where company_id = v_company_id
      and reference = v_invoice_reference
    order by created_at desc
    limit 1;

    return jsonb_build_object(
      'success', true,
      'no_op', true,
      'reason', 'already_fulfilled',
      'quote_id', p_quote_id,
      'company_id', v_company_id,
      'invoice_reference', v_invoice_reference,
      'invoice_id', v_invoice.id
    );
  end if;

  select *
  into v_intent
  from public.payment_intents
  where quote_id = p_quote_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  if lower(coalesce(v_intent.status, '')) <> 'paid' then
    raise exception 'PAYMENT_NOT_CAPTURED_YET';
  end if;

  v_plan_snapshot := coalesce(v_quote.plan_snapshot_json, '{}'::jsonb);
  v_totals_snapshot := coalesce(v_quote.totals_snapshot_json, '{}'::jsonb);
  v_addons_snapshot := coalesce(v_quote.addons_json, '{}'::jsonb);
  v_has_plan := v_plan_snapshot <> '{}'::jsonb;

  if coalesce(nullif(v_totals_snapshot->>'final_total_paise', ''), '0')::integer <= 0 then
    raise exception 'QUOTE_FINAL_TOTAL_MISSING';
  end if;

  v_billing_cycle := case
    when lower(coalesce(v_plan_snapshot->>'billing_cycle', 'monthly')) = 'yearly' then 'yearly'
    else 'monthly'
  end;

  v_period_start := v_now;
  v_period_end := case
    when v_billing_cycle = 'yearly' then v_now + interval '1 year'
    else v_now + interval '1 month'
  end;

  if not v_has_plan then
    select *
    into v_existing_sub
    from public.company_subscriptions
    where company_id = v_company_id
    order by updated_at desc
    limit 1
    for update;

    if v_existing_sub.current_period_end is not null then
      v_period_end := v_existing_sub.current_period_end;
    end if;
  else
    select *
    into v_existing_sub
    from public.company_subscriptions
    where company_id = v_company_id
    order by updated_at desc
    limit 1
    for update;

    if v_existing_sub.current_period_start is not null then
      v_period_start := v_existing_sub.current_period_start;
    end if;
    if v_existing_sub.current_period_end is not null then
      v_period_end := v_existing_sub.current_period_end;
    end if;
  end if;

  v_provider_subscription_id := coalesce(nullif(v_intent.provider_subscription_id, ''), nullif(v_existing_sub.provider_subscription_id, ''), null);
  v_provider_customer_id := coalesce(nullif(v_intent.provider_customer_id, ''), nullif(v_existing_sub.provider_customer_id, ''), null);

  if v_has_plan then
    if v_existing_sub.id is not null then
      update public.company_subscriptions
      set
        status = 'active',
        plan_template_id = v_quote.plan_id,
        plan_version_id = null,
        billing_cycle = v_billing_cycle,
        current_period_start = v_period_start,
        current_period_end = v_period_end,
        next_billing_at = v_period_end,
        renewal_date = v_period_end,
        start_date = v_period_start,
        provider = 'razorpay',
        provider_subscription_id = v_provider_subscription_id,
        razorpay_subscription_id = v_provider_subscription_id,
        provider_customer_id = v_provider_customer_id,
        activated_at = coalesce(v_existing_sub.activated_at, v_now),
        metadata = coalesce(v_existing_sub.metadata, '{}'::jsonb) || jsonb_build_object(
          'quote_id', p_quote_id,
          'payment_intent_id', v_intent.id,
          'razorpay_order_id', v_intent.razorpay_order_id,
          'razorpay_payment_id', v_intent.razorpay_payment_id,
          'finalized_by', 'rpc',
          'correlation_id', p_correlation_id
        ),
        updated_at = v_now
      where id = v_existing_sub.id;
    else
      insert into public.company_subscriptions (
        company_id,
        status,
        plan_template_id,
        plan_version_id,
        billing_cycle,
        current_period_start,
        current_period_end,
        next_billing_at,
        renewal_date,
        start_date,
        provider,
        provider_subscription_id,
        razorpay_subscription_id,
        provider_customer_id,
        activated_at,
        metadata,
        created_at,
        updated_at
      ) values (
        v_company_id,
        'active',
        v_quote.plan_id,
        null,
        v_billing_cycle,
        v_period_start,
        v_period_end,
        v_period_end,
        v_period_end,
        v_period_start,
        'razorpay',
        v_provider_subscription_id,
        v_provider_subscription_id,
        v_provider_customer_id,
        v_now,
        jsonb_build_object(
          'quote_id', p_quote_id,
          'payment_intent_id', v_intent.id,
          'razorpay_order_id', v_intent.razorpay_order_id,
          'razorpay_payment_id', v_intent.razorpay_payment_id,
          'finalized_by', 'rpc',
          'correlation_id', p_correlation_id
        ),
        v_now,
        v_now
      );
    end if;

    perform public.apply_cycle_reset(v_company_id, v_period_start, v_period_end);

    update public.quota_allocations
    set
      expires_at = v_period_start,
      metadata = jsonb_build_object(
        'reset_by_quote_id', p_quote_id,
        'reset_at', v_period_start,
        'correlation_id', p_correlation_id
      )
    where company_id = v_company_id
      and source = 'subscription'
      and quota_type = 'base'
      and source_quote_id is distinct from p_quote_id
      and expires_at > v_period_start;

    insert into public.quota_allocations (
      company_id,
      source,
      quota_type,
      resource,
      amount,
      expires_at,
      source_quote_id,
      metadata
    )
    select
      v_company_id,
      'subscription',
      'base',
      row_data.resource,
      row_data.amount,
      v_period_end,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'period_start', v_period_start,
        'period_end', v_period_end,
        'correlation_id', p_correlation_id
      )
    from (
      values
        ('unit', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,unit}', ''), '0')::integer, 0)),
        ('box', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,box}', ''), '0')::integer, 0)),
        ('carton', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,carton}', ''), '0')::integer, 0)),
        ('pallet', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,pallet}', ''), '0')::integer, 0)),
        ('seats', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,seat}', ''), '0')::integer, 0)),
        ('plants', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,plant}', ''), '0')::integer, 0)),
        ('handsets', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,handset}', ''), '0')::integer, 0))
    ) as row_data(resource, amount)
    where row_data.amount > 0
    on conflict (company_id, source_quote_id, quota_type, resource) do update
      set amount = excluded.amount,
          expires_at = excluded.expires_at,
          metadata = excluded.metadata;
  end if;

  for v_addon_line in
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'code_addons', '[]'::jsonb))
    union all
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb))
  loop
    v_resource := case lower(coalesce(v_addon_line->>'entitlement_key', ''))
      when 'unit' then 'unit'
      when 'box' then 'box'
      when 'carton' then 'carton'
      when 'pallet' then 'pallet'
      when 'seat' then 'seats'
      when 'plant' then 'plants'
      when 'handset' then 'handsets'
      else null
    end;

    if v_resource is null then
      continue;
    end if;

    if v_resource in ('seats', 'plants', 'handsets') then
      v_amount := greatest(coalesce(nullif(v_addon_line->>'allocated_capacity', ''), nullif(v_addon_line->>'quantity', ''), '0')::integer, 0);
      v_capacity_addon_id := nullif(v_addon_line->>'addon_id', '')::uuid;
      v_capacity_duration_days := null;
      v_capacity_expires_at := v_period_end;

      if v_capacity_addon_id is not null then
        select duration_days
        into v_capacity_duration_days
        from public.add_ons
        where id = v_capacity_addon_id;
      end if;

      if v_capacity_duration_days in (30, 60, 90) then
        v_capacity_expires_at := least(v_period_end, v_period_start + make_interval(days => v_capacity_duration_days));
      end if;
    else
      v_amount := greatest(coalesce(nullif(v_addon_line->>'allocated_quota', ''), nullif(v_addon_line->>'quantity', ''), '0')::integer, 0);
      v_capacity_duration_days := null;
      v_capacity_expires_at := v_period_end;
    end if;

    if v_amount <= 0 then
      continue;
    end if;

    insert into public.quota_allocations (
      company_id,
      source,
      quota_type,
      resource,
      amount,
      expires_at,
      source_quote_id,
      metadata
    ) values (
      v_company_id,
      'addon',
      case when v_resource in ('seats', 'plants', 'handsets') then 'base' else 'variable' end,
      v_resource,
      v_amount,
      case when v_resource in ('seats', 'plants', 'handsets') then v_capacity_expires_at else v_period_end end,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'addon_id', v_addon_line->>'addon_id',
        'duration_days', v_capacity_duration_days,
        'correlation_id', p_correlation_id
      )
    )
    on conflict (company_id, source_quote_id, quota_type, resource) do update
      set amount = excluded.amount,
          expires_at = excluded.expires_at,
          metadata = excluded.metadata;
  end loop;

  for v_addon_line in
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb))
  loop
    v_capacity_addon_id := nullif(v_addon_line->>'addon_id', '')::uuid;
    v_capacity_duration_days := null;
    v_capacity_expires_at := v_period_end;

    if v_capacity_addon_id is not null then
      select duration_days
      into v_capacity_duration_days
      from public.add_ons
      where id = v_capacity_addon_id;
    end if;

    if v_capacity_duration_days in (30, 60, 90) then
      v_capacity_expires_at := least(v_period_end, v_period_start + make_interval(days => v_capacity_duration_days));
    end if;

    insert into public.company_addon_subscriptions (
      company_id,
      addon_id,
      quantity,
      status,
      starts_at,
      ends_at,
      source_quote_id,
      metadata
    ) values (
      v_company_id,
      v_capacity_addon_id,
      greatest(coalesce(nullif(v_addon_line->>'quantity', ''), '1')::integer, 1),
      'active',
      v_period_start,
      v_capacity_expires_at,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'duration_days', v_capacity_duration_days,
        'correlation_id', p_correlation_id
      )
    )
    on conflict (company_id, addon_id, source_quote_id) do update
      set quantity = excluded.quantity,
          status = 'active',
          starts_at = excluded.starts_at,
          ends_at = excluded.ends_at,
          metadata = excluded.metadata,
          updated_at = v_now;
  end loop;

  insert into public.billing_invoices (
    company_id,
    invoice_type,
    status,
    reference,
    plan,
    amount,
    base_amount,
    addons_amount,
    discount_amount,
    tax_rate,
    tax_amount,
    billing_cycle,
    currency,
    period_start,
    period_end,
    issued_at,
    paid_at,
    provider,
    provider_payment_id,
    provider_subscription_id,
    metadata,
    updated_at
  ) values (
    v_company_id,
    case when v_has_plan then 'subscription' else 'addon_topup' end,
    'paid',
    v_invoice_reference,
    coalesce(nullif(v_plan_snapshot->>'name', ''), 'Subscription'),
    coalesce(nullif(v_totals_snapshot->>'final_total_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'subscription_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'addons_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'discount_paise', ''), '0')::numeric / 100.0,
    0.18,
    coalesce(nullif(v_totals_snapshot->>'gst_paise', ''), '0')::numeric / 100.0,
    v_billing_cycle,
    coalesce(nullif(v_quote.currency, ''), 'INR'),
    v_period_start,
    v_period_end,
    v_now,
    v_now,
    'razorpay',
    nullif(v_intent.razorpay_payment_id, ''),
    v_provider_subscription_id,
    jsonb_build_object(
      'quote_id', p_quote_id,
      'plan_snapshot', v_plan_snapshot,
      'addons_snapshot', jsonb_build_object(
        'capacity_addons', coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb),
        'code_addons', coalesce(v_addons_snapshot->'code_addons', '[]'::jsonb)
      ),
      'totals_snapshot', v_totals_snapshot,
      'payment_intent_id', v_intent.id,
      'razorpay_order_id', v_intent.razorpay_order_id,
      'razorpay_payment_id', v_intent.razorpay_payment_id,
      'correlation_id', p_correlation_id
    ),
    v_now
  )
  on conflict (company_id, reference) do update
    set status = excluded.status,
        provider_payment_id = coalesce(excluded.provider_payment_id, public.billing_invoices.provider_payment_id),
        provider_subscription_id = coalesce(excluded.provider_subscription_id, public.billing_invoices.provider_subscription_id),
        metadata = excluded.metadata,
        updated_at = v_now
  returning * into v_invoice;

  update public.quotes
  set fulfilled_at = v_now,
      status = 'used'
  where id = p_quote_id
    and fulfilled_at is null;

  if not found then
    raise exception 'QUOTE_ALREADY_FULFILLED';
  end if;

  return jsonb_build_object(
    'success', true,
    'no_op', false,
    'quote_id', p_quote_id,
    'company_id', v_company_id,
    'invoice_reference', v_invoice_reference,
    'invoice_id', v_invoice.id
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.full_trace_hierarchy(p_company_id uuid, p_code text)
 RETURNS TABLE(level text, code text, parent_level text, parent_code text)
 LANGUAGE sql
AS $function$
with recursive

-- =============================
-- UPWARD TRACE (child → parent)
-- =============================
up_trace as (
  select
    child_level as level,
    child_code as code,
    parent_level,
    parent_code
  from packaging_hierarchy
  where company_id = p_company_id
    and child_code = p_code

  union all

  select
    ph.child_level,
    ph.child_code,
    ph.parent_level,
    ph.parent_code
  from packaging_hierarchy ph
  join up_trace ut
    on ph.child_code = ut.parent_code
   and ph.company_id = p_company_id
),

-- =============================
-- DOWNWARD TRACE (parent → child)
-- =============================
down_trace as (
  select
    parent_level as level,
    parent_code as code,
    null::text as parent_level,
    null::text as parent_code
  from packaging_hierarchy
  where company_id = p_company_id
    and parent_code = p_code

  union all

  select
    ph.parent_level,
    ph.parent_code,
    ph.child_level,
    ph.child_code
  from packaging_hierarchy ph
  join down_trace dt
    on ph.parent_code = dt.code
   and ph.company_id = p_company_id
)

select distinct * from up_trace
union
select distinct * from down_trace;
$function$;
CREATE OR REPLACE FUNCTION public.handle_trial_order_paid()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  v_company_id uuid;
BEGIN

  -- Only run when order becomes paid
  IF NEW.status = 'paid' AND OLD.status IS DISTINCT FROM 'paid' THEN

    -- Check if this is a trial activation order
    IF NEW.purpose ~ '^trial_activation_company_.+$' THEN

      v_company_id := substring(
        NEW.purpose from '^trial_activation_company_(.+)$'
      )::uuid;

      IF v_company_id IS NOT NULL THEN

        INSERT INTO public.company_trials (
          id,
          company_id,
          trial_start,
          trial_end,
          status,
          created_at
        )
        VALUES (
          gen_random_uuid(),
          v_company_id,
          now(),
          now() + interval '10 days',
          'active',
          now()
        )
        ON CONFLICT (company_id) DO NOTHING;

      END IF;

    END IF;

  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.is_company_member(target_company uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select exists (
    select 1
    from public.companies c
    where c.id = target_company
      and (
        c.user_id = auth.uid()
        or exists (
          select 1
          from public.seats s
          where s.company_id = c.id
            and s.user_id = auth.uid()
            and lower(coalesce(s.status,'')) = 'active'
        )
      )
  );
$function$;
CREATE OR REPLACE FUNCTION public.make_sscc(p_extension_digit integer, p_company_prefix text, p_serial bigint)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
DECLARE
  serial_pad_len int;
  serial_str text;
  body17 text;
  sum_digits int := 0;
  weight int := 3;
  i int;
  digit int;
  check_digit int;
BEGIN
  IF p_extension_digit < 0 OR p_extension_digit > 9 THEN
    RAISE EXCEPTION 'Extension digit must be 0–9';
  END IF;

  IF p_company_prefix !~ '^\d+$' THEN
    RAISE EXCEPTION 'Company prefix must be digits only';
  END IF;

  -- Determine padding space for serial
  serial_pad_len := 17 - 1 - char_length(p_company_prefix);
  serial_str := lpad(p_serial::text, serial_pad_len, '0');

  -- First 17 digits of SSCC
  body17 := p_extension_digit::text || p_company_prefix || serial_str;

  -- GS1 mod-10 checksum calculation
  FOR i IN REVERSE length(body17)..1 LOOP
    digit := substr(body17, i, 1)::int;
    sum_digits := sum_digits + digit * weight;
    weight := CASE weight WHEN 3 THEN 1 ELSE 3 END;
  END LOOP;

  check_digit := (10 - (sum_digits % 10)) % 10;

  RETURN body17 || check_digit::text; -- final 18-digit SSCC
END;
$function$;
CREATE OR REPLACE FUNCTION public.next_sscc_serial_refs(p_count integer)
 RETURNS TABLE(serial_ref_digits text)
 LANGUAGE sql
 SECURITY DEFINER
AS $function$
  SELECT lpad(nextval('sscc_serial_seq')::text, 16, '0') AS serial_ref_digits
  FROM generate_series(1, GREATEST(COALESCE(p_count, 0), 0));
$function$;
CREATE OR REPLACE FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_intent public.payment_intents%rowtype;
  v_quote public.quotes%rowtype;
begin
  if p_razorpay_order_id is null or btrim(p_razorpay_order_id) = '' then
    raise exception 'ORDER_ID_REQUIRED';
  end if;
  if p_razorpay_payment_id is null or btrim(p_razorpay_payment_id) = '' then
    raise exception 'PAYMENT_ID_REQUIRED';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'INVALID_PAYMENT_AMOUNT';
  end if;

  select *
  into v_intent
  from public.payment_intents
  where razorpay_order_id = p_razorpay_order_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = v_intent.quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  if p_amount_paise <> v_quote.final_total_paise then
    raise exception 'PAYMENT_AMOUNT_MISMATCH';
  end if;

  if v_intent.razorpay_payment_id is not null then
    if v_intent.razorpay_payment_id = p_razorpay_payment_id then
      return jsonb_build_object(
        'success', true,
        'duplicate', true,
        'quote_id', v_quote.id,
        'payment_intent_id', v_intent.id
      );
    end if;
    raise exception 'PAYMENT_INTENT_ALREADY_CAPTURED';
  end if;

  update public.payment_intents
  set
    razorpay_payment_id = p_razorpay_payment_id,
    status = 'paid'
  where id = v_intent.id;

  if v_quote.status = 'active' then
    update public.quotes
    set status = 'used'
    where id = v_quote.id;
  end if;

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'quote_id', v_quote.id,
    'payment_intent_id', v_intent.id
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer, p_correlation_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_intent public.payment_intents%rowtype;
  v_quote public.quotes%rowtype;
  v_expected_amount integer;
begin
  if p_razorpay_order_id is null or btrim(p_razorpay_order_id) = '' then
    raise exception 'ORDER_ID_REQUIRED';
  end if;
  if p_razorpay_payment_id is null or btrim(p_razorpay_payment_id) = '' then
    raise exception 'PAYMENT_ID_REQUIRED';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'INVALID_PAYMENT_AMOUNT';
  end if;

  select *
  into v_intent
  from public.payment_intents
  where razorpay_order_id = p_razorpay_order_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = v_intent.quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  v_expected_amount := nullif(v_quote.totals_snapshot_json ->> 'final_total_paise', '')::integer;
  if v_expected_amount is null or v_expected_amount <= 0 then
    raise exception 'QUOTE_FINAL_TOTAL_MISSING';
  end if;

  if p_amount_paise <> v_expected_amount then
    raise exception 'PAYMENT_AMOUNT_MISMATCH';
  end if;

  if v_intent.razorpay_payment_id is not null then
    if v_intent.razorpay_payment_id = p_razorpay_payment_id then
      return jsonb_build_object(
        'success', true,
        'duplicate', true,
        'quote_id', v_quote.id,
        'payment_intent_id', v_intent.id,
        'final_total_paise', v_expected_amount
      );
    end if;
    raise exception 'PAYMENT_INTENT_ALREADY_CAPTURED';
  end if;

  update public.payment_intents
  set
    razorpay_payment_id = p_razorpay_payment_id,
    status = 'paid',
    processed_at = now(),
    processed_correlation_id = p_correlation_id,
    updated_at = now()
  where id = v_intent.id;

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'quote_id', v_quote.id,
    'payment_intent_id', v_intent.id,
    'final_total_paise', v_expected_amount
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.process_razorpay_webhook_event(p_event_id text, p_event_type text, p_payload jsonb, p_correlation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_webhook_id uuid;

  v_order_id text;
  v_payment_id text;
  v_order_row record;

  v_company_id uuid;
  v_amount numeric;
  v_wallet_tx record;

  v_subscription_id text;
  v_subscription_event text;
  v_subscription_status text;
  v_subscription_entity jsonb;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_plan_template_id uuid;
  v_plan_version_id uuid;
  v_checkout_session_id uuid;
  v_checkout_session record;

  v_invoice_id text;
  v_invoice_entity jsonb;
  v_invoice_status text;
  v_invoice_paid_at timestamptz;
  v_invoice_pdf_url text;

  v_result jsonb := '{}'::jsonb;
  v_now timestamptz := now();
BEGIN
  IF p_event_id IS NULL OR btrim(p_event_id) = '' THEN
    RAISE EXCEPTION 'INVALID_EVENT_ID';
  END IF;

  INSERT INTO public.webhook_events (
    event_id,
    event_type,
    payload_json,
    correlation_id,
    received_at,
    processing_status,
    retry_count
  )
  VALUES (
    p_event_id,
    coalesce(nullif(btrim(p_event_type), ''), 'unknown'),
    coalesce(p_payload, '{}'::jsonb),
    p_correlation_id,
    v_now,
    'received',
    0
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id INTO v_webhook_id;

  IF v_webhook_id IS NULL THEN
    RETURN jsonb_build_object('success', true, 'duplicate', true);
  END IF;

  UPDATE public.webhook_events
  SET processing_status = 'processing'
  WHERE id = v_webhook_id;

  -- =========================================================
  -- Subscription lifecycle events
  -- =========================================================
  IF p_event_type LIKE 'subscription.%' THEN
    v_subscription_id := p_payload #>> '{payload,subscription,entity,id}';
    v_subscription_entity := coalesce(p_payload #> '{payload,subscription,entity}', '{}'::jsonb);
    v_subscription_event := lower(coalesce(nullif(split_part(p_event_type, '.', 2), ''), 'unknown'));

    v_subscription_status := CASE v_subscription_event
      WHEN 'authenticated' THEN 'authenticated'
      WHEN 'activated' THEN 'active'
      WHEN 'charged' THEN 'active'
      WHEN 'paused' THEN 'paused'
      WHEN 'resumed' THEN 'active'
      WHEN 'cancelled' THEN 'cancelled'
      WHEN 'completed' THEN 'completed'
      ELSE 'pending'
    END;

    IF v_subscription_id IS NOT NULL AND btrim(v_subscription_id) <> '' THEN
      -- Prefer session linkage (combined checkout), fallback to existing subscription.
      SELECT cs.id, cs.company_id
      INTO v_checkout_session_id, v_company_id
      FROM public.checkout_sessions cs
      WHERE cs.provider_subscription_id = v_subscription_id
      ORDER BY cs.created_at DESC
      LIMIT 1;

      IF v_company_id IS NULL THEN
        SELECT csub.company_id
        INTO v_company_id
        FROM public.company_subscriptions csub
        WHERE csub.razorpay_subscription_id = v_subscription_id
        ORDER BY csub.updated_at DESC, csub.created_at DESC
        LIMIT 1;
      END IF;

      IF v_company_id IS NOT NULL THEN
        SELECT
          cs.id,
          cs.selected_plan_template_id,
          cs.selected_plan_version_id,
          cs.quote_payload_json,
          cs.topup_payload_json
        INTO v_checkout_session
        FROM public.checkout_sessions cs
        WHERE cs.provider_subscription_id = v_subscription_id
        ORDER BY cs.created_at DESC
        LIMIT 1;

        v_plan_template_id := (v_checkout_session).selected_plan_template_id;
        v_plan_version_id := (v_checkout_session).selected_plan_version_id;

        -- Period timestamps (epoch seconds)
        v_period_start := NULL;
        v_period_end := NULL;
        BEGIN
          IF (v_subscription_entity ? 'current_start') THEN
            v_period_start := to_timestamp((v_subscription_entity #>> '{current_start}')::bigint);
          ELSIF (v_subscription_entity ? 'current_period_start') THEN
            v_period_start := to_timestamp((v_subscription_entity #>> '{current_period_start}')::bigint);
          END IF;
        EXCEPTION WHEN others THEN
          v_period_start := NULL;
        END;
        BEGIN
          IF (v_subscription_entity ? 'current_end') THEN
            v_period_end := to_timestamp((v_subscription_entity #>> '{current_end}')::bigint);
          ELSIF (v_subscription_entity ? 'current_period_end') THEN
            v_period_end := to_timestamp((v_subscription_entity #>> '{current_period_end}')::bigint);
          END IF;
        EXCEPTION WHEN others THEN
          v_period_end := NULL;
        END;

        -- Upsert canonical company subscription.
        UPDATE public.company_subscriptions
        SET
          status = v_subscription_status,
          plan_template_id = COALESCE(v_plan_template_id, plan_template_id),
          plan_version_id = COALESCE(v_plan_version_id, plan_version_id),
          razorpay_subscription_id = COALESCE(NULLIF(v_subscription_id, ''), razorpay_subscription_id),
          current_period_start = COALESCE(v_period_start, current_period_start),
          current_period_end = COALESCE(v_period_end, current_period_end),
          next_billing_at = COALESCE(v_period_end, next_billing_at),
          activated_at = CASE
            WHEN activated_at IS NOT NULL THEN activated_at
            WHEN v_subscription_status = 'active' THEN v_now
            ELSE NULL
          END,
          metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('last_event_id', p_event_id, 'last_event_type', p_event_type),
          updated_at = v_now
        WHERE company_id = v_company_id
          AND (razorpay_subscription_id IS NULL OR razorpay_subscription_id = v_subscription_id);

        IF NOT FOUND THEN
          INSERT INTO public.company_subscriptions (
            company_id,
            status,
            plan_template_id,
            plan_version_id,
            razorpay_subscription_id,
            current_period_start,
            current_period_end,
            next_billing_at,
            activated_at,
            metadata,
            created_at,
            updated_at
          )
          VALUES (
            v_company_id,
            v_subscription_status,
            v_plan_template_id,
            v_plan_version_id,
            v_subscription_id,
            v_period_start,
            v_period_end,
            v_period_end,
            CASE WHEN v_subscription_status = 'active' THEN v_now ELSE NULL END,
            jsonb_build_object('last_event_id', p_event_id, 'last_event_type', p_event_type),
            v_now,
            v_now
          );
        END IF;

        -- Apply recurring structural add-ons from the locked quote (checkout session).
        IF (v_checkout_session).id IS NOT NULL AND (v_checkout_session).quote_payload_json ? 'structural_addons' THEN
          INSERT INTO public.company_addon_subscriptions (
            company_id,
            addon_id,
            quantity,
            status,
            checkout_session_id,
            starts_at,
            metadata,
            created_at,
            updated_at
          )
          SELECT
            v_company_id,
            (line->>'addon_id')::uuid,
            GREATEST((line->>'quantity')::int, 1),
            'active',
            (v_checkout_session).id,
            v_now,
            jsonb_build_object('event_id', p_event_id, 'event_type', p_event_type),
            v_now,
            v_now
          FROM jsonb_array_elements(coalesce((v_checkout_session).quote_payload_json->'structural_addons', '[]'::jsonb)) AS line
          ON CONFLICT (company_id, addon_id, checkout_session_id) DO UPDATE
            SET quantity = EXCLUDED.quantity,
                status = 'active',
                updated_at = v_now;
        END IF;

        -- Reset base usage counters when a valid new period exists.
        IF v_subscription_status = 'active' AND v_period_start IS NOT NULL AND v_period_end IS NOT NULL AND v_period_end > v_period_start THEN
          PERFORM public.apply_cycle_reset(v_company_id, v_period_start, v_period_end);
        END IF;

        -- Audit: subscription activated/updated.
        IF to_regclass('public.audit_logs') IS NOT NULL THEN
          INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
          VALUES (
            CASE WHEN v_subscription_status = 'active' THEN 'SUBSCRIPTION_ACTIVATED' ELSE 'SUBSCRIPTION_UPDATED' END,
            v_company_id,
            'razorpay',
            'success',
            jsonb_build_object(
              'subscription_id', v_subscription_id,
              'status', v_subscription_status,
              'event_id', p_event_id,
              'event_type', p_event_type
            ),
            v_now
          );
        END IF;

        -- Advance combined checkout session state (if present).
        IF v_checkout_session_id IS NOT NULL THEN
          UPDATE public.checkout_sessions
          SET
            status = CASE
              WHEN topup_payload_json IS NULL THEN 'completed'::public.checkout_session_status_enum
              ELSE 'subscription_paid'::public.checkout_session_status_enum
            END,
            completed_at = CASE WHEN topup_payload_json IS NULL THEN v_now ELSE completed_at END,
            updated_at = v_now
          WHERE id = v_checkout_session_id
            AND status IN ('created', 'quote_locked', 'subscription_initiated', 'failed', 'cancelled', 'expired', 'partial_success');
        END IF;

        v_result := v_result || jsonb_build_object(
          'subscription', jsonb_build_object(
            'subscription_id', v_subscription_id,
            'status', v_subscription_status,
            'company_id', v_company_id
          )
        );
      END IF;
    END IF;
  END IF;

  -- =========================================================
  -- Invoice events (subscription invoices)
  -- =========================================================
  IF p_event_type IN ('invoice.paid', 'invoice.payment_failed') THEN
    v_invoice_entity := coalesce(p_payload #> '{payload,invoice,entity}', '{}'::jsonb);
    v_invoice_id := v_invoice_entity #>> '{id}';
    v_subscription_id := coalesce(v_invoice_entity #>> '{subscription_id}', v_invoice_entity #>> '{subscription}');

    v_invoice_status := CASE
      WHEN p_event_type = 'invoice.paid' THEN 'paid'
      WHEN p_event_type = 'invoice.payment_failed' THEN 'payment_failed'
      ELSE 'issued'
    END;

    v_invoice_pdf_url := v_invoice_entity #>> '{short_url}';
    IF v_invoice_pdf_url IS NULL OR btrim(v_invoice_pdf_url) = '' THEN
      v_invoice_pdf_url := v_invoice_entity #>> '{invoice_pdf}';
    END IF;

    v_invoice_paid_at := NULL;
    BEGIN
      IF (v_invoice_entity ? 'paid_at') THEN
        v_invoice_paid_at := to_timestamp((v_invoice_entity #>> '{paid_at}')::bigint);
      END IF;
    EXCEPTION WHEN others THEN
      v_invoice_paid_at := NULL;
    END;

    IF v_subscription_id IS NOT NULL AND btrim(v_subscription_id) <> '' THEN
      SELECT csub.company_id INTO v_company_id
      FROM public.company_subscriptions csub
      WHERE csub.razorpay_subscription_id = v_subscription_id
      ORDER BY csub.updated_at DESC, csub.created_at DESC
      LIMIT 1;
    END IF;

    IF v_company_id IS NOT NULL AND v_invoice_id IS NOT NULL AND btrim(v_invoice_id) <> '' THEN
      INSERT INTO public.billing_invoices (
        company_id,
        invoice_type,
        status,
        provider,
        provider_invoice_id,
        provider_subscription_id,
        provider_payment_id,
        invoice_pdf_url,
        issued_at,
        paid_at,
        metadata,
        updated_at
      )
      VALUES (
        v_company_id,
        'subscription',
        v_invoice_status,
        'razorpay',
        v_invoice_id,
        v_subscription_id,
        v_invoice_entity #>> '{payment_id}',
        v_invoice_pdf_url,
        v_now,
        v_invoice_paid_at,
        jsonb_build_object('event_id', p_event_id, 'event_type', p_event_type),
        v_now
      )
      ON CONFLICT (provider, provider_invoice_id) DO UPDATE
      SET
        status = EXCLUDED.status,
        provider_payment_id = COALESCE(EXCLUDED.provider_payment_id, public.billing_invoices.provider_payment_id),
        invoice_pdf_url = COALESCE(EXCLUDED.invoice_pdf_url, public.billing_invoices.invoice_pdf_url),
        paid_at = COALESCE(EXCLUDED.paid_at, public.billing_invoices.paid_at),
        metadata = COALESCE(public.billing_invoices.metadata, '{}'::jsonb) || EXCLUDED.metadata,
        updated_at = v_now;

      IF to_regclass('public.audit_logs') IS NOT NULL THEN
        INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
        VALUES (
          'INVOICE_RECORDED',
          v_company_id,
          'razorpay',
          'success',
          jsonb_build_object('invoice_id', v_invoice_id, 'status', v_invoice_status, 'event_id', p_event_id),
          v_now
        );
      END IF;

      v_result := v_result || jsonb_build_object(
        'invoice', jsonb_build_object(
          'invoice_id', v_invoice_id,
          'status', v_invoice_status,
          'company_id', v_company_id
        )
      );
    END IF;
  END IF;

  -- =========================================================
  -- Order / payment events (top-up leg + wallet topups)
  -- =========================================================
  IF p_event_type IN ('order.paid', 'payment.captured') THEN
    v_order_id := COALESCE(
      p_payload #>> '{payload,order,entity,id}',
      p_payload #>> '{payload,payment,entity,order_id}'
    );
    v_payment_id := p_payload #>> '{payload,payment,entity,id}';

    -- 1) Legacy wallet top-ups (existing behavior)
    IF v_order_id IS NOT NULL AND btrim(v_order_id) <> '' THEN
      UPDATE public.razorpay_orders
      SET status = 'paid',
          paid_at = v_now,
          payment_id = COALESCE(NULLIF(v_payment_id, ''), payment_id)
      WHERE order_id = v_order_id
        AND status <> 'paid'
      RETURNING * INTO v_order_row;

      IF v_order_row IS NOT NULL THEN
        IF v_order_row.purpose ~ '^wallet_topup_company_.+$' THEN
          v_company_id := substring(v_order_row.purpose from '^wallet_topup_company_(.+)$')::uuid;
          v_amount := coalesce(v_order_row.amount, 0);

          IF v_company_id IS NOT NULL AND v_amount > 0 THEN
            SELECT * INTO v_wallet_tx
            FROM public.wallet_update_and_record(
              p_company_id := v_company_id::text,
              p_op := 'TOPUP',
              p_amount := v_amount,
              p_reference := 'razorpay_topup:' || v_order_id,
              p_created_by := NULL
            );

            v_result := v_result || jsonb_build_object(
              'wallet_topup', jsonb_build_object(
                'company_id', v_company_id,
                'amount', v_amount,
                'wallet_tx_id', v_wallet_tx.id
              )
            );
          END IF;
        END IF;
      END IF;

      -- 2) Canonical checkout top-up leg mapping (order_id -> checkout_sessions)
      SELECT *
      INTO v_checkout_session
      FROM public.checkout_sessions cs
      WHERE cs.provider_topup_order_id = v_order_id
      ORDER BY cs.created_at DESC
      LIMIT 1;

      IF FOUND THEN
        v_company_id := (v_checkout_session).company_id;
        v_checkout_session_id := (v_checkout_session).id;

        INSERT INTO public.company_addon_topups (
          company_id,
          addon_id,
          entitlement_key,
          purchased_quantity,
          consumed_quantity,
          status,
          checkout_session_id,
          provider,
          provider_order_id,
          provider_payment_id,
          amount,
          currency,
          metadata,
          created_at,
          updated_at
        )
        SELECT
          v_company_id,
          (line->>'addon_id')::uuid,
          (line->>'entitlement_key')::public.entitlement_key_enum,
          GREATEST((line->>'quantity')::bigint, 1),
          0,
          'paid',
          v_checkout_session_id,
          'razorpay',
          v_order_id,
          coalesce(nullif(btrim(v_payment_id), ''), 'order:' || v_order_id) || ':' || (line->>'entitlement_key'),
          COALESCE(((line->>'line_total_paise')::numeric / 100.0), 0),
          'INR',
          jsonb_build_object(
            'razorpay_payment_id', v_payment_id,
            'event_id', p_event_id,
            'event_type', p_event_type
          ),
          v_now,
          v_now
        FROM jsonb_array_elements(coalesce((v_checkout_session).quote_payload_json->'variable_topups', '[]'::jsonb)) AS line
        ON CONFLICT (provider, provider_payment_id) DO NOTHING;

        IF to_regclass('public.audit_logs') IS NOT NULL THEN
          INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
          VALUES (
            'TOPUP_APPLIED',
            v_company_id,
            'razorpay',
            'success',
            jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id, 'event_id', p_event_id),
            v_now
          );
        END IF;

        UPDATE public.checkout_sessions
        SET status = CASE
            WHEN status IN ('subscription_paid', 'partial_success', 'topup_initiated') THEN 'topup_paid'
            ELSE status
          END,
          completed_at = CASE
            WHEN status IN ('subscription_paid', 'partial_success') THEN v_now
            ELSE completed_at
          END,
          updated_at = v_now
        WHERE id = v_checkout_session_id;

        UPDATE public.checkout_sessions
        SET
          status = 'completed'::public.checkout_session_status_enum,
          completed_at = COALESCE(completed_at, v_now),
          updated_at = v_now
        WHERE id = v_checkout_session_id
          AND status IN ('topup_paid');

        v_result := v_result || jsonb_build_object(
          'topup', jsonb_build_object(
            'company_id', v_company_id,
            'order_id', v_order_id,
            'payment_id', v_payment_id,
            'checkout_session_id', v_checkout_session_id
          )
        );
      END IF;
    END IF;
  END IF;

  UPDATE public.webhook_events
  SET processing_status = 'processed',
      processed_at = v_now,
      error_message = NULL
  WHERE id = v_webhook_id;

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'event_id', p_event_id,
    'event_type', coalesce(nullif(btrim(p_event_type), ''), 'unknown'),
    'result', v_result
  );
EXCEPTION WHEN others THEN
  UPDATE public.webhook_events
  SET processing_status = 'failed',
      processed_at = now(),
      error_message = SQLERRM
  WHERE id = v_webhook_id;
  RAISE;
END;
$function$;
CREATE OR REPLACE FUNCTION public.refund_quota_balance(p_company_id uuid, p_kind text, p_qty integer)
 RETURNS TABLE(ok boolean, error text)
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- Validate kind
  IF p_kind NOT IN ('unit', 'sscc') THEN
    RETURN QUERY SELECT false, 'Invalid kind. Must be unit or sscc'::TEXT;
    RETURN;
  END IF;

  -- Refund to addon balance first (if it was consumed from there), otherwise to base balance
  IF p_kind = 'unit' THEN
    UPDATE companies
    SET add_on_unit_balance = add_on_unit_balance + p_qty
    WHERE id = p_company_id;
  ELSIF p_kind = 'sscc' THEN
    UPDATE companies
    SET add_on_sscc_balance = add_on_sscc_balance + p_qty
    WHERE id = p_company_id;
  END IF;

  RETURN QUERY SELECT true, NULL::TEXT;
END;
$function$;
SET check_function_bodies=on;
