-- Keep revoked invitations as audit history, while permitting a fresh invite
-- for the same company/email and keeping pending assignments inactive.
DROP INDEX IF EXISTS public.seat_invitations_company_email_unique;
CREATE UNIQUE INDEX IF NOT EXISTS seat_invitations_company_pending_email_unique
  ON public.seat_invitations (company_id, lower(trim(email)))
  WHERE status = 'pending';

-- Active and pending seats remain unique per tenant and normalized email.
CREATE UNIQUE INDEX IF NOT EXISTS seats_company_active_pending_email_unique
  ON public.seats (company_id, normalized_email)
  WHERE status IN ('active', 'pending');

ALTER TABLE public.seat_plant_assignments DROP CONSTRAINT IF EXISTS seat_plant_assignments_status_check;
ALTER TABLE public.seat_plant_assignments ADD CONSTRAINT seat_plant_assignments_status_check
  CHECK (status IN ('pending', 'active', 'deactivated'));
ALTER TABLE public.seat_line_assignments DROP CONSTRAINT IF EXISTS seat_line_assignments_status_check;
ALTER TABLE public.seat_line_assignments ADD CONSTRAINT seat_line_assignments_status_check
  CHECK (status IN ('pending', 'active', 'deactivated'));

CREATE OR REPLACE FUNCTION public.create_seat_invitation_atomic(
  p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_role text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role text := lower(trim(coalesce(p_role, 'operator')));
  v_company public.companies%ROWTYPE;
  v_seat public.seats%ROWTYPE;
  v_snapshot jsonb;
  v_invitation_id uuid;
  v_token text := gen_random_uuid()::text;
  v_expires_at timestamptz := now() + interval '7 days';
  v_alloc int := 0;
  v_count int := 0;
BEGIN
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'INVALID_EMAIL'; END IF;
  IF v_role NOT IN ('admin','company_admin','plant_manager','line_supervisor','operator','viewer','auditor') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;

  SELECT * INTO v_company FROM public.companies WHERE id = p_company_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;
  IF v_company.user_id IS DISTINCT FROM p_invited_by AND NOT EXISTS (
    SELECT 1 FROM public.seats s WHERE s.company_id=p_company_id AND s.user_id=p_invited_by
      AND s.status='active' AND coalesce(s.active,false) AND s.role IN ('admin','company_admin')
  ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;

  IF coalesce(cardinality(p_plant_ids),0) > 0 AND (
    SELECT count(*) FROM public.plants p WHERE p.company_id=p_company_id AND p.status='active' AND p.id=ANY(p_plant_ids)
  ) <> cardinality(p_plant_ids) THEN RAISE EXCEPTION 'INVALID_PLANT_SELECTION'; END IF;

  IF EXISTS (SELECT 1 FROM public.seats s WHERE s.company_id=p_company_id AND s.normalized_email=v_email AND s.status IN ('active','pending')) THEN
    RAISE EXCEPTION 'SEAT_ALREADY_EXISTS';
  END IF;
  v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
  v_alloc := coalesce((v_snapshot #>> '{limits,seat}')::int,0);
  SELECT count(*) INTO v_count FROM public.seats s WHERE s.company_id=p_company_id AND s.status IN ('active','pending');
  IF coalesce(v_snapshot->>'state','NO_ACTIVE_SUBSCRIPTION') IN ('NO_ACTIVE_SUBSCRIPTION','TRIAL_CANCELLED','TRIAL_EXPIRED') OR v_count >= v_alloc THEN
    RAISE EXCEPTION 'SEAT_QUOTA_EXCEEDED';
  END IF;

  INSERT INTO public.seats(company_id,user_id,email,full_name,role,active,status,invited_at,created_at,updated_at)
  VALUES(p_company_id,NULL,v_email,NULL,v_role,false,'pending',now(),now(),now()) RETURNING * INTO v_seat;
  INSERT INTO public.seat_plant_assignments(company_id,seat_id,plant_id,status)
    SELECT p_company_id,v_seat.id,p_id,'pending' FROM unnest(coalesce(p_plant_ids,'{}'::uuid[])) p_id;
  INSERT INTO public.seat_invitations(seat_id,company_id,email,role,token_hash,sent_to_email,status,expires_at,created_at,created_by)
  VALUES(v_seat.id,p_company_id,v_email,v_role,encode(digest(v_token,'sha256'),'hex'),v_email,'pending',v_expires_at,now(),p_invited_by)
  RETURNING id INTO v_invitation_id;
  RETURN jsonb_build_object('success',true,'seat',to_jsonb(v_seat),'invitation_id',v_invitation_id,'token',v_token,
    'invite_url','/invite/accept?token='||v_token,'expires_at',v_expires_at);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'SEAT_ALREADY_EXISTS';
END;
$$;

CREATE OR REPLACE FUNCTION public.resend_seat_invitation_atomic(
  p_company_id uuid, p_actor_user_id uuid, p_invitation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_invite public.seat_invitations%ROWTYPE;
  v_token text := gen_random_uuid()::text;
  v_new_id uuid;
  v_expires_at timestamptz := now() + interval '7 days';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id=p_company_id AND c.deleted_at IS NULL AND
    (c.user_id=p_actor_user_id OR EXISTS (SELECT 1 FROM public.seats s WHERE s.company_id=c.id AND s.user_id=p_actor_user_id AND s.status='active' AND coalesce(s.active,false) AND s.role IN ('admin','company_admin')))) THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  SELECT i.* INTO v_invite FROM public.seat_invitations i JOIN public.seats s ON s.id=i.seat_id
    WHERE i.id=p_invitation_id AND i.company_id=p_company_id AND i.status='pending' AND s.status='pending' FOR UPDATE OF i,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_NOT_PENDING'; END IF;
  UPDATE public.seat_invitations SET status='revoked' WHERE id=v_invite.id;
  INSERT INTO public.seat_invitations(seat_id,company_id,email,role,token_hash,sent_to_email,status,expires_at,created_at,created_by)
  VALUES(v_invite.seat_id,p_company_id,lower(trim(v_invite.email)),v_invite.role,encode(digest(v_token,'sha256'),'hex'),lower(trim(v_invite.email)),'pending',v_expires_at,now(),p_actor_user_id)
  RETURNING id INTO v_new_id;
  UPDATE public.seats SET email=lower(trim(v_invite.email)),updated_at=now() WHERE id=v_invite.seat_id;
  RETURN jsonb_build_object('success',true,'invitation_id',v_new_id,'email',lower(trim(v_invite.email)),
    'token',v_token,'invite_url','/invite/accept?token='||v_token,'expires_at',v_expires_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.deactivate_seat_atomic(p_company_id uuid,p_actor_user_id uuid,p_seat_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_seat public.seats%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id=p_company_id AND c.deleted_at IS NULL AND
    (c.user_id=p_actor_user_id OR EXISTS (SELECT 1 FROM public.seats s WHERE s.company_id=c.id AND s.user_id=p_actor_user_id AND s.status='active' AND coalesce(s.active,false) AND s.role IN ('admin','company_admin')))) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  SELECT * INTO v_seat FROM public.seats WHERE id=p_seat_id AND company_id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_NOT_FOUND'; END IF;
  IF v_seat.user_id=p_actor_user_id THEN RAISE EXCEPTION 'OWNER_SEAT_CANNOT_BE_DEACTIVATED'; END IF;
  UPDATE public.seats SET status='deactivated',active=false,user_id=NULL,updated_at=now() WHERE id=p_seat_id RETURNING * INTO v_seat;
  UPDATE public.seat_plant_assignments SET status='deactivated',updated_at=now() WHERE company_id=p_company_id AND seat_id=p_seat_id AND status IN ('pending','active');
  UPDATE public.seat_line_assignments SET status='deactivated',updated_at=now() WHERE company_id=p_company_id AND seat_id=p_seat_id AND status IN ('pending','active');
  UPDATE public.seat_invitations SET status='revoked' WHERE company_id=p_company_id AND seat_id=p_seat_id AND status='pending';
  RETURN jsonb_build_object('success',true,'seat',to_jsonb(v_seat));
END;
$$;

CREATE OR REPLACE FUNCTION public.accept_seat_invitation(p_token_hash text,p_user_id uuid,p_email text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_invite public.seat_invitations%ROWTYPE; v_seat public.seats%ROWTYPE; v_email text := lower(trim(coalesce(p_email,'')));
BEGIN
  IF v_email='' THEN RAISE EXCEPTION 'INVALID_EMAIL'; END IF;
  SELECT * INTO v_invite FROM public.seat_invitations WHERE token_hash=p_token_hash FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_NOT_FOUND'; END IF;
  IF v_invite.status='revoked' THEN RAISE EXCEPTION 'INVITATION_REVOKED'; END IF;
  IF v_invite.status<>'pending' OR v_invite.consumed_at IS NOT NULL THEN RAISE EXCEPTION 'INVITATION_ALREADY_USED'; END IF;
  IF now()>v_invite.expires_at THEN UPDATE public.seat_invitations SET status='expired' WHERE id=v_invite.id; RAISE EXCEPTION 'INVITATION_EXPIRED'; END IF;
  IF lower(trim(v_invite.email))<>v_email THEN RAISE EXCEPTION 'INVITATION_EMAIL_MISMATCH'; END IF;
  SELECT * INTO v_seat FROM public.seats WHERE id=v_invite.seat_id AND company_id=v_invite.company_id FOR UPDATE;
  IF NOT FOUND OR v_seat.status<>'pending' OR coalesce(v_seat.active,false) THEN RAISE EXCEPTION 'INVITATION_REVOKED'; END IF;
  IF EXISTS(SELECT 1 FROM public.seats s WHERE s.company_id=v_invite.company_id AND s.user_id=p_user_id AND s.status='active' AND coalesce(s.active,false) AND s.id<>v_seat.id) THEN RAISE EXCEPTION 'USER_ALREADY_MEMBER'; END IF;
  UPDATE public.seats SET user_id=p_user_id,status='active',active=true,activated_at=now(),updated_at=now() WHERE id=v_seat.id RETURNING * INTO v_seat;
  UPDATE public.seat_invitations SET status='accepted',consumed_at=now() WHERE id=v_invite.id;
  UPDATE public.seat_plant_assignments SET status='active',updated_at=now() WHERE seat_id=v_seat.id AND company_id=v_invite.company_id AND status='pending';
  UPDATE public.seat_line_assignments SET status='active',updated_at=now() WHERE seat_id=v_seat.id AND company_id=v_invite.company_id AND status='pending';
  RETURN jsonb_build_object('success',true,'seat',to_jsonb(v_seat),'invitation_id',v_invite.id);
END;
$$;

REVOKE ALL ON FUNCTION public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resend_seat_invitation_atomic(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deactivate_seat_atomic(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accept_seat_invitation(text,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text) TO service_role;
GRANT EXECUTE ON FUNCTION public.resend_seat_invitation_atomic(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_seat_atomic(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.accept_seat_invitation(text,uuid,text) TO service_role;
