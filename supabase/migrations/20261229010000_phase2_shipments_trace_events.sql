BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.shipments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid,
  shipment_number text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  destination_name text NOT NULL,
  destination_gln text,
  country_code text,
  profile_key text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','dispatched','received','cancelled')),
  created_by uuid NOT NULL,
  dispatched_at timestamptz,
  received_at timestamptz,
  received_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, shipment_number),
  UNIQUE (company_id, request_id),
  FOREIGN KEY (company_id, plant_id) REFERENCES public.plants(company_id, id) ON DELETE SET NULL (plant_id)
);

CREATE TABLE IF NOT EXISTS public.shipment_pallets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  shipment_id uuid NOT NULL,
  pallet_id uuid NOT NULL REFERENCES public.pallets(id) ON DELETE RESTRICT,
  added_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  UNIQUE (company_id, shipment_id, pallet_id),
  FOREIGN KEY (company_id, shipment_id) REFERENCES public.shipments(company_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS shipment_pallets_company_shipment_idx
  ON public.shipment_pallets(company_id, shipment_id);
CREATE UNIQUE INDEX IF NOT EXISTS shipment_pallets_company_active_pallet_key
  ON public.shipment_pallets(company_id, pallet_id) WHERE released_at IS NULL;

CREATE TABLE IF NOT EXISTS public.traceability_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  shipment_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('commissioning','packing','aggregation','shipping','receiving','decommissioning')),
  event_time timestamptz NOT NULL,
  business_step text NOT NULL,
  disposition text NOT NULL,
  request_id text NOT NULL,
  correlation_id text,
  country_code text,
  profile_key text,
  payload jsonb NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, event_type, request_id),
  FOREIGN KEY (company_id, shipment_id) REFERENCES public.shipments(company_id, id) ON DELETE SET NULL (shipment_id)
);
CREATE INDEX IF NOT EXISTS traceability_events_company_time_idx
  ON public.traceability_events(company_id, event_time DESC);
CREATE INDEX IF NOT EXISTS traceability_events_company_correlation_idx
  ON public.traceability_events(company_id, correlation_id)
  WHERE correlation_id IS NOT NULL;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['shipments','shipment_pallets','traceability_events'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', table_name);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.transition_shipment_with_event(
  p_company_id uuid,
  p_shipment_id uuid,
  p_transition text,
  p_request_id text,
  p_event_payload jsonb,
  p_actor_id uuid,
  p_event_time timestamptz
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  shipment_row public.shipments%ROWTYPE;
  event_type_value text;
  next_status text;
  existing_event public.traceability_events%ROWTYPE;
BEGIN
  IF p_transition IS NULL OR p_transition NOT IN ('dispatch','receive')
     OR length(trim(coalesce(p_request_id, ''))) = 0
     OR p_event_time IS NULL OR p_event_payload IS NULL OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'Invalid shipment transition request' USING ERRCODE = '22023';
  END IF;
  event_type_value := CASE p_transition WHEN 'dispatch' THEN 'shipping' ELSE 'receiving' END;
  next_status := CASE p_transition WHEN 'dispatch' THEN 'dispatched' ELSE 'received' END;

  SELECT * INTO shipment_row FROM public.shipments
  WHERE id = p_shipment_id AND company_id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shipment not found' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO existing_event FROM public.traceability_events
  WHERE company_id = p_company_id AND event_type = event_type_value AND request_id = p_request_id;
  IF FOUND THEN
    IF existing_event.shipment_id <> p_shipment_id THEN
      RAISE EXCEPTION 'Request ID belongs to a different shipment' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('shipment_id', p_shipment_id, 'status', shipment_row.status, 'duplicate', true, 'event_id', existing_event.id);
  END IF;

  IF (p_transition = 'dispatch' AND shipment_row.status <> 'draft')
     OR (p_transition = 'receive' AND shipment_row.status <> 'dispatched') THEN
    RAISE EXCEPTION 'Shipment is not in a valid state for this transition' USING ERRCODE = '55000';
  END IF;

  UPDATE public.shipments
  SET status = next_status,
      dispatched_at = CASE WHEN p_transition = 'dispatch' THEN p_event_time ELSE dispatched_at END,
      received_at = CASE WHEN p_transition = 'receive' THEN p_event_time ELSE received_at END,
      received_by = CASE WHEN p_transition = 'receive' THEN p_actor_id ELSE received_by END,
      updated_at = p_event_time
  WHERE id = p_shipment_id AND company_id = p_company_id;

  INSERT INTO public.traceability_events(
    company_id, shipment_id, event_type, event_time, business_step, disposition,
    request_id, correlation_id, country_code, profile_key, payload, created_by
  ) VALUES (
    p_company_id, p_shipment_id, event_type_value, p_event_time,
    CASE WHEN p_transition = 'dispatch' THEN 'urn:epcglobal:cbv:bizstep:shipping' ELSE 'urn:epcglobal:cbv:bizstep:receiving' END,
    CASE WHEN p_transition = 'dispatch' THEN 'urn:epcglobal:cbv:disp:in_transit' ELSE 'urn:epcglobal:cbv:disp:in_progress' END,
    p_request_id, p_request_id, shipment_row.country_code, shipment_row.profile_key, p_event_payload, p_actor_id
  ) RETURNING * INTO existing_event;

  IF p_transition = 'receive' THEN
    UPDATE public.shipment_pallets SET released_at = p_event_time
    WHERE company_id = p_company_id AND shipment_id = p_shipment_id AND released_at IS NULL;
  END IF;

  RETURN jsonb_build_object('shipment_id', p_shipment_id, 'status', next_status, 'duplicate', false, 'event_id', existing_event.id);
END;
$$;

REVOKE ALL ON FUNCTION public.transition_shipment_with_event(uuid, uuid, text, text, jsonb, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_shipment_with_event(uuid, uuid, text, text, jsonb, uuid, timestamptz) TO service_role;

COMMIT;
