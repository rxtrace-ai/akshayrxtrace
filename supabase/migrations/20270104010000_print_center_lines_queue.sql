BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.plant_production_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  plant_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id, plant_id, id),
  UNIQUE(company_id, plant_id, name),
  FOREIGN KEY(company_id, plant_id) REFERENCES public.plants(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS plant_production_lines_scope_idx ON public.plant_production_lines(company_id, plant_id, is_active);
ALTER TABLE public.plant_production_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.plant_production_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.plant_production_lines TO service_role;

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS sku_name_snapshot text,
  ADD COLUMN IF NOT EXISTS expiry_snapshot date,
  ADD COLUMN IF NOT EXISTS identifier_references jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS printer_model text,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_line_tenant;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_line_tenant
  FOREIGN KEY(company_id, plant_id, production_line_id)
  REFERENCES public.plant_production_lines(company_id, plant_id, id);
ALTER TABLE public.print_printer_profiles ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.print_printer_profiles DROP CONSTRAINT IF EXISTS print_profiles_line_tenant;
ALTER TABLE public.print_printer_profiles ADD CONSTRAINT print_profiles_line_tenant
  FOREIGN KEY(company_id, plant_id, production_line_id)
  REFERENCES public.plant_production_lines(company_id, plant_id, id);

ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_status_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_status_check
  CHECK (status IN ('prepared','downloaded','sent_to_printer','completed','failed','generated','printed','reprinted','damaged','rejected','queued'));
ALTER TABLE public.print_manifest_events DROP CONSTRAINT IF EXISTS print_manifest_events_status_check;
ALTER TABLE public.print_manifest_events ADD CONSTRAINT print_manifest_events_status_check
  CHECK (status IN ('queued','sent_to_printer','printed','damaged','rejected','failed'));

CREATE OR REPLACE FUNCTION public.phase3_transition_print_manifest(
  p_company_id uuid,p_manifest_id uuid,p_status text,p_request_id text,p_actor_id uuid,p_reason text,p_event_time timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public
AS $function$
DECLARE m public.print_manifests%ROWTYPE; e public.print_manifest_events%ROWTYPE; event_id uuid;
BEGIN
  IF p_status NOT IN ('queued','sent_to_printer','printed','damaged','rejected','failed') OR nullif(btrim(p_request_id),'') IS NULL OR p_actor_id IS NULL OR p_event_time IS NULL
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
  IF p_status='queued' AND m.status NOT IN ('generated','reprinted','failed') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status='sent_to_printer' AND m.status NOT IN ('generated','reprinted','failed','queued') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status='printed' AND m.status NOT IN ('generated','reprinted','sent_to_printer','queued') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status IN ('damaged','rejected') AND m.status NOT IN ('generated','reprinted','sent_to_printer','printed','queued') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status='failed' AND m.status NOT IN ('generated','reprinted','sent_to_printer','queued') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  UPDATE public.print_manifests SET status=p_status,updated_at=p_event_time WHERE company_id=p_company_id AND id=p_manifest_id;
  INSERT INTO public.print_manifest_events(company_id,manifest_id,status,request_id,actor_id,reason,event_time)
  VALUES(p_company_id,p_manifest_id,p_status,p_request_id,p_actor_id,nullif(btrim(p_reason),''),p_event_time) RETURNING id INTO event_id;
  RETURN jsonb_build_object('duplicate',false,'status',p_status,'event_id',event_id);
END
$function$;
REVOKE ALL ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) TO service_role;

COMMIT;
