BEGIN;

CREATE OR REPLACE FUNCTION public.phase1_aggregate_with_event(
  p_company_id uuid,
  p_level text,
  p_parent_code text,
  p_child_codes text[],
  p_action text,
  p_reason text,
  p_request_id text,
  p_actor_id uuid,
  p_device_id text,
  p_plant_id uuid,
  p_event_time timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  parent_table text; child_table text; parent_column text; child_code_column text;
  parent_id uuid; parent_sku uuid; parent_master uuid; parent_sscc text;
  child_count integer; mismatch_count integer; already_linked integer;
  event_payload jsonb; children_payload jsonb; product_payload jsonb; prior public.traceability_events%ROWTYPE;
  action_value text; fingerprint text; affected integer;
BEGIN
  IF p_level IS NULL OR p_level NOT IN ('unit','box','carton') OR p_action IS NULL OR p_action NOT IN ('ADD','DELETE')
    OR nullif(btrim(p_request_id),'') IS NULL OR p_actor_id IS NULL OR p_event_time IS NULL THEN
    RAISE EXCEPTION 'INVALID_AGGREGATION_INPUT';
  END IF;
  IF p_action='DELETE' AND nullif(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'DEAGGREGATION_REASON_REQUIRED'; END IF;
  IF p_level='unit' THEN parent_table:='boxes'; child_table:='labels_units'; parent_column:='box_id'; child_code_column:='serial';
  ELSIF p_level='box' THEN parent_table:='cartons'; child_table:='boxes'; parent_column:='carton_id'; child_code_column:='sscc';
  ELSE parent_table:='pallets'; child_table:='cartons'; parent_column:='pallet_id'; child_code_column:='sscc'; END IF;

  SELECT * INTO prior FROM public.traceability_events
  WHERE company_id=p_company_id AND event_type='aggregation' AND request_id=p_request_id;
  fingerprint := md5(jsonb_build_object('level',p_level,'parent',p_parent_code,'children',to_jsonb(p_child_codes),'action',p_action,'reason',p_reason)::text);
  IF FOUND THEN
    IF prior.payload->>'rxtrace:requestFingerprint' IS DISTINCT FROM fingerprint THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN jsonb_build_object('duplicate',true,'event_id',prior.id,'child_count',cardinality(p_child_codes));
  END IF;

  IF p_plant_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.plants WHERE company_id=p_company_id AND id=p_plant_id
  ) THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND'; END IF;

  PERFORM 1 FROM public.companies WHERE id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND'; END IF;
  -- Serialize retries before checking idempotency. A concurrent retry that
  -- waited on the company lock must return the first transaction's event.
  SELECT * INTO prior FROM public.traceability_events
  WHERE company_id=p_company_id AND event_type='aggregation' AND request_id=p_request_id;
  IF FOUND THEN
    IF prior.payload->>'rxtrace:requestFingerprint' IS DISTINCT FROM fingerprint THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT';
    END IF;
    RETURN jsonb_build_object('duplicate',true,'event_id',prior.id,'child_count',cardinality(p_child_codes));
  END IF;
  EXECUTE format('SELECT id,sku_id,unit_sku_master_id,sscc FROM public.%I WHERE company_id=$1 AND sscc=$2 FOR UPDATE',parent_table)
    INTO parent_id,parent_sku,parent_master,parent_sscc USING p_company_id,p_parent_code;
  IF parent_id IS NULL THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND'; END IF;
  IF NOT public.phase1_sscc_is_valid(parent_sscc) THEN RAISE EXCEPTION 'INVALID_SSCC'; END IF;
  IF parent_master IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.unit_sku_master WHERE id=parent_master AND company_id=p_company_id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT';
  END IF;

  EXECUTE format('SELECT count(*) FROM (SELECT id FROM public.%I WHERE company_id=$1 AND %I=ANY($2) ORDER BY id FOR UPDATE) locked',child_table,child_code_column)
    INTO child_count USING p_company_id,p_child_codes;
  IF child_count <> cardinality(p_child_codes) OR child_count=0 OR cardinality(p_child_codes)<>(SELECT count(DISTINCT x) FROM unnest(p_child_codes) x) THEN
    RAISE EXCEPTION 'AGGREGATION_NOT_FOUND';
  END IF;
  IF p_level<>'unit' THEN
    EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND sscc=ANY($2) AND NOT public.phase1_sscc_is_valid(sscc)',child_table)
      INTO mismatch_count USING p_company_id,p_child_codes;
    IF mismatch_count>0 THEN RAISE EXCEPTION 'INVALID_SSCC'; END IF;
  END IF;

  IF p_action='ADD' THEN
    EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND %I IS NOT NULL',child_table,child_code_column,parent_column)
      INTO already_linked USING p_company_id,p_child_codes;
    IF already_linked>0 THEN RAISE EXCEPTION 'ALREADY_AGGREGATED'; END IF;
    EXECUTE format('SELECT count(DISTINCT COALESCE(unit_sku_master_id::text,sku_id::text)) FROM public.%I WHERE company_id=$1 AND %I=ANY($2)',child_table,child_code_column)
      INTO mismatch_count USING p_company_id,p_child_codes;
    IF mismatch_count<>1 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND (($3 IS NOT NULL AND unit_sku_master_id IS DISTINCT FROM $3) OR ($3 IS NULL AND $4 IS NOT NULL AND sku_id IS DISTINCT FROM $4))',child_table,child_code_column)
      INTO mismatch_count USING p_company_id,p_child_codes,parent_master,parent_sku;
    IF mismatch_count>0 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I child LEFT JOIN public.unit_sku_master master ON master.id=child.unit_sku_master_id AND master.company_id=child.company_id AND master.deleted_at IS NULL WHERE child.company_id=$1 AND child.%I=ANY($2) AND child.unit_sku_master_id IS NOT NULL AND master.id IS NULL',child_table,child_code_column)
      INTO mismatch_count USING p_company_id,p_child_codes;
    IF mismatch_count>0 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
    IF p_level='unit' THEN
      EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND (nullif(btrim(gtin),'''') IS NULL OR nullif(btrim(batch),'''') IS NULL OR expiry IS NULL)',child_table,child_code_column)
        INTO mismatch_count USING p_company_id,p_child_codes;
      IF mismatch_count>0 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
      EXECUTE format('SELECT count(DISTINCT (gtin,batch,expiry)) FROM public.%I WHERE company_id=$1 AND %I=ANY($2)',child_table,child_code_column)
        INTO mismatch_count USING p_company_id,p_child_codes;
      IF mismatch_count<>1 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
      EXECUTE format('SELECT count(*) FROM public.%I unit JOIN public.unit_sku_master master ON master.id=unit.unit_sku_master_id AND master.company_id=unit.company_id WHERE unit.company_id=$1 AND unit.%I=ANY($2) AND (unit.gtin IS DISTINCT FROM master.gtin OR unit.batch IS DISTINCT FROM master.batch OR unit.expiry IS DISTINCT FROM master.expiry)',child_table,child_code_column)
        INTO mismatch_count USING p_company_id,p_child_codes;
      IF mismatch_count>0 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
    END IF;
    PERFORM public.phase0_aggregate(p_company_id,p_level,p_parent_code,p_child_codes);
  ELSE
    EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND %I=$3',child_table,child_code_column,parent_column)
      INTO already_linked USING p_company_id,p_child_codes,parent_id;
    IF already_linked<>cardinality(p_child_codes) THEN RAISE EXCEPTION 'ALREADY_AGGREGATED'; END IF;
    IF (p_level='unit' AND EXISTS (
        SELECT 1 FROM public.boxes b LEFT JOIN public.cartons c ON c.company_id=b.company_id AND c.id=b.carton_id
        LEFT JOIN public.shipment_pallets sp ON sp.company_id=b.company_id AND sp.pallet_id=COALESCE(c.pallet_id,b.pallet_id) AND sp.released_at IS NULL
        WHERE b.company_id=p_company_id AND b.id=parent_id AND sp.id IS NOT NULL
      )) OR (p_level='box' AND EXISTS (
        SELECT 1 FROM public.cartons c LEFT JOIN public.shipment_pallets sp ON sp.company_id=c.company_id AND sp.pallet_id=c.pallet_id AND sp.released_at IS NULL
        WHERE c.company_id=p_company_id AND c.id=parent_id AND sp.id IS NOT NULL
      )) OR (p_level='carton' AND EXISTS (
        SELECT 1 FROM public.shipment_pallets sp WHERE sp.company_id=p_company_id AND sp.pallet_id=parent_id AND sp.released_at IS NULL
      )) THEN RAISE EXCEPTION 'SHIPPED_HIERARCHY_LOCKED'; END IF;
  END IF;

  IF p_level='unit' THEN
    EXECUTE format('SELECT jsonb_agg(jsonb_build_object(''epc'',''https://id.gs1.org/01/''||gtin||''/21/''||serial,''gtin'',gtin,''serial'',serial,''batch'',batch,''expiry'',expiry) ORDER BY serial) FROM public.%I WHERE company_id=$1 AND serial=ANY($2)',child_table)
      INTO children_payload USING p_company_id,p_child_codes;
  ELSE
    EXECUTE format('SELECT jsonb_agg(jsonb_build_object(''epc'',''https://id.gs1.org/00/''||sscc,''sscc'',sscc,''ssccWithAi'',''(00)''||sscc) ORDER BY sscc) FROM public.%I WHERE company_id=$1 AND sscc=ANY($2)',child_table)
      INTO children_payload USING p_company_id,p_child_codes;
  END IF;
  IF parent_master IS NOT NULL THEN
    SELECT jsonb_build_object('skuCode',sku_code,'gtin',gtin,'batch',batch,'expiry',expiry)
      INTO product_payload FROM public.unit_sku_master WHERE id=parent_master AND company_id=p_company_id;
  ELSE
    IF p_level='unit' THEN
      SELECT jsonb_build_object('skuId',parent_sku,'gtin',min(gtin),'batch',min(batch),'expiry',min(expiry))
        INTO product_payload FROM public.labels_units WHERE company_id=p_company_id AND serial=ANY(p_child_codes);
    ELSIF p_level='box' THEN
      SELECT jsonb_build_object('skuId',parent_sku,'gtin',min(u.gtin),'batch',min(u.batch),'expiry',min(u.expiry))
        INTO product_payload FROM public.labels_units u JOIN public.boxes b ON b.company_id=u.company_id AND b.id=u.box_id
        WHERE u.company_id=p_company_id AND b.sscc=ANY(p_child_codes);
    ELSE
      SELECT jsonb_build_object('skuId',parent_sku,'gtin',min(u.gtin),'batch',min(u.batch),'expiry',min(u.expiry))
        INTO product_payload FROM public.labels_units u JOIN public.boxes b ON b.company_id=u.company_id AND b.id=u.box_id
        JOIN public.cartons c ON c.company_id=b.company_id AND c.id=b.carton_id
        WHERE u.company_id=p_company_id AND c.sscc=ANY(p_child_codes);
    END IF;
  END IF;

  IF p_action='DELETE' THEN
    EXECUTE format('UPDATE public.%I SET %I=NULL WHERE company_id=$1 AND %I=ANY($2) AND %I=$3',child_table,parent_column,child_code_column,parent_column)
      USING p_company_id,p_child_codes,parent_id;
    GET DIAGNOSTICS affected=ROW_COUNT;
    IF affected<>cardinality(p_child_codes) THEN RAISE EXCEPTION 'AGGREGATION_COUNT_MISMATCH'; END IF;
  END IF;
  action_value := p_action;
  event_payload := jsonb_build_object(
    'type','AggregationEvent','eventTime',p_event_time,'eventTimeZoneOffset','+00:00','action',action_value,
    'bizStep','urn:epcglobal:cbv:bizstep:packing','disposition',CASE WHEN p_action='ADD' THEN 'urn:epcglobal:cbv:disp:in_progress' ELSE 'urn:epcglobal:cbv:disp:inactive' END,
    'parentID','https://id.gs1.org/00/'||parent_sscc,
    'childEPCs',(SELECT coalesce(jsonb_agg(value->>'epc'),'[]'::jsonb) FROM jsonb_array_elements(children_payload)),
    'ilmd',jsonb_build_object('lotNumber',product_payload->>'batch','itemExpirationDate',product_payload->>'expiry'),
    'rxtrace:children',children_payload,'rxtrace:product',product_payload,'rxtrace:sscc',parent_sscc,'rxtrace:ssccWithAi','(00)'||parent_sscc,
    'rxtrace:parentCode',p_parent_code,'rxtrace:parentLevel',
      CASE WHEN p_level='unit' THEN 'box' WHEN p_level='box' THEN 'carton' ELSE 'pallet' END,
    'rxtrace:companyId',p_company_id,'rxtrace:plantId',p_plant_id,'rxtrace:operatorId',p_actor_id,'rxtrace:deviceId',p_device_id,
    'rxtrace:requestId',p_request_id,'rxtrace:requestFingerprint',fingerprint,'rxtrace:correctionReason',p_reason
  );
  INSERT INTO public.traceability_events(company_id,event_type,event_time,business_step,disposition,request_id,correlation_id,payload,created_by)
  VALUES(p_company_id,'aggregation',p_event_time,'urn:epcglobal:cbv:bizstep:packing',
    CASE WHEN p_action='ADD' THEN 'urn:epcglobal:cbv:disp:in_progress' ELSE 'urn:epcglobal:cbv:disp:inactive' END,
  p_request_id,p_request_id,event_payload,p_actor_id)
  RETURNING id INTO parent_id;
  RETURN jsonb_build_object('duplicate',false,'event_id',parent_id,'child_count',cardinality(p_child_codes));
END
$function$;

REVOKE ALL ON FUNCTION public.phase1_aggregate_with_event(uuid,text,text,text[],text,text,text,uuid,text,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase1_aggregate_with_event(uuid,text,text,text[],text,text,text,uuid,text,uuid,timestamptz) TO service_role;

COMMIT;
