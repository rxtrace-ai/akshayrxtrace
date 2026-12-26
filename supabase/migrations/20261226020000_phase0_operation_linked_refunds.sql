-- Preserve the verified consumer's base-first/FIFO top-up rules.
-- Only new consumptions get source manifests; historical debits are not inferred.
BEGIN;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.consume_entitlement(uuid,public.entitlement_key_enum,integer,text)'::regprocedure
    AND md5(prosrc) IN ('c1f1368ddd2aa2e44de29e25eb522c08','d73f01ee84d36ef39f49dd26869a4012')) THEN
    RAISE EXCEPTION 'Phase 0 consumer differs from reviewed export; review before replacing';
  END IF;
END $$;

CREATE TABLE public.entitlement_consumption_sources (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  request_id text NOT NULL,
  metric text NOT NULL CHECK (metric IN ('unit','box','carton','pallet')),
  quantity integer NOT NULL CHECK (quantity > 0),
  metric_type text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  sources jsonb NOT NULL CHECK (jsonb_typeof(sources) = 'array'),
  refunded_quantity integer NOT NULL DEFAULT 0 CHECK (refunded_quantity >= 0 AND refunded_quantity <= quantity),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, request_id)
);
CREATE TABLE public.entitlement_refunds (
  company_id uuid NOT NULL,
  request_id text NOT NULL,
  consumption_request_id text NOT NULL,
  metric text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  response_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, request_id),
  FOREIGN KEY (company_id,consumption_request_id) REFERENCES public.entitlement_consumption_sources(company_id,request_id)
);
ALTER TABLE public.entitlement_consumption_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.entitlement_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.entitlement_consumption_sources, public.entitlement_refunds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.entitlement_consumption_sources, public.entitlement_refunds TO service_role;

