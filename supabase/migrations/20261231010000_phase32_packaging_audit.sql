BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.aggregation_sessions DROP CONSTRAINT IF EXISTS aggregation_sessions_status_check;
ALTER TABLE public.aggregation_sessions ADD CONSTRAINT aggregation_sessions_status_check
  CHECK (status IN ('open','paused','reconciled','submitted','cancelled'));
ALTER TABLE public.aggregation_scan_events DROP CONSTRAINT IF EXISTS aggregation_scan_events_scan_status_check;
ALTER TABLE public.aggregation_scan_events ADD CONSTRAINT aggregation_scan_events_scan_status_check
  CHECK (scan_status IN ('accepted','duplicate','wrong_level','wrong_batch','incompatible','already_aggregated','invalid'));

CREATE TABLE IF NOT EXISTS public.aggregation_session_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('pause','resume','cancel')),
  request_id text NOT NULL,
  actor_id uuid NOT NULL,
  device_id text,
  event_time timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,request_id),
  FOREIGN KEY(company_id,session_id) REFERENCES public.aggregation_sessions(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS aggregation_session_events_session_time_idx
  ON public.aggregation_session_events(company_id,session_id,event_time);
ALTER TABLE public.aggregation_session_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.aggregation_session_events FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON TABLE public.aggregation_session_events TO service_role;

CREATE OR REPLACE FUNCTION public.phase1_transition_aggregation_session(
  p_company_id uuid,p_session_id uuid,p_action text,p_request_id text,p_actor_id uuid,p_device_id text,p_event_time timestamptz
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public
AS $function$
DECLARE s public.aggregation_sessions%ROWTYPE; prior public.aggregation_session_events%ROWTYPE; next_status text; event_id uuid;
BEGIN
  IF p_action NOT IN ('pause','resume','cancel') OR nullif(btrim(p_request_id),'') IS NULL OR p_actor_id IS NULL OR p_event_time IS NULL THEN RAISE EXCEPTION 'INVALID_SESSION_TRANSITION'; END IF;
  SELECT * INTO prior FROM public.aggregation_session_events WHERE company_id=p_company_id AND request_id=p_request_id;
  IF FOUND THEN
    IF prior.session_id<>p_session_id OR prior.action<>p_action THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    SELECT * INTO s FROM public.aggregation_sessions WHERE company_id=p_company_id AND id=p_session_id;
    RETURN jsonb_build_object('duplicate',true,'status',s.status,'event_id',prior.id);
  END IF;
  SELECT * INTO s FROM public.aggregation_sessions WHERE company_id=p_company_id AND id=p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'SESSION_NOT_FOUND'; END IF;
  -- Recheck after taking the session lock so concurrent retries observe the
  -- first request's committed audit row and return the same result.
  SELECT * INTO prior FROM public.aggregation_session_events WHERE company_id=p_company_id AND request_id=p_request_id;
  IF FOUND THEN
    IF prior.session_id<>p_session_id OR prior.action<>p_action THEN RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT'; END IF;
    SELECT * INTO s FROM public.aggregation_sessions WHERE company_id=p_company_id AND id=p_session_id;
    RETURN jsonb_build_object('duplicate',true,'status',s.status,'event_id',prior.id);
  END IF;
  IF p_action='pause' AND s.status='open' THEN next_status:='paused';
  ELSIF p_action='resume' AND s.status='paused' THEN next_status:='open';
  ELSIF p_action='cancel' AND s.status IN ('open','paused') THEN next_status:='cancelled';
  ELSE RAISE EXCEPTION 'INVALID_SESSION_STATE'; END IF;
  UPDATE public.aggregation_sessions SET status=next_status,updated_at=p_event_time WHERE company_id=p_company_id AND id=p_session_id;
  INSERT INTO public.aggregation_session_events(company_id,session_id,action,request_id,actor_id,device_id,event_time)
  VALUES(p_company_id,p_session_id,p_action,p_request_id,p_actor_id,p_device_id,p_event_time) RETURNING id INTO event_id;
  RETURN jsonb_build_object('duplicate',false,'status',next_status,'event_id',event_id);
END
$function$;
REVOKE ALL ON FUNCTION public.phase1_transition_aggregation_session(uuid,uuid,text,text,uuid,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase1_transition_aggregation_session(uuid,uuid,text,text,uuid,text,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.phase1_sscc_is_valid(p_sscc text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE STRICT SET search_path=pg_catalog,public
AS $function$
DECLARE total integer:=0; digit_value integer; position_value integer;
BEGIN
  IF p_sscc !~ '^[0-9]{18}$' THEN RETURN false; END IF;
  FOR position_value IN 1..17 LOOP
    digit_value:=substr(p_sscc,18-position_value,1)::integer;
    total:=total+digit_value*CASE WHEN position_value%2=1 THEN 3 ELSE 1 END;
  END LOOP;
  RETURN (10-(total%10))%10=substr(p_sscc,18,1)::integer;
END
$function$;

CREATE OR REPLACE FUNCTION public.phase1_validate_packaging_sscc()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public
AS $function$
BEGIN
  IF NEW.sscc IS NULL THEN RETURN NEW; END IF;
  IF NOT public.phase1_sscc_is_valid(NEW.sscc) THEN RAISE EXCEPTION 'INVALID_SSCC'; END IF;
  IF NEW.sscc_with_ai IS NOT NULL AND NEW.sscc_with_ai<>'(00)'||NEW.sscc THEN RAISE EXCEPTION 'INVALID_SSCC_AI'; END IF;
  PERFORM 1 FROM public.companies WHERE id=NEW.company_id FOR UPDATE;
  IF (TG_TABLE_NAME<>'boxes' AND EXISTS(SELECT 1 FROM public.boxes WHERE company_id=NEW.company_id AND sscc=NEW.sscc AND id IS DISTINCT FROM NEW.id))
    OR (TG_TABLE_NAME<>'cartons' AND EXISTS(SELECT 1 FROM public.cartons WHERE company_id=NEW.company_id AND sscc=NEW.sscc AND id IS DISTINCT FROM NEW.id))
    OR (TG_TABLE_NAME<>'pallets' AND EXISTS(SELECT 1 FROM public.pallets WHERE company_id=NEW.company_id AND sscc=NEW.sscc AND id IS DISTINCT FROM NEW.id))
  THEN RAISE EXCEPTION 'DUPLICATE_SSCC'; END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS phase1_boxes_validate_sscc ON public.boxes;
CREATE TRIGGER phase1_boxes_validate_sscc BEFORE INSERT OR UPDATE OF company_id,sscc,sscc_with_ai ON public.boxes FOR EACH ROW EXECUTE FUNCTION public.phase1_validate_packaging_sscc();
DROP TRIGGER IF EXISTS phase1_cartons_validate_sscc ON public.cartons;
CREATE TRIGGER phase1_cartons_validate_sscc BEFORE INSERT OR UPDATE OF company_id,sscc,sscc_with_ai ON public.cartons FOR EACH ROW EXECUTE FUNCTION public.phase1_validate_packaging_sscc();
DROP TRIGGER IF EXISTS phase1_pallets_validate_sscc ON public.pallets;
CREATE TRIGGER phase1_pallets_validate_sscc BEFORE INSERT OR UPDATE OF company_id,sscc,sscc_with_ai ON public.pallets FOR EACH ROW EXECUTE FUNCTION public.phase1_validate_packaging_sscc();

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
      EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND (nullif(btrim(gtin),'''') IS NULL OR nullif(btrim(batch),'''') IS NULL OR nullif(btrim(expiry),'''') IS NULL)',child_table,child_code_column)
        INTO mismatch_count USING p_company_id,p_child_codes;
      IF mismatch_count>0 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
      EXECUTE format('SELECT count(DISTINCT (gtin,batch,expiry)) FROM public.%I WHERE company_id=$1 AND %I=ANY($2)',child_table,child_code_column)
        INTO mismatch_count USING p_company_id,p_child_codes;
      IF mismatch_count<>1 THEN RAISE EXCEPTION 'INCOMPATIBLE_PRODUCT'; END IF;
      EXECUTE format('SELECT count(*) FROM public.%I unit JOIN public.unit_sku_master master ON master.id=unit.unit_sku_master_id AND master.company_id=unit.company_id WHERE unit.company_id=$1 AND unit.%I=ANY($2) AND (unit.gtin IS DISTINCT FROM master.gtin OR unit.batch IS DISTINCT FROM master.batch OR btrim(unit.expiry)<>to_char(master.expiry,''YYYY-MM-DD''))',child_table,child_code_column)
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
        LEFT JOIN public.shipment_pallets sp ON sp.company_id=b.company_id AND sp.pallet_id=COALESCE(c.pallet_id,b.pallet_id)
        WHERE b.company_id=p_company_id AND b.id=parent_id AND sp.id IS NOT NULL
      )) OR (p_level='box' AND EXISTS (
        SELECT 1 FROM public.cartons c LEFT JOIN public.shipment_pallets sp ON sp.company_id=c.company_id AND sp.pallet_id=c.pallet_id
        WHERE c.company_id=p_company_id AND c.id=parent_id AND sp.id IS NOT NULL
      )) OR (p_level='carton' AND EXISTS (
        SELECT 1 FROM public.shipment_pallets sp WHERE sp.company_id=p_company_id AND sp.pallet_id=parent_id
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
