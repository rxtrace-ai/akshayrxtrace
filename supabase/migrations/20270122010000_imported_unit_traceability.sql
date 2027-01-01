BEGIN;
SET LOCAL lock_timeout = '5s';

-- Imported serials use the established generation-batch path for Print Center,
-- line authorization, aggregation and shipment traceability. Their origin is
-- explicit so they remain distinguishable from labels minted by RxTrace.
ALTER TABLE public.erp_import_sessions
  ADD CONSTRAINT erp_import_sessions_company_id_unique UNIQUE (company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS unit_sku_master_company_id_unique
  ON public.unit_sku_master(company_id, id);

ALTER TABLE public.code_generation_batches
  ADD COLUMN IF NOT EXISTS batch_kind text NOT NULL DEFAULT 'generated',
  ADD COLUMN IF NOT EXISTS import_session_id uuid;
ALTER TABLE public.code_generation_batches DROP CONSTRAINT IF EXISTS code_generation_batches_batch_kind_check;
ALTER TABLE public.code_generation_batches ADD CONSTRAINT code_generation_batches_batch_kind_check
  CHECK (batch_kind IN ('generated','imported'));
ALTER TABLE public.code_generation_batches DROP CONSTRAINT IF EXISTS code_generation_batches_import_session_company_fk;
ALTER TABLE public.code_generation_batches ADD CONSTRAINT code_generation_batches_import_session_company_fk
  FOREIGN KEY (company_id, import_session_id) REFERENCES public.erp_import_sessions(company_id, id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS code_generation_batches_company_id_unique ON public.code_generation_batches(company_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS code_generation_batches_company_import_session_request_unique
  ON public.code_generation_batches(company_id, import_session_id, request_id)
  WHERE batch_kind = 'imported' AND import_session_id IS NOT NULL;

ALTER TABLE public.labels_units
  ADD COLUMN IF NOT EXISTS import_session_id uuid;
ALTER TABLE public.labels_units DROP CONSTRAINT IF EXISTS labels_units_import_session_company_fk;
ALTER TABLE public.labels_units ADD CONSTRAINT labels_units_import_session_company_fk
  FOREIGN KEY (company_id, import_session_id) REFERENCES public.erp_import_sessions(company_id, id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS labels_units_company_id_unique ON public.labels_units(company_id, id);
ALTER TABLE public.print_manifests ADD COLUMN IF NOT EXISTS reprint_reason text;

-- Evaluate parent fields only for the table that owns them. The previous
-- shipment guard combined table checks with NEW.pallet_id/NEW.carton_id in
-- boolean expressions, which can evaluate a nonexistent record field for an
-- unaggregated unit label (the normal state of an accepted ERP import).
CREATE OR REPLACE FUNCTION public.prevent_shipped_packaging_mutation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE
  old_company_id uuid;
  new_company_id uuid;
  old_pallet_id uuid;
  new_pallet_id uuid;
  hierarchy_changed boolean := true;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'pallets' THEN RETURN NEW;
    ELSIF TG_TABLE_NAME = 'cartons' THEN
      IF NEW.pallet_id IS NULL THEN RETURN NEW; END IF;
    ELSIF TG_TABLE_NAME = 'boxes' THEN
      IF NEW.carton_id IS NULL AND NEW.pallet_id IS NULL THEN RETURN NEW; END IF;
    ELSIF TG_TABLE_NAME = 'labels_units' THEN
      IF NEW.box_id IS NULL THEN RETURN NEW; END IF;
    END IF;
  END IF;

  IF TG_OP <> 'INSERT' THEN old_company_id := OLD.company_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_company_id := NEW.company_id; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'pallets' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id;
    ELSIF TG_TABLE_NAME = 'cartons' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.pallet_id IS DISTINCT FROM OLD.pallet_id;
    ELSIF TG_TABLE_NAME = 'boxes' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.carton_id IS DISTINCT FROM OLD.carton_id OR NEW.pallet_id IS DISTINCT FROM OLD.pallet_id;
    ELSIF TG_TABLE_NAME = 'labels_units' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.box_id IS DISTINCT FROM OLD.box_id;
    END IF;
  END IF;

  PERFORM c.id FROM public.companies AS c
  WHERE c.id = ANY (ARRAY[old_company_id,new_company_id]) ORDER BY c.id FOR UPDATE;
  IF NOT hierarchy_changed THEN RETURN NEW; END IF;

  IF TG_TABLE_NAME = 'pallets' THEN
    IF TG_OP <> 'INSERT' THEN old_pallet_id := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN new_pallet_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'cartons' THEN
    IF TG_OP <> 'INSERT' THEN old_pallet_id := OLD.pallet_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_pallet_id := NEW.pallet_id; END IF;
  ELSIF TG_TABLE_NAME = 'boxes' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT coalesce(c.pallet_id, OLD.pallet_id) INTO old_pallet_id
      FROM (SELECT 1) AS one_row LEFT JOIN public.cartons AS c ON c.company_id = OLD.company_id AND c.id = OLD.carton_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, NEW.pallet_id) INTO new_pallet_id
      FROM (SELECT 1) AS one_row LEFT JOIN public.cartons AS c ON c.company_id = NEW.company_id AND c.id = NEW.carton_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'labels_units' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO old_pallet_id
      FROM public.boxes AS b LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = OLD.company_id AND b.id = OLD.box_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO new_pallet_id
      FROM public.boxes AS b LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = NEW.company_id AND b.id = NEW.box_id;
    END IF;
  END IF;

  IF (old_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp WHERE sp.company_id = old_company_id AND sp.pallet_id = old_pallet_id AND sp.released_at IS NULL
      )) OR (new_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp WHERE sp.company_id = new_company_id AND sp.pallet_id = new_pallet_id AND sp.released_at IS NULL
      )) THEN
    RAISE EXCEPTION 'SHIPMENT_CONTENT_LOCKED' USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.prevent_shipped_packaging_mutation() FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.erp_import_session_labels (
  company_id uuid NOT NULL,
  import_session_id uuid NOT NULL,
  label_unit_id uuid NOT NULL,
  generation_batch_id uuid NOT NULL,
  unit_sku_master_id uuid NOT NULL,
  plant_id uuid NOT NULL,
  production_line_id uuid NOT NULL,
  gtin text NOT NULL,
  batch text NOT NULL,
  mfd date NOT NULL,
  expiry date NOT NULL,
  mrp numeric(10,2) NOT NULL,
  serial text NOT NULL,
  payload text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, import_session_id, label_unit_id),
  UNIQUE (company_id, label_unit_id),
  FOREIGN KEY (company_id, import_session_id) REFERENCES public.erp_import_sessions(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, label_unit_id) REFERENCES public.labels_units(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, generation_batch_id) REFERENCES public.code_generation_batches(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, unit_sku_master_id) REFERENCES public.unit_sku_master(company_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id, plant_id, production_line_id) REFERENCES public.plant_production_lines(company_id, plant_id, id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS erp_import_session_labels_session_idx
  ON public.erp_import_session_labels(company_id, import_session_id, accepted_at, label_unit_id);
ALTER TABLE public.erp_import_session_labels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_import_session_labels FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.erp_import_session_labels TO service_role;

CREATE OR REPLACE FUNCTION public.phase_import_record_accepted_unit_label()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_session public.erp_import_sessions%ROWTYPE;
  v_generation public.code_generation_batches%ROWTYPE;
  v_master public.unit_sku_master%ROWTYPE;
BEGIN
  IF NEW.import_session_id IS NULL THEN RETURN NEW; END IF;
  IF NEW.generation_batch_id IS NULL OR NEW.unit_sku_master_id IS NULL THEN
    RAISE EXCEPTION 'IMPORTED_UNIT_REQUIRES_BATCH_AND_SKU_MASTER';
  END IF;
  SELECT * INTO v_session FROM public.erp_import_sessions
    WHERE company_id = NEW.company_id AND id = NEW.import_session_id AND import_type = 'unit';
  IF NOT FOUND THEN RAISE EXCEPTION 'IMPORTED_UNIT_SESSION_MISMATCH'; END IF;
  SELECT * INTO v_generation FROM public.code_generation_batches
    WHERE company_id = NEW.company_id AND id = NEW.generation_batch_id;
  IF NOT FOUND OR v_generation.batch_kind <> 'imported' OR v_generation.generation_family <> 'UNIT'
     OR v_generation.import_session_id IS DISTINCT FROM NEW.import_session_id
     OR v_generation.unit_sku_master_id IS DISTINCT FROM NEW.unit_sku_master_id THEN
    RAISE EXCEPTION 'IMPORTED_UNIT_BATCH_MISMATCH';
  END IF;
  IF v_generation.plant_id IS NULL OR v_generation.production_line_id IS NULL
     OR NEW.plant_id IS DISTINCT FROM v_generation.plant_id
     OR NEW.production_line_id IS DISTINCT FROM v_generation.production_line_id THEN
    RAISE EXCEPTION 'IMPORTED_UNIT_SCOPE_MISMATCH';
  END IF;
  SELECT * INTO v_master FROM public.unit_sku_master
    WHERE company_id = NEW.company_id AND id = NEW.unit_sku_master_id AND deleted_at IS NULL;
  IF NOT FOUND OR upper(btrim(v_master.sku_code)) <> upper(btrim(v_generation.sku_code_snapshot))
     OR v_master.gtin IS DISTINCT FROM NEW.gtin OR v_master.batch IS DISTINCT FROM NEW.batch
     OR v_master.expiry IS DISTINCT FROM NEW.expiry OR v_master.mfd IS DISTINCT FROM NEW.mfd
     OR v_master.mrp IS DISTINCT FROM NEW.mrp THEN
    RAISE EXCEPTION 'IMPORTED_UNIT_SKU_MASTER_MISMATCH';
  END IF;
  INSERT INTO public.erp_import_session_labels(
    company_id, import_session_id, label_unit_id, generation_batch_id, unit_sku_master_id,
    plant_id, production_line_id, gtin, batch, mfd, expiry, mrp, serial, payload
  ) VALUES (
    NEW.company_id, NEW.import_session_id, NEW.id, NEW.generation_batch_id, NEW.unit_sku_master_id,
    NEW.plant_id, NEW.production_line_id, NEW.gtin, NEW.batch, NEW.mfd, NEW.expiry, NEW.mrp,
    NEW.serial, coalesce(NEW.payload, NEW.gs1_payload)
  );
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.phase_import_record_accepted_unit_label() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS phase_import_record_accepted_unit_label ON public.labels_units;
CREATE TRIGGER phase_import_record_accepted_unit_label
AFTER INSERT OR UPDATE OF import_session_id ON public.labels_units
FOR EACH ROW WHEN (NEW.import_session_id IS NOT NULL)
EXECUTE FUNCTION public.phase_import_record_accepted_unit_label();

CREATE OR REPLACE FUNCTION public.phase_import_guard_accepted_unit_label()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF OLD.import_session_id IS NOT NULL AND (
    NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.id IS DISTINCT FROM OLD.id
    OR NEW.import_session_id IS DISTINCT FROM OLD.import_session_id
    OR NEW.generation_batch_id IS DISTINCT FROM OLD.generation_batch_id
    OR NEW.unit_sku_master_id IS DISTINCT FROM OLD.unit_sku_master_id
    OR NEW.sku_id IS DISTINCT FROM OLD.sku_id
    OR NEW.gtin IS DISTINCT FROM OLD.gtin OR NEW.batch IS DISTINCT FROM OLD.batch
    OR NEW.mfd IS DISTINCT FROM OLD.mfd OR NEW.expiry IS DISTINCT FROM OLD.expiry OR NEW.mrp IS DISTINCT FROM OLD.mrp
    OR NEW.serial IS DISTINCT FROM OLD.serial OR NEW.payload IS DISTINCT FROM OLD.payload
    OR NEW.gs1_payload IS DISTINCT FROM OLD.gs1_payload OR NEW.plant_id IS DISTINCT FROM OLD.plant_id
    OR NEW.production_line_id IS DISTINCT FROM OLD.production_line_id
  ) THEN RAISE EXCEPTION 'IMPORTED_UNIT_IDENTIFIER_IS_IMMUTABLE'; END IF;
  RETURN NEW;
END
$function$;
DROP TRIGGER IF EXISTS phase_import_guard_accepted_unit_label ON public.labels_units;
CREATE TRIGGER phase_import_guard_accepted_unit_label
BEFORE UPDATE ON public.labels_units
FOR EACH ROW EXECUTE FUNCTION public.phase_import_guard_accepted_unit_label();

CREATE OR REPLACE FUNCTION public.phase_import_guard_accepted_label_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
  RAISE EXCEPTION 'ERP_IMPORT_ACCEPTED_LABELS_ARE_IMMUTABLE';
END
$function$;
DROP TRIGGER IF EXISTS phase_import_guard_accepted_label_snapshot ON public.erp_import_session_labels;
CREATE TRIGGER phase_import_guard_accepted_label_snapshot
BEFORE UPDATE OR DELETE ON public.erp_import_session_labels
FOR EACH ROW EXECUTE FUNCTION public.phase_import_guard_accepted_label_snapshot();

-- Legacy links are deliberately not inferred by SKU or batch. This RPC accepts
-- only serials explicitly recorded as accepted by the completed ERP session.
CREATE OR REPLACE FUNCTION public.phase_link_verified_legacy_erp_import(
  p_company_id uuid, p_session_id uuid, p_plant_id uuid, p_production_line_id uuid, p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_session public.erp_import_sessions%ROWTYPE;
  v_serials text[];
  v_session_rows integer;
  v_linked integer;
  v_group record;
  v_batch_id uuid;
  v_updated integer;
BEGIN
  SELECT * INTO v_session FROM public.erp_import_sessions
    WHERE company_id=p_company_id AND id=p_session_id FOR UPDATE;
  IF NOT FOUND OR v_session.import_type<>'unit' OR v_session.status<>'completed' THEN RAISE EXCEPTION 'VERIFIED_UNIT_IMPORT_SESSION_REQUIRED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.plants WHERE company_id=p_company_id AND id=p_plant_id AND status='active')
     OR NOT EXISTS (SELECT 1 FROM public.plant_production_lines WHERE company_id=p_company_id AND plant_id=p_plant_id AND id=p_production_line_id AND is_active=true) THEN
    RAISE EXCEPTION 'INVALID_IMPORT_OPERATIONAL_SCOPE';
  END IF;
  SELECT array_agg(DISTINCT btrim(item->>'serial')) INTO v_serials
    FROM jsonb_array_elements(coalesce(v_session.result_json->'row_results','[]'::jsonb)) item
    WHERE item->>'status'='accepted' AND nullif(btrim(item->>'serial'),'') IS NOT NULL;
  IF coalesce(cardinality(v_serials),0)=0 THEN RAISE EXCEPTION 'IMPORT_SESSION_HAS_NO_ACCEPTED_SERIAL_EVIDENCE'; END IF;
  SELECT count(*) INTO v_session_rows FROM public.labels_units
    WHERE company_id=p_company_id AND serial=ANY(v_serials);
  IF v_session_rows<>cardinality(v_serials) THEN RAISE EXCEPTION 'ACCEPTED_IMPORT_LABELS_NOT_FOUND'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.labels_units WHERE company_id=p_company_id AND serial=ANY(v_serials)
      AND import_session_id IS NOT NULL AND (import_session_id IS DISTINCT FROM p_session_id OR plant_id IS DISTINCT FROM p_plant_id OR production_line_id IS DISTINCT FROM p_production_line_id)
  ) THEN RAISE EXCEPTION 'ACCEPTED_IMPORT_LABEL_ALREADY_LINKED'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.labels_units WHERE company_id=p_company_id AND serial=ANY(v_serials)
      AND import_session_id IS NULL AND (generation_batch_id IS NOT NULL OR unit_sku_master_id IS NULL OR payload IS NULL OR btrim(payload)='')
  ) THEN RAISE EXCEPTION 'LEGACY_IMPORT_LABEL_LACKS_VERIFIABLE_METADATA'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.labels_units WHERE company_id=p_company_id AND serial=ANY(v_serials) AND import_session_id IS NULL) THEN
    RETURN jsonb_build_object('duplicate',true,'linked_count',cardinality(v_serials),'session_id',p_session_id);
  END IF;
  FOR v_group IN
    SELECT u.unit_sku_master_id, min(u.sku_id::text)::uuid AS sku_id,
      min(m.sku_code) AS sku_code, min(u.gtin) AS gtin, min(u.batch) AS batch,
      count(*)::integer AS label_count
    FROM public.labels_units u
    JOIN public.unit_sku_master m ON m.id=u.unit_sku_master_id AND m.company_id=u.company_id AND m.deleted_at IS NULL
    WHERE u.company_id=p_company_id AND u.serial=ANY(v_serials) AND u.import_session_id IS NULL
      AND m.gtin=u.gtin AND m.batch=u.batch AND m.expiry=u.expiry AND m.mfd=u.mfd AND m.mrp=u.mrp
    GROUP BY u.unit_sku_master_id
  LOOP
    SELECT id INTO v_batch_id FROM public.code_generation_batches
      WHERE company_id=p_company_id AND request_id='erp-legacy-link:'||p_session_id::text||':'||v_group.unit_sku_master_id::text;
    IF v_batch_id IS NULL THEN
      INSERT INTO public.code_generation_batches(
        company_id,plant_id,production_line_id,batch_no,generation_family,source,status,batch_kind,import_session_id,
        unit_sku_master_id,sku_id,sku_code_snapshot,gtin_snapshot,product_batch_snapshot,code_mode,symbol_type,
        requested_qty,generated_qty,failed_qty,request_id,created_by,meta
      ) VALUES (
        p_company_id,p_plant_id,p_production_line_id,
        'ERP-LINK-'||left(replace(p_session_id::text,'-',''),8)||'-'||left(replace(v_group.unit_sku_master_id::text,'-',''),8),
        'UNIT','ERP','SUCCESS','imported',p_session_id,v_group.unit_sku_master_id,v_group.sku_id,v_group.sku_code,
        v_group.gtin,v_group.batch,'GS1','DATAMATRIX',v_group.label_count,v_group.label_count,0,
        'erp-legacy-link:'||p_session_id::text||':'||v_group.unit_sku_master_id::text,p_actor_id,
        jsonb_build_object('origin','imported','source','ERP','legacy_link',true,'verified_import_session_id',p_session_id)
      ) RETURNING id INTO v_batch_id;
    END IF;
    UPDATE public.labels_units SET generation_batch_id=v_batch_id,import_session_id=p_session_id,plant_id=p_plant_id,production_line_id=p_production_line_id
      WHERE company_id=p_company_id AND serial=ANY(v_serials) AND unit_sku_master_id=v_group.unit_sku_master_id AND import_session_id IS NULL;
    GET DIAGNOSTICS v_updated=ROW_COUNT;
    IF v_updated<>v_group.label_count THEN RAISE EXCEPTION 'LEGACY_IMPORT_LABEL_LINK_COUNT_MISMATCH'; END IF;
    v_linked:=coalesce(v_linked,0)+v_updated;
  END LOOP;
  IF coalesce(v_linked,0)<>cardinality(v_serials) THEN RAISE EXCEPTION 'LEGACY_IMPORT_LABEL_METADATA_MISMATCH'; END IF;
  RETURN jsonb_build_object('duplicate',false,'linked_count',v_linked,'session_id',p_session_id);
END
$function$;
REVOKE ALL ON FUNCTION public.phase_link_verified_legacy_erp_import(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase_link_verified_legacy_erp_import(uuid,uuid,uuid,uuid,uuid) TO service_role;

COMMIT;
