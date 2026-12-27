BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.print_printer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid,
  production_line text NOT NULL,
  printer_name text NOT NULL,
  brand text,
  model text,
  printer_type text NOT NULL CHECK (printer_type IN ('windows','network','industrial','manual')),
  connection_type text NOT NULL CHECK (connection_type IN ('windows','ethernet','usb','rs232')),
  local_identifier text,
  ip_address text,
  port integer,
  baud_rate integer,
  supported_formats text[] NOT NULL DEFAULT '{}',
  default_template text NOT NULL DEFAULT 'standard-unit',
  is_active boolean NOT NULL DEFAULT true,
  last_connection_status text NOT NULL DEFAULT 'unknown' CHECK (last_connection_status IN ('unknown','connected','failed','offline')),
  last_connection_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  CHECK (baud_rate IS NULL OR baud_rate IN (1200,2400,4800,9600,19200,38400,57600,115200)),
  FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id)
);
CREATE INDEX IF NOT EXISTS print_printer_profiles_scope_idx
  ON public.print_printer_profiles(company_id,plant_id,production_line,printer_name);
ALTER TABLE public.print_printer_profiles ADD CONSTRAINT print_printer_profiles_company_id_unique UNIQUE(company_id,id);
ALTER TABLE public.print_printer_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.print_printer_profiles FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON TABLE public.print_printer_profiles TO service_role;

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS gtin_snapshot text,
  ADD COLUMN IF NOT EXISTS label_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS printer_profile_id uuid,
  ADD COLUMN IF NOT EXISTS production_line text,
  ADD COLUMN IF NOT EXISTS device_label text;
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_format_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_format_check
  CHECK(format IN ('pdf','png','jpg','zpl','epl','csv','txt'));
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_printer_profile_tenant;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_printer_profile_tenant
  FOREIGN KEY(company_id,printer_profile_id) REFERENCES public.print_printer_profiles(company_id,id) ON DELETE SET NULL (printer_profile_id);

ALTER TABLE public.print_manifest_events DROP CONSTRAINT IF EXISTS print_manifest_events_status_check;
ALTER TABLE public.print_manifest_events ADD CONSTRAINT print_manifest_events_status_check
  CHECK(status IN ('sent_to_printer','printed','damaged','rejected','failed'));

CREATE OR REPLACE FUNCTION public.phase3_transition_print_manifest(
  p_company_id uuid,p_manifest_id uuid,p_status text,p_request_id text,p_actor_id uuid,p_reason text,p_event_time timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public
AS $function$
DECLARE m public.print_manifests%ROWTYPE; e public.print_manifest_events%ROWTYPE; event_id uuid;
BEGIN
  IF p_status NOT IN ('sent_to_printer','printed','damaged','rejected','failed') OR nullif(btrim(p_request_id),'') IS NULL OR p_actor_id IS NULL OR p_event_time IS NULL
    OR (p_status IN ('damaged','rejected','failed') AND nullif(btrim(p_reason),'') IS NULL) THEN RAISE EXCEPTION 'INVALID_PRINT_TRANSITION'; END IF;
  PERFORM 1 FROM public.companies WHERE id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_MANIFEST_NOT_FOUND'; END IF;
  SELECT * INTO e FROM public.print_manifest_events WHERE company_id=p_company_id AND request_id=p_request_id;
  IF FOUND THEN
    IF e.manifest_id<>p_manifest_id OR e.status<>p_status OR e.reason IS DISTINCT FROM p_reason THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    SELECT * INTO m FROM public.print_manifests WHERE company_id=p_company_id AND id=p_manifest_id;
    RETURN jsonb_build_object('duplicate',true,'status',m.status,'event_id',e.id);
  END IF;
  SELECT * INTO m FROM public.print_manifests WHERE company_id=p_company_id AND id=p_manifest_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRINT_MANIFEST_NOT_FOUND'; END IF;
  IF p_status='sent_to_printer' AND m.status NOT IN ('generated','reprinted','failed') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status='printed' AND m.status NOT IN ('generated','reprinted','sent_to_printer') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status IN ('damaged','rejected') AND m.status NOT IN ('generated','reprinted','sent_to_printer','printed') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status='failed' AND m.status NOT IN ('generated','reprinted','sent_to_printer') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  UPDATE public.print_manifests SET status=p_status,updated_at=p_event_time WHERE company_id=p_company_id AND id=p_manifest_id;
  INSERT INTO public.print_manifest_events(company_id,manifest_id,status,request_id,actor_id,reason,event_time)
  VALUES(p_company_id,p_manifest_id,p_status,p_request_id,p_actor_id,nullif(btrim(p_reason),''),p_event_time) RETURNING id INTO event_id;
  RETURN jsonb_build_object('duplicate',false,'status',p_status,'event_id',event_id);
END
$function$;
REVOKE ALL ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) TO service_role;

COMMIT;
