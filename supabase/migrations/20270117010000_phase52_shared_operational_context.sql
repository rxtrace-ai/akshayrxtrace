BEGIN;
SET LOCAL lock_timeout = '5s';

-- These columns remain nullable so historical records keep their original shape.
-- INSERT triggers below attach context to new records without updating old rows.
ALTER TABLE public.labels_units
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.boxes
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.cartons
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.pallets
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.aggregation_sessions
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.aggregation_scan_events
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.shipment_pallets
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.traceability_events
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.print_manifest_events
  ADD COLUMN IF NOT EXISTS plant_id uuid,
  ADD COLUMN IF NOT EXISTS production_line_id uuid;

CREATE OR REPLACE FUNCTION public.phase52_assert_operational_scope(
  p_company_id uuid, p_plant_id uuid, p_production_line_id uuid
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_plant_company uuid; v_plant_status text; v_line_company uuid; v_line_plant uuid; v_line_active boolean;
BEGIN
  IF p_plant_id IS NULL AND p_production_line_id IS NULL THEN RETURN; END IF;
  IF p_plant_id IS NULL OR p_production_line_id IS NULL THEN
    RAISE EXCEPTION 'OPERATIONAL_CONTEXT_REQUIRES_PLANT_AND_LINE';
  END IF;
  SELECT company_id, status INTO v_plant_company, v_plant_status
    FROM public.plants WHERE id = p_plant_id;
  SELECT company_id, plant_id, is_active INTO v_line_company, v_line_plant, v_line_active
    FROM public.plant_production_lines WHERE id = p_production_line_id;
  IF v_plant_company IS DISTINCT FROM p_company_id OR v_line_company IS DISTINCT FROM p_company_id
     OR v_line_plant IS DISTINCT FROM p_plant_id THEN
    RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH';
  END IF;
  IF v_plant_status IS DISTINCT FROM 'active' OR v_line_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'OPERATIONAL_CONTEXT_INACTIVE';
  END IF;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_generation_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  IF NEW.generation_batch_id IS NOT NULL THEN
    SELECT company_id, plant_id, production_line_id INTO v_company_id, v_plant_id, v_line_id
      FROM public.code_generation_batches WHERE id = NEW.generation_batch_id;
    IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN
      RAISE EXCEPTION 'GENERATION_BATCH_COMPANY_MISMATCH';
    END IF;
    IF NEW.plant_id IS NOT NULL AND NEW.plant_id IS DISTINCT FROM v_plant_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
    IF NEW.production_line_id IS NOT NULL AND NEW.production_line_id IS DISTINCT FROM v_line_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
    NEW.plant_id := coalesce(NEW.plant_id, v_plant_id);
    NEW.production_line_id := coalesce(NEW.production_line_id, v_line_id);
  END IF;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_session_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  SELECT company_id, plant_id, production_line_id INTO v_company_id, v_plant_id, v_line_id
    FROM public.aggregation_sessions WHERE id = NEW.session_id;
  IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'AGGREGATION_SESSION_COMPANY_MISMATCH';
  END IF;
  IF NEW.plant_id IS NOT NULL AND NEW.plant_id IS DISTINCT FROM v_plant_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
  IF NEW.production_line_id IS NOT NULL AND NEW.production_line_id IS DISTINCT FROM v_line_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
  NEW.plant_id := v_plant_id;
  NEW.production_line_id := v_line_id;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_shipment_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  SELECT company_id, plant_id, production_line_id INTO v_company_id, v_plant_id, v_line_id
    FROM public.shipments WHERE id = NEW.shipment_id;
  IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'SHIPMENT_COMPANY_MISMATCH';
  END IF;
  IF NEW.plant_id IS NOT NULL AND NEW.plant_id IS DISTINCT FROM v_plant_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
  IF NEW.production_line_id IS NOT NULL AND NEW.production_line_id IS DISTINCT FROM v_line_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
  NEW.plant_id := v_plant_id;
  NEW.production_line_id := v_line_id;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_manifest_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  IF NEW.generation_batch_id IS NOT NULL THEN
    SELECT company_id, plant_id, production_line_id INTO v_company_id, v_plant_id, v_line_id
      FROM public.code_generation_batches WHERE id = NEW.generation_batch_id;
    IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN RAISE EXCEPTION 'GENERATION_BATCH_COMPANY_MISMATCH'; END IF;
    IF NEW.plant_id IS NOT NULL AND NEW.plant_id IS DISTINCT FROM v_plant_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
    IF NEW.production_line_id IS NOT NULL AND NEW.production_line_id IS DISTINCT FROM v_line_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
    NEW.plant_id := coalesce(NEW.plant_id, v_plant_id);
    NEW.production_line_id := coalesce(NEW.production_line_id, v_line_id);
  END IF;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_manifest_event_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  SELECT company_id, plant_id, production_line_id INTO v_company_id, v_plant_id, v_line_id
    FROM public.print_manifests WHERE id = NEW.manifest_id;
  IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN RAISE EXCEPTION 'PRINT_MANIFEST_COMPANY_MISMATCH'; END IF;
  NEW.plant_id := v_plant_id;
  NEW.production_line_id := v_line_id;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase52_inherit_trace_event_scope()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
DECLARE v_company_id uuid; v_plant_id uuid; v_line_id uuid;
BEGIN
  IF NEW.production_line_id IS NOT NULL AND NEW.plant_id IS NULL THEN
    SELECT company_id, plant_id INTO v_company_id, v_plant_id
      FROM public.plant_production_lines WHERE id = NEW.production_line_id;
    IF NOT FOUND OR v_company_id IS DISTINCT FROM NEW.company_id THEN RAISE EXCEPTION 'OPERATIONAL_CONTEXT_SCOPE_MISMATCH'; END IF;
    NEW.plant_id := v_plant_id;
  END IF;
  IF NEW.event_type = 'aggregation' AND NEW.production_line_id IS NULL THEN
    CASE NEW.payload->>'rxtrace:parentLevel'
      WHEN 'box' THEN
        SELECT coalesce(p.plant_id,b.plant_id), coalesce(p.production_line_id,b.production_line_id)
          INTO v_plant_id,v_line_id FROM public.boxes p LEFT JOIN public.code_generation_batches b ON b.id=p.generation_batch_id
          WHERE p.company_id=NEW.company_id AND p.sscc=NEW.payload->>'rxtrace:parentCode' LIMIT 1;
      WHEN 'carton' THEN
        SELECT coalesce(p.plant_id,b.plant_id), coalesce(p.production_line_id,b.production_line_id)
          INTO v_plant_id,v_line_id FROM public.cartons p LEFT JOIN public.code_generation_batches b ON b.id=p.generation_batch_id
          WHERE p.company_id=NEW.company_id AND p.sscc=NEW.payload->>'rxtrace:parentCode' LIMIT 1;
      WHEN 'pallet' THEN
        SELECT coalesce(p.plant_id,b.plant_id), coalesce(p.production_line_id,b.production_line_id)
          INTO v_plant_id,v_line_id FROM public.pallets p LEFT JOIN public.code_generation_batches b ON b.id=p.generation_batch_id
          WHERE p.company_id=NEW.company_id AND p.sscc=NEW.payload->>'rxtrace:parentCode' LIMIT 1;
      ELSE
        v_plant_id := NULL; v_line_id := NULL;
    END CASE;
    NEW.plant_id := coalesce(NEW.plant_id, v_plant_id);
    NEW.production_line_id := coalesce(NEW.production_line_id, v_line_id);
  END IF;
  IF NEW.plant_id IS NULL AND NEW.production_line_id IS NULL AND NEW.payload ? 'rxtrace:plantId' THEN
    NEW.plant_id := nullif(NEW.payload->>'rxtrace:plantId','')::uuid;
    NEW.production_line_id := nullif(NEW.payload->>'rxtrace:productionLineId','')::uuid;
  END IF;
  PERFORM public.phase52_assert_operational_scope(NEW.company_id, NEW.plant_id, NEW.production_line_id);
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS phase52_labels_units_scope ON public.labels_units;
CREATE TRIGGER phase52_labels_units_scope BEFORE INSERT ON public.labels_units FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_generation_scope();
DROP TRIGGER IF EXISTS phase52_boxes_scope ON public.boxes;
CREATE TRIGGER phase52_boxes_scope BEFORE INSERT ON public.boxes FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_generation_scope();
DROP TRIGGER IF EXISTS phase52_cartons_scope ON public.cartons;
CREATE TRIGGER phase52_cartons_scope BEFORE INSERT ON public.cartons FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_generation_scope();
DROP TRIGGER IF EXISTS phase52_pallets_scope ON public.pallets;
CREATE TRIGGER phase52_pallets_scope BEFORE INSERT ON public.pallets FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_generation_scope();
DROP TRIGGER IF EXISTS phase52_aggregation_scan_scope ON public.aggregation_scan_events;
CREATE TRIGGER phase52_aggregation_scan_scope BEFORE INSERT ON public.aggregation_scan_events FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_session_scope();
DROP TRIGGER IF EXISTS phase52_shipment_pallet_scope ON public.shipment_pallets;
CREATE TRIGGER phase52_shipment_pallet_scope BEFORE INSERT ON public.shipment_pallets FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_shipment_scope();
DROP TRIGGER IF EXISTS phase52_print_manifest_scope ON public.print_manifests;
CREATE TRIGGER phase52_print_manifest_scope BEFORE INSERT ON public.print_manifests FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_manifest_scope();
DROP TRIGGER IF EXISTS phase52_print_manifest_event_scope ON public.print_manifest_events;
CREATE TRIGGER phase52_print_manifest_event_scope BEFORE INSERT ON public.print_manifest_events FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_manifest_event_scope();
DROP TRIGGER IF EXISTS phase52_traceability_event_scope ON public.traceability_events;
CREATE TRIGGER phase52_traceability_event_scope BEFORE INSERT ON public.traceability_events FOR EACH ROW EXECUTE FUNCTION public.phase52_inherit_trace_event_scope();

DO $function$
DECLARE table_name text; constraint_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['labels_units','boxes','cartons','pallets','aggregation_sessions','aggregation_scan_events','shipments','shipment_pallets','traceability_events','print_manifests','print_manifest_events'] LOOP
    constraint_name := 'phase52_' || table_name || '_plant_scope_fk';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I',table_name)::regclass AND conname = constraint_name) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id)',table_name,constraint_name);
    END IF;
    constraint_name := 'phase52_' || table_name || '_line_scope_fk';
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = format('public.%I',table_name)::regclass AND conname = constraint_name) THEN
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY(company_id,plant_id,production_line_id) REFERENCES public.plant_production_lines(company_id,plant_id,id) ON DELETE SET NULL (production_line_id)',table_name,constraint_name);
    END IF;
  END LOOP;
END
$function$;

CREATE INDEX IF NOT EXISTS phase52_generation_batches_operational_scope_idx
  ON public.code_generation_batches(company_id,plant_id,production_line_id,created_at DESC);
CREATE INDEX IF NOT EXISTS phase52_aggregation_sessions_operational_scope_idx
  ON public.aggregation_sessions(company_id,plant_id,production_line_id,created_at DESC);
CREATE INDEX IF NOT EXISTS phase52_shipments_operational_scope_idx
  ON public.shipments(company_id,plant_id,production_line_id,created_at DESC);
CREATE INDEX IF NOT EXISTS phase52_print_manifests_operational_scope_idx
  ON public.print_manifests(company_id,plant_id,production_line_id,created_at DESC);

COMMIT;
