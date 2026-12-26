-- Reviewed function definitions from the supplied live export; no customer data.
CREATE OR REPLACE FUNCTION public.consume_entitlement(p_company_id uuid, p_metric entitlement_key_enum, p_qty integer, p_request_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_existing jsonb;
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

  IF p_metric NOT IN ('unit', 'box', 'carton', 'pallet') THEN
    RAISE EXCEPTION 'UNSUPPORTED_METRIC';
  END IF;

  SELECT response_json INTO v_existing
  FROM public.entitlement_operation_log e
  WHERE e.company_id = p_company_id
    AND e.operation = 'consume'
    AND e.request_id = p_request_id;

  IF FOUND THEN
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

  RETURN v_response;
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_intent public.payment_intents%rowtype;
  v_quote public.quotes%rowtype;
begin
  if p_razorpay_order_id is null or btrim(p_razorpay_order_id) = '' then
    raise exception 'ORDER_ID_REQUIRED';
  end if;
  if p_razorpay_payment_id is null or btrim(p_razorpay_payment_id) = '' then
    raise exception 'PAYMENT_ID_REQUIRED';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'INVALID_PAYMENT_AMOUNT';
  end if;

  select *
  into v_intent
  from public.payment_intents
  where razorpay_order_id = p_razorpay_order_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = v_intent.quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  if p_amount_paise <> v_quote.final_total_paise then
    raise exception 'PAYMENT_AMOUNT_MISMATCH';
  end if;

  if v_intent.razorpay_payment_id is not null then
    if v_intent.razorpay_payment_id = p_razorpay_payment_id then
      return jsonb_build_object(
        'success', true,
        'duplicate', true,
        'quote_id', v_quote.id,
        'payment_intent_id', v_intent.id
      );
    end if;
    raise exception 'PAYMENT_INTENT_ALREADY_CAPTURED';
  end if;

  update public.payment_intents
  set
    razorpay_payment_id = p_razorpay_payment_id,
    status = 'paid'
  where id = v_intent.id;

  if v_quote.status = 'active' then
    update public.quotes
    set status = 'used'
    where id = v_quote.id;
  end if;

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'quote_id', v_quote.id,
    'payment_intent_id', v_intent.id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer, p_correlation_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
declare
  v_intent public.payment_intents%rowtype;
  v_quote public.quotes%rowtype;
  v_expected_amount integer;
begin
  if p_razorpay_order_id is null or btrim(p_razorpay_order_id) = '' then
    raise exception 'ORDER_ID_REQUIRED';
  end if;
  if p_razorpay_payment_id is null or btrim(p_razorpay_payment_id) = '' then
    raise exception 'PAYMENT_ID_REQUIRED';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'INVALID_PAYMENT_AMOUNT';
  end if;

  select *
  into v_intent
  from public.payment_intents
  where razorpay_order_id = p_razorpay_order_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = v_intent.quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  v_expected_amount := nullif(v_quote.totals_snapshot_json ->> 'final_total_paise', '')::integer;
  if v_expected_amount is null or v_expected_amount <= 0 then
    raise exception 'QUOTE_FINAL_TOTAL_MISSING';
  end if;

  if p_amount_paise <> v_expected_amount then
    raise exception 'PAYMENT_AMOUNT_MISMATCH';
  end if;

  if v_intent.razorpay_payment_id is not null then
    if v_intent.razorpay_payment_id = p_razorpay_payment_id then
      return jsonb_build_object(
        'success', true,
        'duplicate', true,
        'quote_id', v_quote.id,
        'payment_intent_id', v_intent.id,
        'final_total_paise', v_expected_amount
      );
    end if;
    raise exception 'PAYMENT_INTENT_ALREADY_CAPTURED';
  end if;

  update public.payment_intents
  set
    razorpay_payment_id = p_razorpay_payment_id,
    status = 'paid',
    processed_at = now(),
    processed_correlation_id = p_correlation_id,
    updated_at = now()
  where id = v_intent.id;

  return jsonb_build_object(
    'success', true,
    'duplicate', false,
    'quote_id', v_quote.id,
    'payment_intent_id', v_intent.id,
    'final_total_paise', v_expected_amount
  );
end;
$function$;
