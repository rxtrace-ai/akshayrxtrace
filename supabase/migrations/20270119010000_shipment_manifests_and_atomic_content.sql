BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS invoice_reference text,
  ADD COLUMN IF NOT EXISTS order_reference text,
  ADD COLUMN IF NOT EXISTS shipment_date date,
  ADD COLUMN IF NOT EXISTS destination_address text,
  ADD COLUMN IF NOT EXISTS content_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS content_snapshot_version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.shipment_number_counters (
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  shipment_day date NOT NULL,
  next_value bigint NOT NULL CHECK (next_value > 0),
  PRIMARY KEY (company_id, shipment_day)
);

UPDATE public.shipments AS s
SET content_snapshot = jsonb_build_object(
  'version', 1,
  'shipment', jsonb_build_object(
    'id', s.id::text, 'number', s.shipment_number, 'date', coalesce(s.shipment_date, s.created_at::date)::text,
    'invoiceReference', s.invoice_reference, 'orderReference', s.order_reference, 'status', s.status
  ),
  'company', jsonb_build_object('id', s.company_id::text, 'name', coalesce((SELECT comp.company_name FROM public.companies AS comp WHERE comp.id = s.company_id), '')),
  'sender', jsonb_build_object(
    'name', coalesce((SELECT comp.company_name FROM public.companies AS comp WHERE comp.id = s.company_id), ''),
    'address', concat_ws(', ', (SELECT p.street_address FROM public.plants AS p WHERE p.company_id = s.company_id AND p.id = s.plant_id), (SELECT p.city_state FROM public.plants AS p WHERE p.company_id = s.company_id AND p.id = s.plant_id))
  ),
  'receiver', jsonb_build_object('name', s.destination_name, 'address', coalesce(s.destination_address, ''), 'gln', s.destination_gln),
  'origin', jsonb_build_object(
    'plantId', s.plant_id::text, 'plantName', coalesce((SELECT p.name FROM public.plants AS p WHERE p.company_id = s.company_id AND p.id = s.plant_id), ''),
    'lineId', s.production_line_id::text,
    'lineName', coalesce((SELECT l.name FROM public.plant_production_lines AS l WHERE l.company_id = s.company_id AND l.plant_id = s.plant_id AND l.id = s.production_line_id), '')
  ),
  'counts', jsonb_build_object(
    'pallets', (SELECT count(*)::integer FROM public.shipment_pallets AS sp WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id),
    'cartons', (SELECT count(*)::integer FROM public.cartons AS c WHERE c.company_id = s.company_id AND c.pallet_id IN (SELECT sp.pallet_id FROM public.shipment_pallets AS sp WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id)),
    'boxes', (SELECT count(*)::integer FROM public.boxes AS b JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id WHERE b.company_id = s.company_id AND c.pallet_id IN (SELECT sp.pallet_id FROM public.shipment_pallets AS sp WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id)),
    'units', (SELECT count(*)::integer FROM public.labels_units AS u JOIN public.boxes AS b ON b.company_id = u.company_id AND b.id = u.box_id JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id WHERE u.company_id = s.company_id AND c.pallet_id IN (SELECT sp.pallet_id FROM public.shipment_pallets AS sp WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id))
  ),
  'skuBatches', coalesce((
    SELECT jsonb_agg(jsonb_build_object('skuId', x.sku_id::text, 'skuCode', x.sku_code, 'skuName', x.sku_name, 'gtin', x.gtin, 'batch', x.batch, 'mfd', x.mfd, 'expiry', x.expiry, 'units', x.units) ORDER BY x.sku_code, x.batch, x.gtin)
    FROM (
      SELECT u.sku_id, sk.sku_code, sk.sku_name, u.gtin, u.batch, min(u.mfd) AS mfd, u.expiry, count(*)::integer AS units
      FROM public.labels_units AS u
      JOIN public.boxes AS b ON b.company_id = u.company_id AND b.id = u.box_id
      JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      LEFT JOIN public.skus AS sk ON sk.company_id = u.company_id AND sk.id = u.sku_id
      WHERE u.company_id = s.company_id AND c.pallet_id IN (SELECT sp.pallet_id FROM public.shipment_pallets AS sp WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id)
      GROUP BY u.sku_id, sk.sku_code, sk.sku_name, u.gtin, u.batch, u.expiry
    ) AS x
  ), '[]'::jsonb),
  'pallets', coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', p.id::text, 'sscc', p.sscc, 'sequence', p.sequence,
      'counts', jsonb_build_object('cartons', p.carton_count, 'boxes', p.box_count, 'units', p.unit_count),
      'skuBatches', p.sku_batches, 'cartons', p.cartons
    ) ORDER BY p.sscc)
    FROM (
      SELECT pallet.id, pallet.sscc, row_number() OVER (ORDER BY pallet.sscc)::integer AS sequence,
        (SELECT count(*)::integer FROM public.cartons AS c WHERE c.company_id = s.company_id AND c.pallet_id = pallet.id) AS carton_count,
        (SELECT count(*)::integer FROM public.boxes AS b JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id WHERE b.company_id = s.company_id AND c.pallet_id = pallet.id) AS box_count,
        (SELECT count(*)::integer FROM public.labels_units AS u JOIN public.boxes AS b ON b.company_id = u.company_id AND b.id = u.box_id JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id WHERE u.company_id = s.company_id AND c.pallet_id = pallet.id) AS unit_count,
        coalesce((
          SELECT jsonb_agg(jsonb_build_object('skuId', x.sku_id::text, 'skuCode', x.sku_code, 'skuName', x.sku_name, 'gtin', x.gtin, 'batch', x.batch, 'mfd', x.mfd, 'expiry', x.expiry, 'units', x.units) ORDER BY x.sku_code, x.batch, x.gtin)
          FROM (
            SELECT u.sku_id, sk.sku_code, sk.sku_name, u.gtin, u.batch, min(u.mfd) AS mfd, u.expiry, count(*)::integer AS units
            FROM public.labels_units AS u
            JOIN public.boxes AS b ON b.company_id = u.company_id AND b.id = u.box_id
            JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
            LEFT JOIN public.skus AS sk ON sk.company_id = u.company_id AND sk.id = u.sku_id
            WHERE u.company_id = s.company_id AND c.pallet_id = pallet.id
            GROUP BY u.sku_id, sk.sku_code, sk.sku_name, u.gtin, u.batch, u.expiry
          ) AS x
        ), '[]'::jsonb) AS sku_batches,
        coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', c.id::text, 'sscc', c.sscc, 'boxes', coalesce((
            SELECT jsonb_agg(jsonb_build_object('id', b.id::text, 'sscc', b.sscc, 'unitIds', coalesce((
              SELECT jsonb_agg(u.id::text ORDER BY u.id) FROM public.labels_units AS u WHERE u.company_id = b.company_id AND u.box_id = b.id
            ), '[]'::jsonb)) ORDER BY b.sscc)
            FROM public.boxes AS b WHERE b.company_id = c.company_id AND b.carton_id = c.id
          ), '[]'::jsonb)) ORDER BY c.sscc)
          FROM public.cartons AS c WHERE c.company_id = s.company_id AND c.pallet_id = pallet.id
        ), '[]'::jsonb) AS cartons
      FROM public.shipment_pallets AS sp
      JOIN public.pallets AS pallet ON pallet.company_id = sp.company_id AND pallet.id = sp.pallet_id
      WHERE sp.company_id = s.company_id AND sp.shipment_id = s.id
    ) AS p
  ), '[]'::jsonb)
)
WHERE s.content_snapshot IS NULL AND EXISTS (SELECT 1 FROM public.companies AS comp WHERE comp.id = s.company_id);

