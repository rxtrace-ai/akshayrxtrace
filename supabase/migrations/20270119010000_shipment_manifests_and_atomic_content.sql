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

-- Seed counters from shipment numbers already using the generated format.
-- next_value stores the last number used once a counter exists, so the first
-- post-migration shipment advances to the next unused number for that day.
WITH matched AS (
  SELECT s.company_id, (m.parts)[1] AS day_text, (m.parts)[2] AS sequence_text
  FROM public.shipments AS s
  CROSS JOIN LATERAL (SELECT regexp_match(s.shipment_number, '^RX-([0-9]{8})-([0-9]{6,19})$') AS parts) AS m
  WHERE m.parts IS NOT NULL
), valid AS (
  SELECT company_id, day_text,
    CASE
      WHEN day_text <> '00000000'
        AND substring(day_text, 5, 2) BETWEEN '01' AND '12'
        AND substring(day_text, 7, 2) BETWEEN '01' AND '31'
      THEN to_date(day_text, 'YYYYMMDD')
    END AS shipment_day,
    sequence_text::numeric AS sequence_value
  FROM matched
), daily_max AS (
  SELECT company_id, shipment_day, max(sequence_value)::bigint AS last_value
  FROM valid
  WHERE shipment_day IS NOT NULL
    AND sequence_value <= 9223372036854775807::numeric
    AND to_char(shipment_day, 'YYYYMMDD') = day_text
  GROUP BY company_id, shipment_day
)
INSERT INTO public.shipment_number_counters(company_id, shipment_day, next_value)
SELECT company_id, shipment_day, greatest(last_value, 1)
FROM daily_max
ON CONFLICT (company_id, shipment_day) DO UPDATE
  SET next_value = greatest(public.shipment_number_counters.next_value, EXCLUDED.next_value);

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
  -- Newly generated rows are usually not parented yet and cannot already be
  -- present in shipment_pallets. Keep that high-volume insert path lock-free.
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'pallets' THEN RETURN NEW;
    ELSIF TG_TABLE_NAME = 'cartons' AND NEW.pallet_id IS NULL THEN RETURN NEW;
    ELSIF TG_TABLE_NAME = 'boxes' AND NEW.carton_id IS NULL AND NEW.pallet_id IS NULL THEN RETURN NEW;
    ELSIF TG_TABLE_NAME = 'labels_units' AND NEW.box_id IS NULL THEN RETURN NEW;
    END IF;
  END IF;

  IF TG_OP <> 'INSERT' THEN old_company_id := OLD.company_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_company_id := NEW.company_id; END IF;

  -- Ordinary packaging data edits do not change hierarchy membership. Keep
  -- them serializable with shipment snapshots, but do not reject them merely
  -- because the row belongs to a pallet in an active shipment.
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

  -- Match the company lock used by shipment creation and aggregation so a
  -- packaging mutation either completes before the snapshot check or sees the
  -- newly created shipment assignment and is rejected.
  PERFORM c.id
  FROM public.companies AS c
  WHERE c.id = ANY (ARRAY[old_company_id, new_company_id])
  ORDER BY c.id
  FOR UPDATE;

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
      FROM (SELECT 1) AS one_row
      LEFT JOIN public.cartons AS c ON c.company_id = OLD.company_id AND c.id = OLD.carton_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, NEW.pallet_id) INTO new_pallet_id
      FROM (SELECT 1) AS one_row
      LEFT JOIN public.cartons AS c ON c.company_id = NEW.company_id AND c.id = NEW.carton_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'labels_units' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO old_pallet_id
      FROM public.boxes AS b
      LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = OLD.company_id AND b.id = OLD.box_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO new_pallet_id
      FROM public.boxes AS b
      LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = NEW.company_id AND b.id = NEW.box_id;
    END IF;
  END IF;

  IF (old_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp
        WHERE sp.company_id = old_company_id AND sp.pallet_id = old_pallet_id AND sp.released_at IS NULL
      )) OR (new_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp
        WHERE sp.company_id = new_company_id AND sp.pallet_id = new_pallet_id AND sp.released_at IS NULL
      )) THEN
    RAISE EXCEPTION 'SHIPMENT_CONTENT_LOCKED' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.prevent_shipped_packaging_mutation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS shipment_pallets_content_immutable ON public.pallets;
CREATE TRIGGER shipment_pallets_content_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.pallets
  FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
DROP TRIGGER IF EXISTS shipment_cartons_content_immutable ON public.cartons;
CREATE TRIGGER shipment_cartons_content_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.cartons
  FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
DROP TRIGGER IF EXISTS shipment_boxes_content_immutable ON public.boxes;
CREATE TRIGGER shipment_boxes_content_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.boxes
  FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();
