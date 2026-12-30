BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.phase61_line_agent_pairing_codes (
  code_hash text PRIMARY KEY CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid NOT NULL,
  production_line_id uuid NOT NULL,
  created_by uuid NOT NULL,
  agent_name text NOT NULL CHECK (length(btrim(agent_name)) BETWEEN 1 AND 120),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id, plant_id) REFERENCES public.plants(company_id, id) ON DELETE CASCADE,
  FOREIGN KEY(company_id, plant_id, production_line_id) REFERENCES public.plant_production_lines(company_id, plant_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS phase61_pairing_scope_expiry_idx
  ON public.phase61_line_agent_pairing_codes(company_id, plant_id, production_line_id, expires_at)
  WHERE redeemed_at IS NULL;

CREATE TABLE IF NOT EXISTS public.phase61_line_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid NOT NULL,
  production_line_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  installation_id text NOT NULL CHECK (length(btrim(installation_id)) BETWEEN 1 AND 160),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  health_status text NOT NULL DEFAULT 'unknown' CHECK (health_status IN ('online','offline','degraded','unknown')),
  agent_version text,
  last_seen_at timestamptz,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, id),
  FOREIGN KEY(company_id, plant_id) REFERENCES public.plants(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id, plant_id, production_line_id) REFERENCES public.plant_production_lines(company_id, plant_id, id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS phase61_agent_installation_scope_key
  ON public.phase61_line_agents(company_id, installation_id);
CREATE INDEX IF NOT EXISTS phase61_agent_scope_status_idx
  ON public.phase61_line_agents(company_id, plant_id, production_line_id, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS public.phase61_line_agent_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  agent_device_id text NOT NULL CHECK (length(btrim(agent_device_id)) BETWEEN 1 AND 160),
  category text NOT NULL CHECK (category IN ('printer','scanner','plc','sensor','encoder','rejector','hmi','gateway')),
  manufacturer text,
  model text,
  connection_type text NOT NULL,
  firmware text,
  supported_formats text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('online','offline','ready','busy','error','model_protocol_required','unknown')),
  last_seen_at timestamptz,
  error_code text,
  friendly_error text,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(agent_id, agent_device_id),
  FOREIGN KEY(company_id, agent_id) REFERENCES public.phase61_line_agents(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS phase61_device_scope_idx
  ON public.phase61_line_agent_devices(company_id, agent_id, category, status, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS public.phase61_line_agent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  plant_id uuid NOT NULL,
  production_line_id uuid NOT NULL,
  agent_id uuid NOT NULL,
  agent_event_id text NOT NULL CHECK (length(btrim(agent_event_id)) BETWEEN 1 AND 160),
  event_type text NOT NULL CHECK (event_type IN (
    'agent.status','device.discovered','device.status','print.queued','print.sent','print.printed','print.failed',
    'scan.received','scan.verified','reject.triggered','aggregation.event','plc.input','plc.output'
  )),
  device_id text,
  request_id text,
  occurred_at timestamptz NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(agent_id, agent_event_id),
  FOREIGN KEY(company_id, agent_id) REFERENCES public.phase61_line_agents(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id, plant_id, production_line_id) REFERENCES public.plant_production_lines(company_id, plant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS phase61_events_scope_time_idx
  ON public.phase61_line_agent_events(company_id, plant_id, production_line_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS phase61_events_type_time_idx
  ON public.phase61_line_agent_events(company_id, event_type, occurred_at DESC);

ALTER TABLE public.print_printer_profiles
  ADD COLUMN IF NOT EXISTS protocol text,
  ADD COLUMN IF NOT EXISTS device_id text,
  ADD COLUMN IF NOT EXISTS windows_queue_name text,
  ADD COLUMN IF NOT EXISTS usb_identifier text;
ALTER TABLE public.print_printer_profiles DROP CONSTRAINT IF EXISTS print_printer_profiles_printer_type_check;
ALTER TABLE public.print_printer_profiles ADD CONSTRAINT print_printer_profiles_printer_type_check
  CHECK (printer_type IN ('windows','network','industrial','manual','cij','tij','label','print_and_apply'));
CREATE INDEX IF NOT EXISTS phase61_printer_device_idx
  ON public.print_printer_profiles(company_id, plant_id, production_line_id, device_id)
  WHERE device_id IS NOT NULL;

ALTER TABLE public.phase61_line_agent_pairing_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phase61_line_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phase61_line_agent_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.phase61_line_agent_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.phase61_line_agent_pairing_codes, public.phase61_line_agents, public.phase61_line_agent_devices, public.phase61_line_agent_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.phase61_line_agent_pairing_codes TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.phase61_line_agents TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.phase61_line_agent_devices TO service_role;
GRANT SELECT, INSERT ON public.phase61_line_agent_events TO service_role;

CREATE OR REPLACE FUNCTION public.phase61_prevent_event_mutation()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
AS $function$
BEGIN
  RAISE EXCEPTION 'LINE_AGENT_EVENTS_ARE_APPEND_ONLY' USING ERRCODE = '55000';
END
$function$;
DROP TRIGGER IF EXISTS phase61_line_agent_events_append_only ON public.phase61_line_agent_events;
CREATE TRIGGER phase61_line_agent_events_append_only BEFORE UPDATE OR DELETE ON public.phase61_line_agent_events
FOR EACH ROW EXECUTE FUNCTION public.phase61_prevent_event_mutation();

CREATE OR REPLACE FUNCTION public.phase61_redeem_line_agent_pairing(
  p_code_hash text, p_name text, p_installation_id text, p_token_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE pairing public.phase61_line_agent_pairing_codes%ROWTYPE; new_agent public.phase61_line_agents%ROWTYPE;
BEGIN
  IF p_code_hash !~ '^[a-f0-9]{64}$' OR p_token_hash !~ '^[a-f0-9]{64}$'
    OR nullif(btrim(p_name),'') IS NULL OR length(p_name)>120
    OR nullif(btrim(p_installation_id),'') IS NULL OR length(p_installation_id)>160 THEN
    RAISE EXCEPTION 'INVALID_PAIRING_REQUEST';
  END IF;
  SELECT * INTO pairing FROM public.phase61_line_agent_pairing_codes
    WHERE code_hash=p_code_hash AND redeemed_at IS NULL AND expires_at>now() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAIRING_CODE_INVALID_OR_EXPIRED'; END IF;
  IF EXISTS(SELECT 1 FROM public.phase61_line_agents WHERE company_id=pairing.company_id AND installation_id=p_installation_id AND status='active') THEN
    RAISE EXCEPTION 'AGENT_INSTALLATION_ALREADY_PAIRED';
  END IF;
  INSERT INTO public.phase61_line_agents(company_id,plant_id,production_line_id,name,installation_id,token_hash,created_by)
    VALUES(pairing.company_id,pairing.plant_id,pairing.production_line_id,btrim(p_name),btrim(p_installation_id),p_token_hash,pairing.created_by)
    RETURNING * INTO new_agent;
  UPDATE public.phase61_line_agent_pairing_codes SET redeemed_at=now() WHERE code_hash=p_code_hash;
  RETURN jsonb_build_object('agent_id',new_agent.id,'company_id',new_agent.company_id,'plant_id',new_agent.plant_id,
    'production_line_id',new_agent.production_line_id,'name',new_agent.name,'status',new_agent.status);
END
$function$;
REVOKE ALL ON FUNCTION public.phase61_redeem_line_agent_pairing(text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase61_redeem_line_agent_pairing(text,text,text,text) TO service_role;

CREATE OR REPLACE FUNCTION public.phase61_ingest_line_agent_events(p_agent_id uuid, p_events jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE agent public.phase61_line_agents%ROWTYPE; item jsonb; event_uuid uuid; accepted jsonb := '[]'::jsonb;
  event_id text; event_type text; event_time timestamptz; device_id text; request_id text; event_status text;
  payload jsonb; device_category text; device_status text; duplicate_matches boolean;
BEGIN
  SELECT * INTO agent FROM public.phase61_line_agents WHERE id=p_agent_id AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LINE_AGENT_UNAVAILABLE'; END IF;
  IF p_events IS NULL OR jsonb_typeof(p_events) <> 'array' THEN RAISE EXCEPTION 'INVALID_LINE_AGENT_EVENT_BATCH'; END IF;
  IF jsonb_array_length(p_events)>100 THEN RAISE EXCEPTION 'INVALID_LINE_AGENT_EVENT_BATCH'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(p_events) LOOP
    event_id := nullif(btrim(item->>'event_id'),'');
    event_type := nullif(btrim(item->>'event_type'),'');
    event_time := coalesce(nullif(item->>'occurred_at','')::timestamptz, now());
    device_id := nullif(btrim(item->>'device_id'),'');
    request_id := nullif(btrim(item->>'request_id'),'');
    payload := coalesce(item->'payload','{}'::jsonb);
    IF event_id IS NULL OR length(event_id)>160 OR event_type IS NULL OR event_type NOT IN (
      'agent.status','device.discovered','device.status','print.queued','print.sent','print.printed','print.failed',
      'scan.received','scan.verified','reject.triggered','aggregation.event','plc.input','plc.output'
    ) OR octet_length(payload::text)>32768 THEN RAISE EXCEPTION 'INVALID_LINE_AGENT_EVENT'; END IF;
    INSERT INTO public.phase61_line_agent_events(company_id,plant_id,production_line_id,agent_id,agent_event_id,event_type,device_id,request_id,occurred_at,payload)
      VALUES(agent.company_id,agent.plant_id,agent.production_line_id,agent.id,event_id,event_type,device_id,request_id,event_time,payload)
      ON CONFLICT(agent_id,agent_event_id) DO NOTHING RETURNING id INTO event_uuid;
    IF event_uuid IS NULL THEN
      SELECT EXISTS(
        SELECT 1 FROM public.phase61_line_agent_events stored
        WHERE stored.agent_id=agent.id AND stored.agent_event_id=event_id
          AND stored.event_type=event_type AND stored.device_id IS NOT DISTINCT FROM device_id
          AND stored.request_id IS NOT DISTINCT FROM request_id AND stored.occurred_at=event_time AND stored.payload=payload
      ) INTO duplicate_matches;
      IF NOT duplicate_matches THEN RAISE EXCEPTION 'LINE_AGENT_EVENT_IDEMPOTENCY_CONFLICT'; END IF;
    END IF;
    IF event_uuid IS NOT NULL THEN
      event_status := CASE WHEN event_type='print.failed' OR lower(coalesce(payload->>'status','')) IN ('failed','error','rejected') THEN 'failed' ELSE 'success' END;
      INSERT INTO public.phase44_audit_events(company_id,actor,actor_role,action,status,integration_system,plant_id,production_line_id,
        resource_type,resource_id,request_id,new_state,metadata,device_metadata,search_text)
      VALUES(agent.company_id,'local_line_agent:'||agent.name,'local_line_agent',event_type,event_status,'local_line_agent',agent.plant_id,
        agent.production_line_id,coalesce(payload->>'resource_type',split_part(event_type,'.',1)),coalesce(payload->>'resource_id',device_id),
        request_id,NULL,payload,jsonb_build_object('agent_id',agent.id,'device_id',device_id),
        left(concat_ws(' ',event_type,device_id,request_id,payload->>'message'),1024));
      IF event_type IN ('device.discovered','device.status') AND device_id IS NOT NULL THEN
        device_category := coalesce(payload->>'category','gateway');
        IF device_category NOT IN ('printer','scanner','plc','sensor','encoder','rejector','hmi','gateway') THEN device_category := 'gateway'; END IF;
        device_status := coalesce(payload->>'status','unknown');
        IF device_status NOT IN ('online','offline','ready','busy','error','model_protocol_required','unknown') THEN device_status := 'unknown'; END IF;
        INSERT INTO public.phase61_line_agent_devices(company_id,agent_id,agent_device_id,category,manufacturer,model,connection_type,firmware,
          supported_formats,status,last_seen_at,error_code,friendly_error,details)
        VALUES(agent.company_id,agent.id,device_id,device_category,left(payload->>'manufacturer',120),left(payload->>'model',160),
          left(coalesce(payload->>'connection_type','unknown'),80),left(payload->>'firmware',120),
          CASE WHEN jsonb_typeof(payload->'supported_formats')='array'
            THEN ARRAY(SELECT jsonb_array_elements_text(payload->'supported_formats')) ELSE ARRAY[]::text[] END,device_status,now(),
          left(payload->>'error_code',120),left(payload->>'friendly_error',500),payload)
        ON CONFLICT(agent_id,agent_device_id) DO UPDATE SET category=excluded.category,manufacturer=excluded.manufacturer,model=excluded.model,
          connection_type=excluded.connection_type,firmware=excluded.firmware,supported_formats=excluded.supported_formats,status=excluded.status,
          last_seen_at=excluded.last_seen_at,error_code=excluded.error_code,friendly_error=excluded.friendly_error,details=excluded.details,updated_at=now();
      END IF;
    END IF;
    accepted := accepted || jsonb_build_array(event_id);
    event_uuid := NULL;
  END LOOP;
  UPDATE public.phase61_line_agents SET health_status='online',last_seen_at=now(),updated_at=now(),
    agent_version=coalesce(nullif((SELECT event_item->'payload'->>'agent_version' FROM jsonb_array_elements(p_events) AS uploaded(event_item) LIMIT 1),''),agent_version)
    WHERE id=agent.id;
  RETURN jsonb_build_object('accepted_event_ids',accepted,'accepted_count',jsonb_array_length(accepted));
END
$function$;
REVOKE ALL ON FUNCTION public.phase61_ingest_line_agent_events(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase61_ingest_line_agent_events(uuid,jsonb) TO service_role;

COMMIT;