CREATE OR REPLACE FUNCTION public.consume_entitlement(p_company_id uuid, p_metric entitlement_key_enum, p_qty integer, p_request_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_existing jsonb;
  v_sources jsonb := '[]'::jsonb;
  v_snapshot jsonb;
  v_state text;
  v_remaining_before bigint;
  v_remaining_after bigint;
  v_base_limit int;
  v_base_used int;
  v_topup_to_consume bigint;
  v_base_to_consume int;
  v_metric_type text;
  v_period_start date;
  v_period_end date;
  v_left bigint;
  v_topup_row record;
  v_response jsonb;
BEGIN
  IF p_request_id IS NULL OR btrim(p_request_id) = '' THEN
    RAISE EXCEPTION 'MISSING_REQUEST_ID';
  END IF;

  IF p_qty IS NULL OR p_qty <= 0 THEN
    RAISE EXCEPTION 'INVALID_QUANTITY';
  END IF;

  IF p_metric IS NULL OR p_metric NOT IN ('unit', 'box', 'carton', 'pallet') THEN
    RAISE EXCEPTION 'UNSUPPORTED_METRIC';
  END IF;

  SELECT response_json INTO v_existing
  FROM public.entitlement_operation_log e
  WHERE e.company_id = p_company_id
    AND e.operation = 'consume'
    AND e.request_id = p_request_id;

  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.entitlement_operation_log
      WHERE company_id = p_company_id AND operation = 'consume' AND request_id = p_request_id
        AND metric = p_metric::text AND quantity = p_qty) THEN
      RAISE EXCEPTION 'REQUEST_PAYLOAD_MISMATCH';
    END IF;
    RETURN v_existing;
  END IF;

  PERFORM 1 FROM public.companies c WHERE c.id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  SELECT response_json INTO v_existing
  FROM public.entitlement_operation_log e
  WHERE e.company_id = p_company_id
    AND e.operation = 'consume'
    AND e.request_id = p_request_id;

  IF FOUND THEN
    IF NOT EXISTS (SELECT 1 FROM public.entitlement_operation_log
      WHERE company_id = p_company_id AND operation = 'consume' AND request_id = p_request_id
        AND metric = p_metric::text AND quantity = p_qty) THEN
      RAISE EXCEPTION 'REQUEST_PAYLOAD_MISMATCH';
    END IF;
    RETURN v_existing;
  END IF;

  v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
  v_state := coalesce(v_snapshot->>'state', 'NO_ACTIVE_SUBSCRIPTION');

  IF v_state = 'TRIAL_EXPIRED' THEN
    RAISE EXCEPTION 'TRIAL_EXPIRED';
  END IF;
  IF v_state = 'NO_ACTIVE_SUBSCRIPTION' THEN
    RAISE EXCEPTION 'NO_ACTIVE_SUBSCRIPTION';
  END IF;

  v_remaining_before := coalesce((v_snapshot #>> ARRAY['remaining', p_metric::text])::bigint, 0);
  IF v_remaining_before < p_qty THEN
    RAISE EXCEPTION 'QUOTA_EXCEEDED';
  END IF;

  v_base_limit := coalesce((v_snapshot #>> ARRAY['limits', p_metric::text])::int, 0);
  v_base_used := coalesce((v_snapshot #>> ARRAY['usage', p_metric::text])::int, 0);
  v_base_to_consume := least(greatest(v_base_limit - v_base_used, 0), p_qty);
  v_topup_to_consume := p_qty - v_base_to_consume;

  v_metric_type := CASE
    WHEN p_metric = 'unit' THEN 'UNIT'
    WHEN p_metric = 'box' THEN 'BOX'
    WHEN p_metric = 'carton' THEN 'CARTON'
    WHEN p_metric = 'pallet' THEN 'SSCC'
  END;

  v_period_start := coalesce((v_snapshot->>'period_start')::date, current_date);
  v_period_end := coalesce((v_snapshot->>'period_end')::date, current_date);

  -- Base quota consumption:
  -- - Always update usage_counters for the current period_start (authoritative quota state).
  -- - Optionally log usage_events for audit (if table exists).
  IF v_base_to_consume > 0 THEN
    v_sources := v_sources || jsonb_build_array(jsonb_build_object('kind','base','quantity',v_base_to_consume));
    INSERT INTO public.usage_counters (
      company_id,
      metric_type,
      period_start,
      period_end,
      used_quantity
    )
    VALUES (
      p_company_id,
      v_metric_type,
      v_period_start,
      v_period_end,
      v_base_to_consume
    )
    ON CONFLICT (company_id, metric_type, period_start)
    DO UPDATE
      SET used_quantity = public.usage_counters.used_quantity + EXCLUDED.used_quantity,
          period_end = EXCLUDED.period_end,
          updated_at = now();

    IF to_regclass('public.usage_events') IS NOT NULL THEN
      INSERT INTO public.usage_events (
        company_id,
        metric_type,
        quantity,
        source,
        reference_id,
        created_at
      )
      VALUES (
        p_company_id,
        v_metric_type,
        v_base_to_consume,
        'api',
        p_request_id,
        now()
      );
    END IF;
  END IF;

  v_left := v_topup_to_consume;
  IF v_left > 0 THEN
    FOR v_topup_row IN
      SELECT cat.id, cat.purchased_quantity, cat.consumed_quantity
      FROM public.company_addon_topups cat
      WHERE cat.company_id = p_company_id
        AND cat.entitlement_key = p_metric
        AND cat.status IN ('paid', 'consumed')
        AND cat.purchased_quantity > cat.consumed_quantity
      ORDER BY cat.created_at, cat.id
      FOR UPDATE
    LOOP
      EXIT WHEN v_left <= 0;
      v_sources := v_sources || jsonb_build_array(jsonb_build_object(
        'kind','topup','id',v_topup_row.id,
        'quantity',least(v_left, v_topup_row.purchased_quantity - v_topup_row.consumed_quantity)));
      UPDATE public.company_addon_topups
      SET
        consumed_quantity = consumed_quantity + least(v_left, purchased_quantity - consumed_quantity),
        status = CASE
          WHEN consumed_quantity + least(v_left, purchased_quantity - consumed_quantity) >= purchased_quantity THEN 'consumed'
          ELSE status
        END,
        updated_at = now()
      WHERE id = v_topup_row.id;

      v_left := v_left - least(v_left, v_topup_row.purchased_quantity - v_topup_row.consumed_quantity);
    END LOOP;

    IF v_left > 0 THEN
      RAISE EXCEPTION 'QUOTA_EXCEEDED';
    END IF;
  END IF;

  v_remaining_after := v_remaining_before - p_qty;
  v_response := jsonb_build_object(
    'ok', true,
    'metric', p_metric,
    'consumed', p_qty,
    'remaining', greatest(v_remaining_after, 0),
    'base_consumed', v_base_to_consume,
    'topup_consumed', v_topup_to_consume
  );

  INSERT INTO public.entitlement_operation_log (
    company_id,
    operation,
    request_id,
    metric,
    quantity,
    response_json
  )
  VALUES (
    p_company_id,
    'consume',
    p_request_id,
    p_metric,
    p_qty,
    v_response
  );

  INSERT INTO public.entitlement_consumption_sources
    (company_id, request_id, metric, quantity, metric_type, period_start, period_end, sources)
  VALUES (p_company_id,p_request_id,p_metric::text,p_qty,v_metric_type,v_period_start,v_period_end,v_sources);

  RETURN v_response;
END;
$function$;

-- Server callers must supply their authenticated company and the original debit ID.
-- ACLs are the trusted-server boundary; no client-supplied actor grants access.
CREATE FUNCTION public.refund_entitlement(
  p_company_id uuid, p_metric public.entitlement_key_enum, p_qty integer,
  p_request_id text, p_consumption_request_id text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_debit public.entitlement_consumption_sources%ROWTYPE;
  v_prior public.entitlement_refunds%ROWTYPE;
  v_source record;
  v_skip integer;
  v_left integer := p_qty;
  v_take integer;
  v_available integer;
  v_base integer := 0;
  v_topup integer := 0;
  v_response jsonb;
  v_snapshot jsonb;
BEGIN
  IF p_qty IS NULL OR p_qty <= 0 OR p_metric IS NULL THEN
    RAISE EXCEPTION 'INVALID_REFUND_INPUT';
  END IF;
  IF nullif(btrim(p_request_id),'') IS NULL OR nullif(btrim(p_consumption_request_id),'') IS NULL THEN
    RAISE EXCEPTION 'MISSING_REQUEST_ID';
  END IF;
  -- Same lock order as consume_entitlement; serializes all debits/refunds per company.
  PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;
  SELECT * INTO v_prior FROM public.entitlement_refunds
    WHERE company_id = p_company_id AND request_id = p_request_id;
  IF FOUND THEN
    IF v_prior.consumption_request_id <> p_consumption_request_id
      OR v_prior.metric <> p_metric::text OR v_prior.quantity <> p_qty THEN
      RAISE EXCEPTION 'REQUEST_PAYLOAD_MISMATCH';
    END IF;
    RETURN v_prior.response_json;
  END IF;
  SELECT * INTO v_debit FROM public.entitlement_consumption_sources
    WHERE company_id = p_company_id AND request_id = p_consumption_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_SOURCE_UNAVAILABLE'; END IF;
  IF v_debit.metric <> p_metric::text THEN RAISE EXCEPTION 'REFUND_METRIC_MISMATCH'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.entitlement_operation_log
    WHERE company_id = p_company_id AND operation = 'consume' AND request_id = p_consumption_request_id
      AND metric = p_metric::text AND quantity = v_debit.quantity) THEN
    RAISE EXCEPTION 'REFUND_SOURCE_UNAVAILABLE';
  END IF;
  IF p_qty > v_debit.quantity - v_debit.refunded_quantity THEN
    RAISE EXCEPTION 'REFUND_EXCEEDS_CONSUMPTION';
  END IF;

  -- Reverse exact sources, newest top-up first, then base. Skip already reversed units.
  v_skip := v_debit.refunded_quantity;
  FOR v_source IN SELECT value FROM jsonb_array_elements(v_debit.sources) WITH ORDINALITY s(value,n) ORDER BY n DESC LOOP
    v_available := (v_source.value->>'quantity')::integer;
    IF v_skip >= v_available THEN v_skip := v_skip - v_available; CONTINUE; END IF;
    v_available := v_available - v_skip;
    v_skip := 0;
    v_take := least(v_left,v_available);
    IF v_source.value->>'kind' = 'base' THEN
      -- Never credit another period or rewrite closed-period usage automatically.
      v_snapshot := public.get_company_entitlement_snapshot(p_company_id, now());
      IF current_date < v_debit.period_start OR current_date > v_debit.period_end
        OR coalesce((v_snapshot->>'period_start')::date,current_date) <> v_debit.period_start
        OR coalesce((v_snapshot->>'period_end')::date,current_date) <> v_debit.period_end
        OR coalesce(v_snapshot->>'state','NO_ACTIVE_SUBSCRIPTION') IN ('NO_ACTIVE_SUBSCRIPTION','TRIAL_EXPIRED') THEN
        RAISE EXCEPTION 'REFUND_PERIOD_CLOSED';
      END IF;
      UPDATE public.usage_counters SET used_quantity = used_quantity - v_take, updated_at = now()
        WHERE company_id = p_company_id AND metric_type = v_debit.metric_type
          AND period_start = v_debit.period_start AND period_end = v_debit.period_end
          AND used_quantity >= v_take;
      IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_COUNTER_RECONCILIATION_REQUIRED'; END IF;
      v_base := v_base + v_take;
    ELSIF v_source.value->>'kind' = 'topup' THEN
      UPDATE public.company_addon_topups
        SET consumed_quantity = consumed_quantity - v_take,
          status = CASE WHEN status = 'consumed' THEN 'paid' ELSE status END, updated_at = now()
        WHERE id = (v_source.value->>'id')::uuid AND company_id = p_company_id
          AND entitlement_key = p_metric AND consumed_quantity >= v_take
          AND status IN ('paid','consumed') AND (expires_at IS NULL OR expires_at > now());
      IF NOT FOUND THEN RAISE EXCEPTION 'REFUND_TOPUP_RECONCILIATION_REQUIRED'; END IF;
      v_topup := v_topup + v_take;
    ELSE
      RAISE EXCEPTION 'REFUND_SOURCE_INVALID';
    END IF;
    v_left := v_left - v_take;
    EXIT WHEN v_left = 0;
  END LOOP;
  IF v_left <> 0 THEN RAISE EXCEPTION 'REFUND_SOURCE_INVALID'; END IF;
  UPDATE public.entitlement_consumption_sources
    SET refunded_quantity = refunded_quantity + p_qty
    WHERE company_id = p_company_id AND request_id = p_consumption_request_id;
  v_response := jsonb_build_object('ok',true,'metric',p_metric,'refunded',p_qty,
    'base_refunded',v_base,'topup_refunded',v_topup,'consumption_request_id',p_consumption_request_id);
  INSERT INTO public.entitlement_refunds(company_id,request_id,consumption_request_id,metric,quantity,response_json)
    VALUES(p_company_id,p_request_id,p_consumption_request_id,p_metric::text,p_qty,v_response);
  INSERT INTO public.entitlement_operation_log(company_id,operation,request_id,metric,quantity,response_json)
    VALUES(p_company_id,'refund',p_request_id,p_metric::text,p_qty,v_response);
  RETURN v_response;
END;
$$;
REVOKE ALL ON FUNCTION public.consume_entitlement(uuid,public.entitlement_key_enum,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_entitlement(uuid,public.entitlement_key_enum,integer,text) TO service_role;
REVOKE ALL ON FUNCTION public.refund_entitlement(uuid,public.entitlement_key_enum,integer,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_entitlement(uuid,public.entitlement_key_enum,integer,text,text) TO service_role;
COMMIT;