DROP TRIGGER IF EXISTS shipment_units_content_immutable ON public.labels_units;
CREATE TRIGGER shipment_units_content_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON public.labels_units
  FOR EACH ROW EXECUTE FUNCTION public.prevent_shipped_packaging_mutation();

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
  live_hierarchy jsonb;
  requested_hierarchy jsonb;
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

  IF jsonb_typeof(p_content_snapshot->'pallets') IS DISTINCT FROM 'array'
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_content_snapshot->'pallets') AS pallet_entry(value)
       WHERE jsonb_typeof(pallet_entry.value->'cartons') IS DISTINCT FROM 'array'
          OR EXISTS (
            SELECT 1 FROM jsonb_array_elements(pallet_entry.value->'cartons') AS carton_entry(value)
            WHERE jsonb_typeof(carton_entry.value->'boxes') IS DISTINCT FROM 'array'
               OR EXISTS (
                 SELECT 1 FROM jsonb_array_elements(carton_entry.value->'boxes') AS box_entry(value)
                 WHERE jsonb_typeof(box_entry.value->'unitIds') IS DISTINCT FROM 'array'
               )
          )
     ) THEN
    RAISE EXCEPTION 'INVALID_SHIPMENT_HIERARCHY_SNAPSHOT' USING ERRCODE = '22023';
  END IF;

  -- The API builds document content before calling this function. Recheck its
  -- pallet/carton/box/unit relationships while holding the company lock so an
  -- aggregation committed between that read and this call cannot leave a stale
  -- immutable snapshot attached to the shipment.
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', h.pallet_id, 'cartons', h.cartons) ORDER BY h.pallet_id), '[]'::jsonb)
  INTO live_hierarchy
  FROM (
    SELECT p.id::text AS pallet_id,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', c.id::text, 'boxes', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', b.id::text, 'unitIds', coalesce((
            SELECT jsonb_agg(u.id::text ORDER BY u.id)
            FROM public.labels_units AS u
            WHERE u.company_id = b.company_id AND u.box_id = b.id
          ), '[]'::jsonb)) ORDER BY b.id)
          FROM public.boxes AS b
          WHERE b.company_id = c.company_id AND b.carton_id = c.id
        ), '[]'::jsonb)) ORDER BY c.id)
        FROM public.cartons AS c
        WHERE c.company_id = p.company_id AND c.pallet_id = p.id
      ), '[]'::jsonb) AS cartons
    FROM public.pallets AS p
    WHERE p.company_id = p_company_id AND p.id = ANY(p_pallet_ids)
  ) AS h;

  SELECT coalesce(jsonb_agg(jsonb_build_object('id', requested.pallet_id, 'cartons', requested.cartons) ORDER BY requested.pallet_id), '[]'::jsonb)
  INTO requested_hierarchy
  FROM (
    SELECT pallet_entry.value->>'id' AS pallet_id,
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('id', carton_entry.value->>'id', 'boxes', coalesce((
          SELECT jsonb_agg(jsonb_build_object('id', box_entry.value->>'id', 'unitIds', coalesce((
            SELECT jsonb_agg(unit_entry.value ORDER BY unit_entry.value)
            FROM jsonb_array_elements_text(box_entry.value->'unitIds') AS unit_entry(value)
          ), '[]'::jsonb)) ORDER BY box_entry.value->>'id')
          FROM jsonb_array_elements(carton_entry.value->'boxes') AS box_entry(value)
        ), '[]'::jsonb)) ORDER BY carton_entry.value->>'id')
        FROM jsonb_array_elements(pallet_entry.value->'cartons') AS carton_entry(value)
      ), '[]'::jsonb) AS cartons
    FROM jsonb_array_elements(p_content_snapshot->'pallets') AS pallet_entry(value)
  ) AS requested;

  IF live_hierarchy IS DISTINCT FROM requested_hierarchy THEN
    RAISE EXCEPTION 'SHIPMENT_HIERARCHY_CHANGED' USING ERRCODE = '40001';
  END IF;

  SELECT count(*) INTO active_assignment_count FROM public.shipment_pallets
  WHERE company_id = p_company_id AND pallet_id = ANY(p_pallet_ids) AND released_at IS NULL;
  IF active_assignment_count > 0 THEN RAISE EXCEPTION 'SHIPMENT_PALLET_ALREADY_ASSIGNED' USING ERRCODE = '23505'; END IF;

  INSERT INTO public.shipment_number_counters(company_id, shipment_day, next_value)
  VALUES (p_company_id, p_shipment_date, 1)
  ON CONFLICT (company_id, shipment_day) DO UPDATE
    SET next_value = public.shipment_number_counters.next_value + 1
  RETURNING next_value INTO sequence_value;
  generated_number := 'RX-' || to_char(p_shipment_date, 'YYYYMMDD') || '-' || lpad(sequence_value::text, greatest(6, length(sequence_value::text)), '0');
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
