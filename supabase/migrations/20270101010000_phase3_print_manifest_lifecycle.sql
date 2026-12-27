BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS request_id text,
  ADD COLUMN IF NOT EXISTS template_key text,
  ADD COLUMN IF NOT EXISTS exported_at timestamptz;
ALTER TABLE public.print_manifests ADD CONSTRAINT phase3_print_manifest_tenant_id UNIQUE(company_id,id);

ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_status_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_status_check
  CHECK (status IN ('prepared','downloaded','sent_to_printer','completed','failed','generated','printed','reprinted','damaged','rejected'));
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_format_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_format_check
  CHECK (format IN ('pdf','png','zpl','epl','csv','txt'));
CREATE UNIQUE INDEX IF NOT EXISTS phase3_print_manifests_company_request_key
  ON public.print_manifests(company_id,request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.print_manifest_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  manifest_id uuid NOT NULL,
  status text NOT NULL CHECK(status IN ('printed','damaged','rejected')),
  request_id text NOT NULL,
  actor_id uuid NOT NULL,
  reason text,
  event_time timestamptz NOT NULL,
  UNIQUE(company_id,request_id),
  FOREIGN KEY(company_id,manifest_id) REFERENCES public.print_manifests(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS print_manifest_events_manifest_time_idx ON public.print_manifest_events(company_id,manifest_id,event_time);
ALTER TABLE public.print_manifest_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.print_manifest_events FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON TABLE public.print_manifest_events TO service_role;

CREATE OR REPLACE FUNCTION public.phase3_transition_print_manifest(
  p_company_id uuid,p_manifest_id uuid,p_status text,p_request_id text,p_actor_id uuid,p_reason text,p_event_time timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public
AS $function$
DECLARE m public.print_manifests%ROWTYPE; e public.print_manifest_events%ROWTYPE; event_id uuid;
BEGIN
  IF p_status NOT IN ('printed','damaged','rejected') OR nullif(btrim(p_request_id),'') IS NULL OR p_actor_id IS NULL OR p_event_time IS NULL
    OR (p_status IN ('damaged','rejected') AND nullif(btrim(p_reason),'') IS NULL) THEN RAISE EXCEPTION 'INVALID_PRINT_TRANSITION'; END IF;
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
  SELECT * INTO e FROM public.print_manifest_events WHERE company_id=p_company_id AND request_id=p_request_id;
  IF FOUND THEN
    IF e.manifest_id<>p_manifest_id OR e.status<>p_status OR e.reason IS DISTINCT FROM p_reason THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    RETURN jsonb_build_object('duplicate',true,'status',m.status,'event_id',e.id);
  END IF;
  IF p_status='printed' AND m.status NOT IN ('generated','downloaded','prepared') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  IF p_status IN ('damaged','rejected') AND m.status NOT IN ('generated','downloaded','prepared','printed') THEN RAISE EXCEPTION 'INVALID_PRINT_STATE'; END IF;
  UPDATE public.print_manifests SET status=p_status,updated_at=p_event_time WHERE company_id=p_company_id AND id=p_manifest_id;
  INSERT INTO public.print_manifest_events(company_id,manifest_id,status,request_id,actor_id,reason,event_time)
  VALUES(p_company_id,p_manifest_id,p_status,p_request_id,p_actor_id,nullif(btrim(p_reason),''),p_event_time) RETURNING id INTO event_id;
  RETURN jsonb_build_object('duplicate',false,'status',p_status,'event_id',event_id);
END
$function$;
REVOKE ALL ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase3_transition_print_manifest(uuid,uuid,text,text,uuid,text,timestamptz) TO service_role;

COMMIT;
