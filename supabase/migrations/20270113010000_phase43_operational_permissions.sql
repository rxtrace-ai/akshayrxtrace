BEGIN;
SET LOCAL lock_timeout = '5s';

-- A handset can be used for operations only after an administrator assigns it
-- to one active plant and one active line in that plant.
ALTER TABLE public.handsets
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.label_dispositions
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.code_generation_batches
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.handsets'::regclass AND conname='handsets_plant_tenant') THEN
    ALTER TABLE public.handsets ADD CONSTRAINT handsets_plant_tenant
      FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.handsets'::regclass AND conname='handsets_line_tenant') THEN
    ALTER TABLE public.handsets ADD CONSTRAINT handsets_line_tenant
      FOREIGN KEY(production_line_id) REFERENCES public.plant_production_lines(id) ON DELETE SET NULL (production_line_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.label_dispositions'::regclass AND conname='label_dispositions_plant_tenant') THEN
    ALTER TABLE public.label_dispositions ADD CONSTRAINT label_dispositions_plant_tenant
      FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.label_dispositions'::regclass AND conname='label_dispositions_line_tenant') THEN
    ALTER TABLE public.label_dispositions ADD CONSTRAINT label_dispositions_line_tenant
      FOREIGN KEY(production_line_id) REFERENCES public.plant_production_lines(id) ON DELETE SET NULL (production_line_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.code_generation_batches'::regclass AND conname='code_generation_batches_plant_tenant') THEN
    ALTER TABLE public.code_generation_batches ADD CONSTRAINT code_generation_batches_plant_tenant
      FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.code_generation_batches'::regclass AND conname='code_generation_batches_line_tenant') THEN
    ALTER TABLE public.code_generation_batches ADD CONSTRAINT code_generation_batches_line_tenant
      FOREIGN KEY(production_line_id) REFERENCES public.plant_production_lines(id) ON DELETE SET NULL (production_line_id);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.validate_handset_operational_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE v_line_company uuid; v_line_plant uuid;
BEGIN
  IF NEW.plant_id IS NULL AND NEW.production_line_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.plant_id IS NULL OR NEW.production_line_id IS NULL THEN RAISE EXCEPTION 'HANDSET_SCOPE_REQUIRES_PLANT_AND_LINE'; END IF;
  SELECT company_id, plant_id INTO v_line_company, v_line_plant
  FROM public.plant_production_lines WHERE id=NEW.production_line_id AND is_active=true;
  IF v_line_company IS DISTINCT FROM NEW.company_id OR v_line_plant IS DISTINCT FROM NEW.plant_id THEN
    RAISE EXCEPTION 'HANDSET_SCOPE_TENANT_OR_PLANT_MISMATCH';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.plants WHERE id=NEW.plant_id AND company_id=NEW.company_id AND status='active') THEN
    RAISE EXCEPTION 'HANDSET_SCOPE_PLANT_INACTIVE';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS handsets_operational_scope_guard ON public.handsets;
CREATE TRIGGER handsets_operational_scope_guard
BEFORE INSERT OR UPDATE OF company_id,plant_id,production_line_id ON public.handsets
FOR EACH ROW EXECUTE FUNCTION public.validate_handset_operational_scope();

-- Extend plant activation to delegated Plant Managers while keeping quota,
-- tenant, freeze, and audit handling inside the existing atomic operation.
DO $$
DECLARE source text;
BEGIN
  source := pg_get_functiondef('public.activate_plant_atomic(uuid,uuid,text,text,text,text)'::regprocedure);
  IF position('IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN' IN source)=0
     OR position('RETURNING * INTO v_inserted;' IN source)=0 THEN
    RAISE EXCEPTION 'ACTIVATE_PLANT_ATOMIC_SOURCE_CHANGED';
  END IF;
  source := replace(source,
    'IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN',
    'IF v_company.user_id IS DISTINCT FROM p_actor_user_id AND NOT EXISTS (SELECT 1 FROM public.seats actor_seat WHERE actor_seat.company_id=p_company_id AND actor_seat.user_id=p_actor_user_id AND actor_seat.status=''active'' AND coalesce(actor_seat.active,false)=true AND actor_seat.role IN (''admin'',''company_admin'',''plant_manager'')) THEN');
  source := replace(source,
    'RETURNING * INTO v_inserted;',
    'RETURNING * INTO v_inserted;' || chr(10) || '  INSERT INTO public.seat_plant_assignments(company_id,seat_id,plant_id,status) SELECT p_company_id,actor_seat.id,v_inserted.id,''active'' FROM public.seats actor_seat WHERE actor_seat.company_id=p_company_id AND actor_seat.user_id=p_actor_user_id AND actor_seat.status=''active'' AND coalesce(actor_seat.active,false)=true AND actor_seat.role=''plant_manager'';');
  EXECUTE source;
END $$;

CREATE OR REPLACE FUNCTION public.deactivate_seat_atomic(
  p_company_id uuid, p_actor_user_id uuid, p_seat_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_company record;
  v_actor_role text;
  v_seat public.seats%ROWTYPE;
BEGIN
  SELECT c.id,c.user_id,c.deleted_at INTO v_company
    FROM public.companies c WHERE c.id=p_company_id FOR UPDATE;
  IF NOT FOUND OR v_company.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;

  SELECT * INTO v_seat FROM public.seats s WHERE s.id=p_seat_id AND s.company_id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SEAT_NOT_FOUND'; END IF;
  IF v_seat.user_id=p_actor_user_id THEN RAISE EXCEPTION 'OWNER_SEAT_CANNOT_BE_DEACTIVATED'; END IF;

  IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN
    SELECT s.role INTO v_actor_role FROM public.seats s
      WHERE s.company_id=p_company_id AND s.user_id=p_actor_user_id AND s.status='active' AND coalesce(s.active,false)=true;
    IF v_actor_role IN ('admin','company_admin') THEN
      NULL;
    ELSIF v_actor_role='plant_manager' AND v_seat.role IN ('operator','line_supervisor') THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.seat_plant_assignments manager_assignment
        JOIN public.seats manager_seat ON manager_seat.id=manager_assignment.seat_id
        JOIN public.seat_plant_assignments target_assignment
          ON target_assignment.company_id=manager_assignment.company_id
         AND target_assignment.plant_id=manager_assignment.plant_id
        WHERE manager_assignment.company_id=p_company_id AND manager_seat.user_id=p_actor_user_id
          AND manager_seat.status='active' AND coalesce(manager_seat.active,false)=true
          AND manager_seat.role='plant_manager' AND manager_assignment.status='active'
          AND target_assignment.seat_id=v_seat.id AND target_assignment.status='active'
      ) OR EXISTS (
        SELECT 1 FROM public.seat_plant_assignments target_assignment
        WHERE target_assignment.company_id=p_company_id AND target_assignment.seat_id=v_seat.id AND target_assignment.status='active'
          AND NOT EXISTS (
            SELECT 1 FROM public.seat_plant_assignments manager_assignment
            JOIN public.seats manager_seat ON manager_seat.id=manager_assignment.seat_id
            WHERE manager_assignment.company_id=p_company_id AND manager_seat.user_id=p_actor_user_id
              AND manager_seat.status='active' AND coalesce(manager_seat.active,false)=true
              AND manager_seat.role='plant_manager' AND manager_assignment.status='active'
              AND manager_assignment.plant_id=target_assignment.plant_id
          )
      ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ELSE
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
  END IF;

  UPDATE public.seats SET status='inactive',active=false,user_id=NULL,updated_at=now()
    WHERE id=p_seat_id AND company_id=p_company_id RETURNING * INTO v_seat;
  UPDATE public.seat_plant_assignments SET status='deactivated',updated_at=now()
    WHERE company_id=p_company_id AND seat_id=p_seat_id AND status IN ('pending','active');
  UPDATE public.seat_line_assignments SET status='deactivated',updated_at=now()
    WHERE company_id=p_company_id AND seat_id=p_seat_id AND status IN ('pending','active');
  UPDATE public.seat_invitations SET status='revoked'
    WHERE company_id=p_company_id AND seat_id=p_seat_id AND status='pending';
  INSERT INTO public.audit_logs(action,company_id,actor,status,metadata,created_at)
    VALUES('SEAT_DEACTIVATED',p_company_id,p_actor_user_id::text,'success',jsonb_build_object('seat_id',p_seat_id),now());
  RETURN jsonb_build_object('success',true,'seat',to_jsonb(v_seat));
END;
$$;

REVOKE ALL ON FUNCTION public.deactivate_seat_atomic(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_seat_atomic(uuid,uuid,uuid) TO service_role;

-- Invitation creation remains transactional. Company Admins can assign any
-- role; Plant Managers can invite Operators and Line Supervisors only into
-- active plants assigned to the inviting manager.
CREATE OR REPLACE FUNCTION public.create_seat_invitation_atomic(
  p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_line_ids uuid[], p_role text, p_full_name text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_email text := lower(trim(coalesce(p_email, '')));
  v_role text := lower(trim(coalesce(p_role, 'operator')));
  v_company public.companies%ROWTYPE;
  v_actor_role text;
  v_seat public.seats%ROWTYPE;
  v_snapshot jsonb;
  v_invitation_id uuid;
  v_token text := gen_random_uuid()::text;
  v_expires_at timestamptz := now() + interval '7 days';
  v_alloc int := 0;
  v_count int := 0;
  v_name text := nullif(trim(coalesce(p_full_name,'')), '');
BEGIN
  IF v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'INVALID_EMAIL'; END IF;
  IF length(coalesce(v_name,'')) > 120 THEN RAISE EXCEPTION 'INVALID_FULL_NAME'; END IF;
  IF v_role NOT IN ('admin','company_admin','plant_manager','line_supervisor','operator','viewer','auditor') THEN RAISE EXCEPTION 'INVALID_ROLE'; END IF;
  SELECT * INTO v_company FROM public.companies WHERE id=p_company_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;

  IF v_company.user_id IS DISTINCT FROM p_invited_by THEN
    SELECT role INTO v_actor_role FROM public.seats
      WHERE company_id=p_company_id AND user_id=p_invited_by AND status='active' AND coalesce(active,false)=true
      FOR SHARE;
    IF v_actor_role IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    IF v_actor_role IN ('admin','company_admin') THEN
      NULL;
    ELSIF v_actor_role='plant_manager' THEN
      IF v_role NOT IN ('operator','line_supervisor') OR coalesce(cardinality(p_plant_ids),0)=0 THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
      IF EXISTS (
        SELECT 1 FROM unnest(p_plant_ids) selected(plant_id)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.plants p
          JOIN public.seat_plant_assignments a ON a.company_id=p.company_id AND a.plant_id=p.id
          JOIN public.seats actor ON actor.id=a.seat_id
          WHERE p.id=selected.plant_id AND p.company_id=p_company_id AND p.status='active'
            AND actor.company_id=p_company_id AND actor.user_id=p_invited_by AND a.status='active'
        )
      ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ELSE
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
  END IF;
  IF v_role IN ('admin','company_admin') AND v_company.user_id IS DISTINCT FROM p_invited_by AND coalesce(v_actor_role,'') NOT IN ('admin','company_admin') THEN
    RAISE EXCEPTION 'FORBIDDEN';
  END IF;
  IF coalesce(cardinality(p_plant_ids),0)>0 AND (
    SELECT count(*) FROM public.plants p WHERE p.company_id=p_company_id AND p.status='active' AND p.id=ANY(p_plant_ids)
  ) <> cardinality(p_plant_ids) THEN RAISE EXCEPTION 'INVALID_PLANT_SELECTION'; END IF;
  IF coalesce(cardinality(p_line_ids),0)>0 AND (
    SELECT count(*) FROM public.plant_production_lines l
    WHERE l.company_id=p_company_id AND l.is_active=true AND l.id=ANY(p_line_ids) AND l.plant_id=ANY(coalesce(p_plant_ids,'{}'::uuid[]))
  ) <> cardinality(p_line_ids) THEN RAISE EXCEPTION 'INVALID_LINE_SELECTION'; END IF;
  IF coalesce(cardinality(p_line_ids),0) <> (SELECT count(DISTINCT line_id) FROM unnest(coalesce(p_line_ids,'{}'::uuid[])) AS selected(line_id)) THEN
    RAISE EXCEPTION 'INVALID_LINE_SELECTION';
  END IF;
  IF EXISTS (SELECT 1 FROM public.seats s WHERE s.company_id=p_company_id AND s.normalized_email=v_email AND s.status IN ('active','pending')) THEN RAISE EXCEPTION 'SEAT_ALREADY_EXISTS'; END IF;
  v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
  v_alloc := coalesce((v_snapshot #>> '{limits,seat}')::int,0);
  SELECT count(*) INTO v_count FROM public.seats s WHERE s.company_id=p_company_id AND s.status IN ('active','pending');
  IF coalesce(v_snapshot->>'state','NO_ACTIVE_SUBSCRIPTION') IN ('NO_ACTIVE_SUBSCRIPTION','TRIAL_CANCELLED','TRIAL_EXPIRED') OR v_count>=v_alloc THEN RAISE EXCEPTION 'SEAT_QUOTA_EXCEEDED'; END IF;

  INSERT INTO public.seats(company_id,user_id,email,full_name,role,active,status,invited_at,created_at,updated_at)
  VALUES(p_company_id,NULL,v_email,v_name,v_role,false,'pending',now(),now(),now()) RETURNING * INTO v_seat;
  INSERT INTO public.seat_plant_assignments(company_id,seat_id,plant_id,status)
    SELECT p_company_id,v_seat.id,p_id,'pending' FROM unnest(coalesce(p_plant_ids,'{}'::uuid[])) p_id;
  INSERT INTO public.seat_line_assignments(company_id,seat_id,plant_id,production_line_id,status)
    SELECT p_company_id,v_seat.id,l.plant_id,l.id,'pending'
    FROM public.plant_production_lines l WHERE l.company_id=p_company_id AND l.id=ANY(coalesce(p_line_ids,'{}'::uuid[]));
  INSERT INTO public.seat_invitations(seat_id,company_id,email,role,token_hash,sent_to_email,status,expires_at,created_at,created_by)
  VALUES(v_seat.id,p_company_id,v_email,v_role,encode(digest(v_token,'sha256'),'hex'),v_email,'pending',v_expires_at,now(),p_invited_by)
  RETURNING id INTO v_invitation_id;
  RETURN jsonb_build_object('success',true,'seat',to_jsonb(v_seat),'invitation_id',v_invitation_id,'token',v_token,
    'invite_url','/invite/accept?token='||v_token,'expires_at',v_expires_at);
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'SEAT_ALREADY_EXISTS';
END;
$$;

DROP FUNCTION IF EXISTS public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text);
REVOKE ALL ON FUNCTION public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],uuid[],text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],uuid[],text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.resend_seat_invitation_atomic(
  p_company_id uuid, p_actor_user_id uuid, p_invitation_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions
AS $$
DECLARE
  v_company_user_id uuid;
  v_actor_role text;
  v_invite public.seat_invitations%ROWTYPE;
  v_seat public.seats%ROWTYPE;
  v_token text := gen_random_uuid()::text;
  v_new_id uuid;
  v_expires_at timestamptz := now() + interval '7 days';
BEGIN
  SELECT user_id INTO v_company_user_id FROM public.companies WHERE id=p_company_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;
  IF v_company_user_id IS DISTINCT FROM p_actor_user_id THEN
    SELECT role INTO v_actor_role FROM public.seats WHERE company_id=p_company_id AND user_id=p_actor_user_id
      AND status='active' AND coalesce(active,false)=true FOR SHARE;
    IF v_actor_role IS NULL OR v_actor_role NOT IN ('admin','company_admin','plant_manager') THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  SELECT i.* INTO v_invite FROM public.seat_invitations i JOIN public.seats s ON s.id=i.seat_id
    WHERE i.id=p_invitation_id AND i.company_id=p_company_id AND i.status='pending' AND s.status='pending' FOR UPDATE OF i,s;
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_NOT_PENDING'; END IF;
  SELECT * INTO v_seat FROM public.seats WHERE id=v_invite.seat_id AND company_id=p_company_id;
  IF v_actor_role='plant_manager' THEN
    IF v_seat.role NOT IN ('operator','line_supervisor') OR NOT EXISTS (
      SELECT 1 FROM public.seat_plant_assignments target_assignment
      JOIN public.plants p ON p.id=target_assignment.plant_id AND p.company_id=target_assignment.company_id AND p.status='active'
      WHERE target_assignment.company_id=p_company_id AND target_assignment.seat_id=v_seat.id AND target_assignment.status='pending'
    ) OR EXISTS (
      SELECT 1 FROM public.seat_plant_assignments target_assignment
      JOIN public.plants p ON p.id=target_assignment.plant_id AND p.company_id=target_assignment.company_id AND p.status='active'
      WHERE target_assignment.company_id=p_company_id AND target_assignment.seat_id=v_seat.id AND target_assignment.status='pending'
        AND NOT EXISTS (
          SELECT 1 FROM public.seat_plant_assignments manager_assignment JOIN public.seats manager_seat ON manager_seat.id=manager_assignment.seat_id
          WHERE manager_assignment.company_id=p_company_id AND manager_seat.user_id=p_actor_user_id AND manager_seat.role='plant_manager'
            AND manager_seat.status='active' AND coalesce(manager_seat.active,false)=true AND manager_assignment.status='active'
            AND manager_assignment.plant_id=target_assignment.plant_id
        )
    ) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
  END IF;
  UPDATE public.seat_invitations SET status='revoked' WHERE id=v_invite.id;
  INSERT INTO public.seat_invitations(seat_id,company_id,email,role,token_hash,sent_to_email,status,expires_at,created_at,created_by)
  VALUES(v_invite.seat_id,p_company_id,lower(trim(v_invite.email)),v_invite.role,encode(digest(v_token,'sha256'),'hex'),lower(trim(v_invite.email)),'pending',v_expires_at,now(),p_actor_user_id)
  RETURNING id INTO v_new_id;
  UPDATE public.seats SET email=lower(trim(v_invite.email)),updated_at=now() WHERE id=v_invite.seat_id;
  INSERT INTO public.audit_logs(action,company_id,actor,status,metadata,created_at)
    VALUES('SEAT_INVITATION_RESENT',p_company_id,p_actor_user_id::text,'success',jsonb_build_object('seat_id',v_invite.seat_id,'invitation_id',v_new_id),now());
  RETURN jsonb_build_object('success',true,'invitation_id',v_new_id,'email',lower(trim(v_invite.email)),
    'token',v_token,'invite_url','/invite/accept?token='||v_token,'expires_at',v_expires_at);
END;
$$;
REVOKE ALL ON FUNCTION public.resend_seat_invitation_atomic(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resend_seat_invitation_atomic(uuid,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.reactivate_plant_atomic(
  p_company_id uuid, p_actor_user_id uuid, p_plant_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_company record;
  v_actor_role text;
  v_plant public.plants%ROWTYPE;
  v_entitlement record;
BEGIN
  SELECT c.id,c.user_id,c.deleted_at,coalesce(c.is_frozen,false) AS is_frozen INTO v_company
    FROM public.companies c WHERE c.id=p_company_id FOR UPDATE;
  IF NOT FOUND OR v_company.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;
  SELECT * INTO v_plant FROM public.plants WHERE company_id=p_company_id AND id=p_plant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PLANT_NOT_FOUND'; END IF;
  IF v_company.is_frozen THEN RAISE EXCEPTION 'COMPANY_FROZEN'; END IF;
  IF v_company.user_id IS DISTINCT FROM p_actor_user_id THEN
    SELECT role INTO v_actor_role FROM public.seats WHERE company_id=p_company_id AND user_id=p_actor_user_id
      AND status='active' AND coalesce(active,false)=true FOR SHARE;
    IF v_actor_role='plant_manager' THEN
      IF NOT EXISTS (SELECT 1 FROM public.seat_plant_assignments a JOIN public.seats s ON s.id=a.seat_id
        WHERE a.company_id=p_company_id AND a.plant_id=p_plant_id AND a.status='active'
          AND s.user_id=p_actor_user_id AND s.role='plant_manager' AND s.status='active' AND coalesce(s.active,false)=true) THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
    ELSIF v_actor_role IS NULL OR v_actor_role NOT IN ('admin','company_admin') THEN
      RAISE EXCEPTION 'FORBIDDEN';
    END IF;
  END IF;
  IF v_plant.status='active' THEN RETURN jsonb_build_object('success',true,'plant',to_jsonb(v_plant),'already_active',true); END IF;
  PERFORM 1 FROM public.plants WHERE company_id=p_company_id AND status='active' FOR UPDATE;
  SELECT * INTO v_entitlement FROM public.get_plant_entitlement(p_company_id,now());
  IF v_entitlement.blocked THEN
    IF v_entitlement.reason='trial_expired' THEN RAISE EXCEPTION 'TRIAL_EXPIRED'; END IF;
    RAISE EXCEPTION 'PLANT_QUOTA_EXCEEDED';
  END IF;
  UPDATE public.plants SET status='active',activated_at=now(),updated_at=now()
    WHERE company_id=p_company_id AND id=p_plant_id RETURNING * INTO v_plant;
  INSERT INTO public.audit_logs(action,company_id,actor,status,metadata,created_at)
    VALUES('PLANT_ACTIVATED',p_company_id,p_actor_user_id::text,'success',jsonb_build_object('plant_id',p_plant_id,'reactivated',true),now());
  RETURN jsonb_build_object('success',true,'plant',to_jsonb(v_plant));
END;
$$;
REVOKE ALL ON FUNCTION public.reactivate_plant_atomic(uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reactivate_plant_atomic(uuid,uuid,uuid) TO service_role;

COMMIT;