ALTER TABLE public.shipment_number_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.shipment_number_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.shipment_number_counters TO service_role;

CREATE OR REPLACE FUNCTION public.keep_shipment_content_snapshot_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $function$
BEGIN
  IF OLD.content_snapshot IS NOT NULL AND (
    NEW.content_snapshot IS DISTINCT FROM OLD.content_snapshot OR
    NEW.content_snapshot_version IS DISTINCT FROM OLD.content_snapshot_version
  ) THEN
    RAISE EXCEPTION 'SHIPMENT_CONTENT_SNAPSHOT_IMMUTABLE';
  END IF;
  RETURN NEW;
END
$function$;
DROP TRIGGER IF EXISTS shipment_content_snapshot_immutable ON public.shipments;
CREATE TRIGGER shipment_content_snapshot_immutable
  BEFORE UPDATE ON public.shipments
  FOR EACH ROW EXECUTE FUNCTION public.keep_shipment_content_snapshot_immutable();

CREATE OR REPLACE FUNCTION public.create_shipment_with_pallets(
  p_company_id uuid,
  p_plant_id uuid,
  p_production_line_id uuid,
  p_request_id text,
  p_request_hash text,
  p_destination_name text,
  p_destination_gln text,
  p_destination_address text,
  p_invoice_reference text,
  p_order_reference text,
  p_shipment_date date,
  p_country_code text,
  p_profile_key text,
  p_created_by uuid,
  p_pallet_ids uuid[],
  p_content_snapshot jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE
  existing_row public.shipments%ROWTYPE;
  new_row public.shipments%ROWTYPE;
  unique_pallet_count integer;
  owned_pallet_count integer;
  active_assignment_count integer;
  sequence_value bigint;
  generated_number text;
  generated_id uuid := gen_random_uuid();
  snapshot_value jsonb;
BEGIN
  IF p_company_id IS NULL OR p_created_by IS NULL OR p_shipment_date IS NULL
     OR nullif(btrim(p_request_id), '') IS NULL OR nullif(btrim(p_request_hash), '') IS NULL
     OR nullif(btrim(p_destination_name), '') IS NULL OR p_pallet_ids IS NULL
     OR cardinality(p_pallet_ids) < 1 OR p_content_snapshot IS NULL THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_REQUEST' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SHIPMENT_COMPANY_NOT_FOUND' USING ERRCODE = 'P0002'; END IF;

  SELECT * INTO existing_row FROM public.shipments
  WHERE company_id = p_company_id AND request_id = p_request_id;
  IF FOUND THEN
    IF existing_row.request_hash IS DISTINCT FROM p_request_hash THEN
      RAISE EXCEPTION 'SHIPMENT_IDEMPOTENCY_CONFLICT' USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object('duplicate', true, 'shipment', to_jsonb(existing_row));
  END IF;

  SELECT count(DISTINCT pallet_id) INTO unique_pallet_count FROM unnest(p_pallet_ids) AS pallet_id;
  IF unique_pallet_count <> cardinality(p_pallet_ids) THEN RAISE EXCEPTION 'DUPLICATE_SHIPMENT_PALLET' USING ERRCODE = '22023'; END IF;
  SELECT count(*) INTO owned_pallet_count FROM public.pallets
  WHERE company_id = p_company_id AND id = ANY(p_pallet_ids) AND generation_batch_id IS NOT NULL;
  IF owned_pallet_count <> cardinality(p_pallet_ids) THEN RAISE EXCEPTION 'SHIPMENT_PALLET_UNAVAILABLE' USING ERRCODE = '23503'; END IF;
  SELECT count(*) INTO active_assignment_count FROM public.shipment_pallets
  WHERE company_id = p_company_id AND pallet_id = ANY(p_pallet_ids) AND released_at IS NULL;
  IF active_assignment_count > 0 THEN RAISE EXCEPTION 'SHIPMENT_PALLET_ALREADY_ASSIGNED' USING ERRCODE = '23505'; END IF;

  INSERT INTO public.shipment_number_counters(company_id, shipment_day, next_value)
  VALUES (p_company_id, p_shipment_date, 1)
  ON CONFLICT (company_id, shipment_day) DO UPDATE
    SET next_value = public.shipment_number_counters.next_value + 1
  RETURNING next_value INTO sequence_value;
  generated_number := 'RX-' || to_char(p_shipment_date, 'YYYYMMDD') || '-' || lpad(sequence_value::text, 6, '0');
  snapshot_value := jsonb_set(
    jsonb_set(p_content_snapshot, '{shipment,id}', to_jsonb(generated_id::text), true),
    '{shipment,number}', to_jsonb(generated_number), true
  );

  INSERT INTO public.shipments(
    id, company_id, plant_id, production_line_id, shipment_number, request_id, request_hash,
    destination_name, destination_gln, destination_address, invoice_reference, order_reference,
    shipment_date, country_code, profile_key, created_by, content_snapshot, content_snapshot_version
  ) VALUES (
    generated_id, p_company_id, p_plant_id, p_production_line_id, generated_number, p_request_id, p_request_hash,
    btrim(p_destination_name), nullif(btrim(p_destination_gln), ''), nullif(btrim(p_destination_address), ''),
    nullif(btrim(p_invoice_reference), ''), nullif(btrim(p_order_reference), ''), p_shipment_date,
    nullif(upper(btrim(p_country_code)), ''), nullif(btrim(p_profile_key), ''), p_created_by,
    snapshot_value, 1
  ) RETURNING * INTO new_row;

  INSERT INTO public.shipment_pallets(company_id, shipment_id, pallet_id)
  SELECT p_company_id, generated_id, pallet_id FROM unnest(p_pallet_ids) AS pallet_id;

  RETURN jsonb_build_object('duplicate', false, 'shipment', to_jsonb(new_row));
END
$function$;
REVOKE ALL ON FUNCTION public.create_shipment_with_pallets(uuid,uuid,uuid,text,text,text,text,text,text,text,date,text,text,uuid,uuid[],jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shipment_with_pallets(uuid,uuid,uuid,text,text,text,text,text,text,text,date,text,text,uuid,uuid[],jsonb) TO service_role;

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS shipment_id uuid,
  ADD COLUMN IF NOT EXISTS document_kind text,
  ADD COLUMN IF NOT EXISTS shipment_document_version integer,
  ADD COLUMN IF NOT EXISTS reprint_reason text;
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_shipment_document_tenant;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_shipment_document_tenant
  FOREIGN KEY (company_id, shipment_id) REFERENCES public.shipments(company_id, id) ON DELETE RESTRICT;
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_document_kind_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_document_kind_check
  CHECK (document_kind IS NULL OR document_kind IN ('shipment_manifest', 'pallet_shipping_labels'));
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_document_version_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_document_version_check
  CHECK (shipment_document_version IS NULL OR shipment_document_version > 0);
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_reprint_reason_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_reprint_reason_check
  CHECK (status <> 'reprinted' OR (shipment_id IS NULL OR nullif(btrim(reprint_reason), '') IS NOT NULL));
CREATE INDEX IF NOT EXISTS print_manifests_company_shipment_idx
  ON public.print_manifests(company_id, shipment_id, created_at DESC)
  WHERE shipment_id IS NOT NULL;

COMMIT;
