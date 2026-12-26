-- Forward compatibility corrections based on supplied live bodies/catalog.
-- No plan/price changes, no historical counter reset and no deletion of legacy objects.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.activate_handset_v2(text, text, text, text, text, uuid)'::regprocedure AND md5(replace(prosrc,E'\r\n',E'\n'))='81b5cb5cdc8d260b6a3f67fe261f1cc2') THEN
 RAISE EXCEPTION 'Phase 0 activate_handset_v2 differs from reviewed export'; END IF;
END $$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.finalize_paid_quote(uuid, uuid, uuid, text)'::regprocedure AND md5(replace(prosrc,E'\r\n',E'\n'))='6642abf40001e8132e2a6ea725081eeb') THEN
 RAISE EXCEPTION 'Phase 0 finalize_paid_quote differs from reviewed export'; END IF;
END $$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.full_trace_hierarchy(uuid, text)'::regprocedure AND md5(replace(prosrc,E'\r\n',E'\n'))='5b2a36ff6bfa4bbfa351993082f1830e') THEN
 RAISE EXCEPTION 'Phase 0 full_trace_hierarchy differs from reviewed export'; END IF;
END $$;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid='public.process_razorpay_webhook_event(text, text, jsonb, text)'::regprocedure AND md5(replace(prosrc,E'\r\n',E'\n'))='b41494c01588458c27f15a8211677ef1') THEN
 RAISE EXCEPTION 'Phase 0 process_razorpay_webhook_event differs from reviewed export'; END IF;
END $$;

ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS payload_json jsonb,
  ADD COLUMN IF NOT EXISTS correlation_id text,
  ADD COLUMN IF NOT EXISTS received_at timestamptz,
  ADD COLUMN IF NOT EXISTS processed_at timestamptz,
  ADD COLUMN IF NOT EXISTS processing_status text,
  ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS error_message text;
-- Preserve legacy payload/processed fields; do not invent historical processed timestamps.
UPDATE public.webhook_events SET payload_json=coalesce(payload_json,payload),
  received_at=coalesce(received_at,created_at),
  processing_status=coalesce(processing_status,CASE WHEN processed THEN 'processed' ELSE 'received' END)
WHERE payload_json IS NULL OR received_at IS NULL OR processing_status IS NULL;
CREATE FUNCTION public.phase0_sync_webhook_fields() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.payload_json:=coalesce(NEW.payload_json,NEW.payload,'{}'::jsonb);
    NEW.payload:=NEW.payload_json;
    NEW.processing_status:=coalesce(NEW.processing_status,CASE WHEN NEW.processed THEN 'processed' ELSE 'received' END);
  ELSE
    IF NEW.payload_json IS DISTINCT FROM OLD.payload_json THEN NEW.payload:=NEW.payload_json;
    ELSIF NEW.payload IS DISTINCT FROM OLD.payload THEN NEW.payload_json:=NEW.payload; END IF;
    IF NEW.processing_status IS NOT DISTINCT FROM OLD.processing_status AND NEW.processed IS DISTINCT FROM OLD.processed THEN
      NEW.processing_status:=CASE WHEN NEW.processed THEN 'processed' ELSE 'received' END;
    END IF;
  END IF;
  NEW.processed:=NEW.processing_status='processed';
  NEW.received_at:=coalesce(NEW.received_at,NEW.created_at,now());
  RETURN NEW;
END $$;
CREATE TRIGGER phase0_webhook_field_compatibility BEFORE INSERT OR UPDATE ON public.webhook_events
FOR EACH ROW EXECUTE FUNCTION public.phase0_sync_webhook_fields();
REVOKE ALL ON FUNCTION public.phase0_sync_webhook_fields() FROM PUBLIC,anon,authenticated;

-- Compatibility entry point still required by exported finalization and webhook bodies.
-- Callers already set subscription periods. This routine never rewinds them or zeros usage.
CREATE FUNCTION public.apply_cycle_reset(p_company_id uuid,p_new_period_start timestamptz,p_new_period_end timestamptz)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_request text; v_result jsonb;
BEGIN
  IF p_new_period_start IS NULL OR p_new_period_end IS NULL OR p_new_period_end<=p_new_period_start THEN
    RAISE EXCEPTION 'INVALID_CYCLE_PERIOD';
  END IF;
  PERFORM 1 FROM public.companies WHERE id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMPANY_NOT_FOUND'; END IF;
  IF p_new_period_start>now() OR p_new_period_end<=now() OR NOT EXISTS (
    SELECT 1 FROM public.company_subscriptions WHERE company_id=p_company_id
      AND current_period_start=p_new_period_start AND current_period_end=p_new_period_end
      AND lower(status::text) IN ('active','authenticated','pending','paused','past_due')
  ) THEN RAISE EXCEPTION 'CYCLE_NOT_CURRENT'; END IF;
  v_request:='cycle:'||extract(epoch FROM p_new_period_start)::text||':'||extract(epoch FROM p_new_period_end)::text;
  SELECT response_json INTO v_result FROM public.entitlement_operation_log
    WHERE company_id=p_company_id AND operation='cycle_reset' AND request_id=v_request;
  IF FOUND THEN RETURN v_result; END IF;
  INSERT INTO public.usage_counters(company_id,metric_type,period_start,period_end,used_quantity)
    SELECT p_company_id,metric,p_new_period_start::date,p_new_period_end::date,0
    FROM unnest(ARRAY['UNIT','BOX','CARTON','SSCC']) metric
    ON CONFLICT (company_id,metric_type,period_start) DO NOTHING;
  v_result:=jsonb_build_object('ok',true,'company_id',p_company_id,'period_start',p_new_period_start,'period_end',p_new_period_end);
  INSERT INTO public.entitlement_operation_log(company_id,operation,request_id,metric,quantity,response_json)
    VALUES(p_company_id,'cycle_reset',v_request,'all',0,v_result);
  RETURN v_result;
END $$;
REVOKE ALL ON FUNCTION public.apply_cycle_reset(uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apply_cycle_reset(uuid,timestamptz,timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.process_razorpay_webhook_event(p_event_id text, p_event_type text, p_payload jsonb, p_correlation_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO pg_catalog,public,extensions,pg_temp
AS $function$
DECLARE
  v_webhook_id uuid;
  v_event public.webhook_events%ROWTYPE;

  v_order_id text;
  v_payment_id text;
  v_order_row record;

  v_company_id uuid;
  v_amount numeric;
  v_wallet_tx record;

  v_subscription_id text;
  v_subscription_event text;
  v_subscription_status text;
  v_subscription_entity jsonb;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_plan_template_id uuid;
  v_plan_version_id uuid;
  v_checkout_session_id uuid;
  v_checkout_session public.checkout_sessions%ROWTYPE;

  v_invoice_id text;
  v_invoice_entity jsonb;
  v_invoice_status text;
  v_invoice_paid_at timestamptz;
  v_invoice_pdf_url text;

  v_result jsonb := '{}'::jsonb;
  v_now timestamptz := now();
BEGIN
  IF p_event_id IS NULL OR btrim(p_event_id) = '' THEN
    RAISE EXCEPTION 'INVALID_EVENT_ID';
  END IF;

  INSERT INTO public.webhook_events (
    event_id,
    event_type,
    payload_json,
    correlation_id,
    received_at,
    processing_status,
    retry_count
  )
  VALUES (
    p_event_id,
    coalesce(nullif(btrim(p_event_type), ''), 'unknown'),
    coalesce(p_payload, '{}'::jsonb),
    p_correlation_id,
    v_now,
    'received',
    0
  )
  ON CONFLICT (event_id) DO NOTHING
  RETURNING id INTO v_webhook_id;

  IF v_webhook_id IS NULL THEN
    SELECT * INTO v_event FROM public.webhook_events WHERE event_id=p_event_id FOR UPDATE;
    IF v_event.event_type IS DISTINCT FROM coalesce(nullif(btrim(p_event_type),''),'unknown')
      OR coalesce(v_event.payload_json,v_event.payload,'{}'::jsonb) IS DISTINCT FROM coalesce(p_payload,'{}'::jsonb) THEN
      RAISE EXCEPTION 'EVENT_PAYLOAD_MISMATCH';
    END IF;
    IF v_event.processing_status='processed' THEN
      RETURN jsonb_build_object('success',true,'duplicate',true);
    END IF;
    v_webhook_id:=v_event.id;
    UPDATE public.webhook_events SET retry_count=retry_count+1 WHERE id=v_webhook_id;
  END IF;

  -- Preserve the event row outside the financial subtransaction on failure.
  BEGIN

  UPDATE public.webhook_events
  SET processing_status = 'processing'
  WHERE id = v_webhook_id;

  -- =========================================================
  -- Subscription lifecycle events
  -- =========================================================
  IF p_event_type LIKE 'subscription.%' THEN
    v_subscription_id := p_payload #>> '{payload,subscription,entity,id}';
    v_subscription_entity := coalesce(p_payload #> '{payload,subscription,entity}', '{}'::jsonb);
    v_subscription_event := lower(coalesce(nullif(split_part(p_event_type, '.', 2), ''), 'unknown'));

    v_subscription_status := CASE v_subscription_event
      WHEN 'authenticated' THEN 'authenticated'
      WHEN 'activated' THEN 'active'
      WHEN 'charged' THEN 'active'
      WHEN 'paused' THEN 'paused'
      WHEN 'resumed' THEN 'active'
      WHEN 'cancelled' THEN 'cancelled'
      WHEN 'completed' THEN 'completed'
      ELSE 'pending'
    END;

    IF v_subscription_id IS NOT NULL AND btrim(v_subscription_id) <> '' THEN
      -- Prefer session linkage (combined checkout), fallback to existing subscription.
      SELECT cs.id, cs.company_id
      INTO v_checkout_session_id, v_company_id
      FROM public.checkout_sessions cs
      WHERE cs.provider_subscription_id = v_subscription_id
      ORDER BY cs.created_at DESC
      LIMIT 1;

      IF v_company_id IS NULL THEN
        SELECT csub.company_id
        INTO v_company_id
        FROM public.company_subscriptions csub
        WHERE csub.razorpay_subscription_id = v_subscription_id
        ORDER BY csub.updated_at DESC, csub.created_at DESC
        LIMIT 1;
      END IF;

      IF v_company_id IS NOT NULL THEN
        v_plan_template_id := NULL;
        v_plan_version_id := NULL;
        IF v_checkout_session_id IS NOT NULL THEN
          SELECT cs.*
          INTO v_checkout_session
          FROM public.checkout_sessions cs
          WHERE cs.provider_subscription_id = v_subscription_id
          ORDER BY cs.created_at DESC
          LIMIT 1;
          v_plan_template_id := (v_checkout_session).selected_plan_template_id;
          v_plan_version_id := (v_checkout_session).selected_plan_version_id;
        END IF;

        -- Period timestamps (epoch seconds)
        v_period_start := NULL;
        v_period_end := NULL;
        BEGIN
          IF (v_subscription_entity ? 'current_start') THEN
            v_period_start := to_timestamp((v_subscription_entity #>> '{current_start}')::bigint);
          ELSIF (v_subscription_entity ? 'current_period_start') THEN
            v_period_start := to_timestamp((v_subscription_entity #>> '{current_period_start}')::bigint);
          END IF;
        EXCEPTION WHEN others THEN
          v_period_start := NULL;
        END;
        BEGIN
          IF (v_subscription_entity ? 'current_end') THEN
            v_period_end := to_timestamp((v_subscription_entity #>> '{current_end}')::bigint);
          ELSIF (v_subscription_entity ? 'current_period_end') THEN
            v_period_end := to_timestamp((v_subscription_entity #>> '{current_period_end}')::bigint);
          END IF;
        EXCEPTION WHEN others THEN
          v_period_end := NULL;
        END;

        -- Upsert canonical company subscription.
        UPDATE public.company_subscriptions
        SET
          status = v_subscription_status,
          plan_template_id = COALESCE(v_plan_template_id, plan_template_id),
          plan_version_id = COALESCE(v_plan_version_id, plan_version_id),
          razorpay_subscription_id = COALESCE(NULLIF(v_subscription_id, ''), razorpay_subscription_id),
          current_period_start = COALESCE(v_period_start, current_period_start),
          current_period_end = COALESCE(v_period_end, current_period_end),
          next_billing_at = COALESCE(v_period_end, next_billing_at),
          activated_at = CASE
            WHEN activated_at IS NOT NULL THEN activated_at
            WHEN v_subscription_status = 'active' THEN v_now
            ELSE NULL
          END,
          metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object('last_event_id', p_event_id, 'last_event_type', p_event_type),
          updated_at = v_now
        WHERE company_id = v_company_id
          AND (razorpay_subscription_id IS NULL OR razorpay_subscription_id = v_subscription_id);

        IF NOT FOUND THEN
          INSERT INTO public.company_subscriptions (
            company_id,
            status,
            plan_template_id,
            plan_version_id,
            razorpay_subscription_id,
            current_period_start,
            current_period_end,
            next_billing_at,
            activated_at,
            metadata,
            created_at,
            updated_at
          )
          VALUES (
            v_company_id,
            v_subscription_status,
            v_plan_template_id,
            v_plan_version_id,
            v_subscription_id,
            v_period_start,
            v_period_end,
            v_period_end,
            CASE WHEN v_subscription_status = 'active' THEN v_now ELSE NULL END,
            jsonb_build_object('last_event_id', p_event_id, 'last_event_type', p_event_type),
            v_now,
            v_now
          );
        END IF;

        -- Apply recurring structural add-ons from the locked quote (checkout session).
        IF (v_checkout_session).id IS NOT NULL AND (v_checkout_session).quote_payload_json ? 'structural_addons' THEN
          INSERT INTO public.company_addon_subscriptions (
            company_id,
            addon_id,
            quantity,
            status,
            checkout_session_id,
            starts_at,
            metadata,
            created_at,
            updated_at
          )
          SELECT
            v_company_id,
            (line->>'addon_id')::uuid,
            GREATEST((line->>'quantity')::int, 1),
            'active',
            (v_checkout_session).id,
            v_now,
            jsonb_build_object('event_id', p_event_id, 'event_type', p_event_type),
            v_now,
            v_now
          FROM jsonb_array_elements(coalesce((v_checkout_session).quote_payload_json->'structural_addons', '[]'::jsonb)) AS line
          ON CONFLICT (company_id, addon_id, checkout_session_id) DO UPDATE
            SET quantity = EXCLUDED.quantity,
                status = 'active',
                updated_at = v_now;
        END IF;

        -- Reset base usage counters when a valid new period exists.
        IF v_subscription_status = 'active' AND v_period_start IS NOT NULL AND v_period_end IS NOT NULL AND v_period_end > v_period_start THEN
          PERFORM public.apply_cycle_reset(v_company_id, v_period_start, v_period_end);
        END IF;

        -- Audit: subscription activated/updated.
        IF to_regclass('public.audit_logs') IS NOT NULL THEN
          INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
          VALUES (
            CASE WHEN v_subscription_status = 'active' THEN 'SUBSCRIPTION_ACTIVATED' ELSE 'SUBSCRIPTION_UPDATED' END,
            v_company_id,
            'razorpay',
            'success',
            jsonb_build_object(
              'subscription_id', v_subscription_id,
              'status', v_subscription_status,
              'event_id', p_event_id,
              'event_type', p_event_type
            ),
            v_now
          );
        END IF;

        -- Advance combined checkout session state (if present).
        IF v_checkout_session_id IS NOT NULL THEN
          UPDATE public.checkout_sessions
          SET
            status = CASE
              WHEN topup_payload_json IS NULL THEN 'completed'::public.checkout_session_status_enum
              ELSE 'subscription_paid'::public.checkout_session_status_enum
            END,
            completed_at = CASE WHEN topup_payload_json IS NULL THEN v_now ELSE completed_at END,
            updated_at = v_now
          WHERE id = v_checkout_session_id
            AND status IN ('created', 'quote_locked', 'subscription_initiated', 'failed', 'cancelled', 'expired', 'partial_success');
        END IF;

        v_result := v_result || jsonb_build_object(
          'subscription', jsonb_build_object(
            'subscription_id', v_subscription_id,
            'status', v_subscription_status,
            'company_id', v_company_id
          )
        );
      END IF;
    END IF;
  END IF;

  -- =========================================================
  -- Invoice events (subscription invoices)
  -- =========================================================
  IF p_event_type IN ('invoice.paid', 'invoice.payment_failed') THEN
    v_invoice_entity := coalesce(p_payload #> '{payload,invoice,entity}', '{}'::jsonb);
    v_invoice_id := v_invoice_entity #>> '{id}';
    v_subscription_id := coalesce(v_invoice_entity #>> '{subscription_id}', v_invoice_entity #>> '{subscription}');

    v_invoice_status := CASE
      WHEN p_event_type = 'invoice.paid' THEN 'paid'
      WHEN p_event_type = 'invoice.payment_failed' THEN 'payment_failed'
      ELSE 'issued'
    END;

    v_invoice_pdf_url := v_invoice_entity #>> '{short_url}';
    IF v_invoice_pdf_url IS NULL OR btrim(v_invoice_pdf_url) = '' THEN
      v_invoice_pdf_url := v_invoice_entity #>> '{invoice_pdf}';
    END IF;

    v_invoice_paid_at := NULL;
    BEGIN
      IF (v_invoice_entity ? 'paid_at') THEN
        v_invoice_paid_at := to_timestamp((v_invoice_entity #>> '{paid_at}')::bigint);
      END IF;
    EXCEPTION WHEN others THEN
      v_invoice_paid_at := NULL;
    END;

    IF v_subscription_id IS NOT NULL AND btrim(v_subscription_id) <> '' THEN
      SELECT csub.company_id INTO v_company_id
      FROM public.company_subscriptions csub
      WHERE csub.razorpay_subscription_id = v_subscription_id
      ORDER BY csub.updated_at DESC, csub.created_at DESC
      LIMIT 1;
    END IF;

    IF v_company_id IS NOT NULL AND v_invoice_id IS NOT NULL AND btrim(v_invoice_id) <> '' THEN
      INSERT INTO public.billing_invoices (
        company_id,
        invoice_type,
        status,
        provider,
        provider_invoice_id,
        provider_subscription_id,
        provider_payment_id,
        invoice_pdf_url,
        issued_at,
        paid_at,
        metadata,
        updated_at
      )
      VALUES (
        v_company_id,
        'subscription',
        v_invoice_status,
        'razorpay',
        v_invoice_id,
        v_subscription_id,
        v_invoice_entity #>> '{payment_id}',
        v_invoice_pdf_url,
        v_now,
        v_invoice_paid_at,
        jsonb_build_object('event_id', p_event_id, 'event_type', p_event_type),
        v_now
      )
      ON CONFLICT (provider, provider_invoice_id) WHERE provider_invoice_id IS NOT NULL DO NOTHING;
      -- Invoices are immutable in the live schema. Identical delivery is a no-op;
      -- conflicting lifecycle transitions require explicit financial reconciliation.
      IF EXISTS (SELECT 1 FROM public.billing_invoices
        WHERE provider='razorpay' AND provider_invoice_id=v_invoice_id
          AND (company_id IS DISTINCT FROM v_company_id OR status IS DISTINCT FROM v_invoice_status)) THEN
        RAISE EXCEPTION 'INVOICE_RECONCILIATION_REQUIRED';
      END IF;

      IF to_regclass('public.audit_logs') IS NOT NULL THEN
        INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
        VALUES (
          'INVOICE_RECORDED',
          v_company_id,
          'razorpay',
          'success',
          jsonb_build_object('invoice_id', v_invoice_id, 'status', v_invoice_status, 'event_id', p_event_id),
          v_now
        );
      END IF;

      v_result := v_result || jsonb_build_object(
        'invoice', jsonb_build_object(
          'invoice_id', v_invoice_id,
          'status', v_invoice_status,
          'company_id', v_company_id
        )
      );
    END IF;
  END IF;

  -- =========================================================
  -- Order / payment events (top-up leg + wallet topups)
  -- =========================================================
  IF p_event_type IN ('order.paid', 'payment.captured') THEN
    v_order_id := COALESCE(
      p_payload #>> '{payload,order,entity,id}',
      p_payload #>> '{payload,payment,entity,order_id}'
    );
    v_payment_id := p_payload #>> '{payload,payment,entity,id}';

    -- 1) Legacy wallet top-ups (existing behavior)
    IF v_order_id IS NOT NULL AND btrim(v_order_id) <> '' THEN
      UPDATE public.razorpay_orders
      SET status = 'paid',
          paid_at = v_now,
          payment_id = COALESCE(NULLIF(v_payment_id, ''), payment_id)
      WHERE order_id = v_order_id
        AND status <> 'paid'
      RETURNING * INTO v_order_row;

      IF v_order_row IS NOT NULL THEN
        IF v_order_row.purpose ~ '^wallet_topup_company_.+$' THEN
          v_company_id := substring(v_order_row.purpose from '^wallet_topup_company_(.+)$')::uuid;
          v_amount := coalesce(v_order_row.amount, 0);

          IF v_company_id IS NOT NULL AND v_amount > 0 THEN
            SELECT * INTO v_wallet_tx
            FROM public.wallet_update_and_record(
              p_company_id := v_company_id::text,
              p_op := 'TOPUP',
              p_amount := v_amount,
              p_reference := 'razorpay_topup:' || v_order_id,
              p_created_by := NULL
            );

            v_result := v_result || jsonb_build_object(
              'wallet_topup', jsonb_build_object(
                'company_id', v_company_id,
                'amount', v_amount,
                'wallet_tx_id', v_wallet_tx.id
              )
            );
          END IF;
        END IF;
      END IF;

      -- 2) Canonical checkout top-up leg mapping (order_id -> checkout_sessions)
      SELECT *
      INTO v_checkout_session
      FROM public.checkout_sessions cs
      WHERE cs.provider_topup_order_id = v_order_id
      ORDER BY cs.created_at DESC
      LIMIT 1;

      IF FOUND THEN
        v_company_id := (v_checkout_session).company_id;
        v_checkout_session_id := (v_checkout_session).id;

        INSERT INTO public.company_addon_topups (
          company_id,
          addon_id,
          entitlement_key,
          purchased_quantity,
          consumed_quantity,
          status,
          checkout_session_id,
          provider,
          provider_order_id,
          provider_payment_id,
          amount,
          currency,
          metadata,
          created_at,
          updated_at
        )
        SELECT
          v_company_id,
          (line->>'addon_id')::uuid,
          (line->>'entitlement_key')::public.entitlement_key_enum,
          GREATEST((line->>'quantity')::bigint, 1),
          0,
          'paid',
          v_checkout_session_id,
          'razorpay',
          v_order_id,
          coalesce(nullif(btrim(v_payment_id), ''), 'order:' || v_order_id) || ':' || (line->>'entitlement_key'),
          COALESCE(((line->>'line_total_paise')::numeric / 100.0), 0),
          'INR',
          jsonb_build_object(
            'razorpay_payment_id', v_payment_id,
            'event_id', p_event_id,
            'event_type', p_event_type
          ),
          v_now,
          v_now
        FROM jsonb_array_elements(coalesce((v_checkout_session).quote_payload_json->'variable_topups', '[]'::jsonb)) AS line
        ON CONFLICT (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL DO NOTHING;

        IF to_regclass('public.audit_logs') IS NOT NULL THEN
          INSERT INTO public.audit_logs (action, company_id, actor, status, metadata, created_at)
          VALUES (
            'TOPUP_APPLIED',
            v_company_id,
            'razorpay',
            'success',
            jsonb_build_object('order_id', v_order_id, 'payment_id', v_payment_id, 'event_id', p_event_id),
            v_now
          );
        END IF;

        UPDATE public.checkout_sessions
        SET status = CASE
            WHEN status IN ('subscription_paid', 'partial_success', 'topup_initiated') THEN 'topup_paid'
            ELSE status
          END,
          completed_at = CASE
            WHEN status IN ('subscription_paid', 'partial_success') THEN v_now
            ELSE completed_at
          END,
          updated_at = v_now
        WHERE id = v_checkout_session_id;

        UPDATE public.checkout_sessions
        SET
          status = 'completed'::public.checkout_session_status_enum,
          completed_at = COALESCE(completed_at, v_now),
          updated_at = v_now
        WHERE id = v_checkout_session_id
          AND status IN ('topup_paid');

        v_result := v_result || jsonb_build_object(
          'topup', jsonb_build_object(
            'company_id', v_company_id,
            'order_id', v_order_id,
            'payment_id', v_payment_id,
            'checkout_session_id', v_checkout_session_id
          )
        );
      END IF;
    END IF;
  END IF;

  UPDATE public.webhook_events
  SET processing_status = 'processed',
      processed_at = v_now,
      error_message = NULL
  WHERE id = v_webhook_id;

  RETURN jsonb_build_object(
    'success', true,
    'duplicate', false,
    'event_id', p_event_id,
    'event_type', coalesce(nullif(btrim(p_event_type), ''), 'unknown'),
    'result', v_result
  );
EXCEPTION WHEN others THEN
  UPDATE public.webhook_events
  SET processing_status = 'failed',
      processed_at = now(),
      error_message = SQLERRM
  WHERE id = v_webhook_id;
  RETURN jsonb_build_object('success',false,'duplicate',false,'event_id',p_event_id,'error_code',SQLSTATE);
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finalize_paid_quote(p_quote_id uuid, p_expected_company_id uuid DEFAULT NULL::uuid, p_expected_user_id uuid DEFAULT NULL::uuid, p_correlation_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO pg_catalog,public,extensions,pg_temp
AS $function$
declare
  v_quote public.quotes%rowtype;
  v_intent public.payment_intents%rowtype;
  v_existing_sub public.company_subscriptions%rowtype;
  v_invoice public.billing_invoices%rowtype;
  v_company_id uuid;
  v_user_id uuid;
  v_invoice_reference text;
  v_plan_snapshot jsonb;
  v_totals_snapshot jsonb;
  v_addons_snapshot jsonb;
  v_has_plan boolean;
  v_now timestamptz := now();
  v_now_iso text := v_now::text;
  v_billing_cycle text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_provider_subscription_id text;
  v_provider_customer_id text;
  v_addon_line jsonb;
  v_resource text;
  v_amount integer;
  v_capacity_addon_id uuid;
  v_capacity_duration_days integer;
  v_capacity_expires_at timestamptz;
begin
  if p_quote_id is null then
    raise exception 'QUOTE_ID_REQUIRED';
  end if;

  select *
  into v_quote
  from public.quotes
  where id = p_quote_id
  for update;

  if not found then
    raise exception 'QUOTE_NOT_FOUND';
  end if;

  v_company_id := v_quote.company_id;
  v_user_id := v_quote.user_id;

  if p_expected_company_id is not null and v_company_id <> p_expected_company_id then
    raise exception 'QUOTE_FORBIDDEN';
  end if;
  if p_expected_user_id is not null and v_user_id <> p_expected_user_id then
    raise exception 'QUOTE_FORBIDDEN';
  end if;

  v_invoice_reference := 'quote:' || p_quote_id::text;
  if v_quote.fulfilled_at is not null then
    select *
    into v_invoice
    from public.billing_invoices
    where company_id = v_company_id
      and reference = v_invoice_reference
    order by created_at desc
    limit 1;

    return jsonb_build_object(
      'success', true,
      'no_op', true,
      'reason', 'already_fulfilled',
      'quote_id', p_quote_id,
      'company_id', v_company_id,
      'invoice_reference', v_invoice_reference,
      'invoice_id', v_invoice.id
    );
  end if;

  select *
  into v_intent
  from public.payment_intents
  where quote_id = p_quote_id
  for update;

  if not found then
    raise exception 'PAYMENT_INTENT_NOT_FOUND';
  end if;

  if lower(coalesce(v_intent.status, '')) <> 'paid' then
    raise exception 'PAYMENT_NOT_CAPTURED_YET';
  end if;

  v_plan_snapshot := coalesce(v_quote.plan_snapshot_json, '{}'::jsonb);
  v_totals_snapshot := coalesce(v_quote.totals_snapshot_json, '{}'::jsonb);
  v_addons_snapshot := coalesce(v_quote.addons_json, '{}'::jsonb);
  v_has_plan := v_plan_snapshot <> '{}'::jsonb;

  if coalesce(nullif(v_totals_snapshot->>'final_total_paise', ''), '0')::integer <= 0 then
    raise exception 'QUOTE_FINAL_TOTAL_MISSING';
  end if;

  v_billing_cycle := case
    when lower(coalesce(v_plan_snapshot->>'billing_cycle', 'monthly')) = 'yearly' then 'yearly'
    else 'monthly'
  end;

  v_period_start := v_now;
  v_period_end := case
    when v_billing_cycle = 'yearly' then v_now + interval '1 year'
    else v_now + interval '1 month'
  end;

  if not v_has_plan then
    select *
    into v_existing_sub
    from public.company_subscriptions
    where company_id = v_company_id
    order by updated_at desc
    limit 1
    for update;

    if v_existing_sub.current_period_end is not null then
      v_period_end := v_existing_sub.current_period_end;
    end if;
  else
    select *
    into v_existing_sub
    from public.company_subscriptions
    where company_id = v_company_id
    order by updated_at desc
    limit 1
    for update;

    if v_existing_sub.current_period_start is not null and v_existing_sub.current_period_start <= v_now and v_existing_sub.current_period_end > v_now then
      v_period_start := v_existing_sub.current_period_start;
    end if;
    if v_existing_sub.current_period_start <= v_now and v_existing_sub.current_period_end > v_now then
      v_period_end := v_existing_sub.current_period_end;
    end if;
  end if;

  v_provider_subscription_id := coalesce(nullif(v_intent.provider_subscription_id, ''), nullif(v_existing_sub.provider_subscription_id, ''), null);
  v_provider_customer_id := coalesce(nullif(v_intent.provider_customer_id, ''), nullif(v_existing_sub.provider_customer_id, ''), null);

  if v_has_plan then
    if v_existing_sub.id is not null then
      update public.company_subscriptions
      set
        status = 'active',
        plan_template_id = v_quote.plan_id,
        plan_version_id = null,
        billing_cycle = v_billing_cycle,
        current_period_start = v_period_start,
        current_period_end = v_period_end,
        next_billing_at = v_period_end,
        renewal_date = v_period_end,
        start_date = v_period_start,
        provider = 'razorpay',
        provider_subscription_id = v_provider_subscription_id,
        razorpay_subscription_id = v_provider_subscription_id,
        provider_customer_id = v_provider_customer_id,
        activated_at = coalesce(v_existing_sub.activated_at, v_now),
        metadata = coalesce(v_existing_sub.metadata, '{}'::jsonb) || jsonb_build_object(
          'quote_id', p_quote_id,
          'payment_intent_id', v_intent.id,
          'razorpay_order_id', v_intent.razorpay_order_id,
          'razorpay_payment_id', v_intent.razorpay_payment_id,
          'finalized_by', 'rpc',
          'correlation_id', p_correlation_id
        ),
        updated_at = v_now
      where id = v_existing_sub.id;
    else
      insert into public.company_subscriptions (
        company_id,
        status,
        plan_template_id,
        plan_version_id,
        billing_cycle,
        current_period_start,
        current_period_end,
        next_billing_at,
        renewal_date,
        start_date,
        provider,
        provider_subscription_id,
        razorpay_subscription_id,
        provider_customer_id,
        activated_at,
        metadata,
        created_at,
        updated_at
      ) values (
        v_company_id,
        'active',
        v_quote.plan_id,
        null,
        v_billing_cycle,
        v_period_start,
        v_period_end,
        v_period_end,
        v_period_end,
        v_period_start,
        'razorpay',
        v_provider_subscription_id,
        v_provider_subscription_id,
        v_provider_customer_id,
        v_now,
        jsonb_build_object(
          'quote_id', p_quote_id,
          'payment_intent_id', v_intent.id,
          'razorpay_order_id', v_intent.razorpay_order_id,
          'razorpay_payment_id', v_intent.razorpay_payment_id,
          'finalized_by', 'rpc',
          'correlation_id', p_correlation_id
        ),
        v_now,
        v_now
      );
    end if;

    perform public.apply_cycle_reset(v_company_id, v_period_start, v_period_end);

    update public.quota_allocations
    set
      expires_at = v_period_start,
      metadata = jsonb_build_object(
        'reset_by_quote_id', p_quote_id,
        'reset_at', v_period_start,
        'correlation_id', p_correlation_id
      )
    where company_id = v_company_id
      and source = 'subscription'
      and quota_type = 'base'
      and source_quote_id is distinct from p_quote_id
      and expires_at > v_period_start;

    insert into public.quota_allocations (
      company_id,
      source,
      quota_type,
      resource,
      amount,
      expires_at,
      source_quote_id,
      metadata
    )
    select
      v_company_id,
      'subscription',
      'base',
      row_data.resource,
      row_data.amount,
      v_period_end,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'period_start', v_period_start,
        'period_end', v_period_end,
        'correlation_id', p_correlation_id
      )
    from (
      values
        ('unit', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,unit}', ''), '0')::integer, 0)),
        ('box', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,box}', ''), '0')::integer, 0)),
        ('carton', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,carton}', ''), '0')::integer, 0)),
        ('pallet', greatest(coalesce(nullif(v_plan_snapshot #>> '{quotas,pallet}', ''), '0')::integer, 0)),
        ('seats', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,seat}', ''), '0')::integer, 0)),
        ('plants', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,plant}', ''), '0')::integer, 0)),
        ('handsets', greatest(coalesce(nullif(v_plan_snapshot #>> '{capacities,handset}', ''), '0')::integer, 0))
    ) as row_data(resource, amount)
    where row_data.amount > 0
    on conflict (company_id, source_quote_id, quota_type, resource) do update
      set amount = excluded.amount,
          expires_at = excluded.expires_at,
          metadata = excluded.metadata;
  end if;

  for v_addon_line in
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'code_addons', '[]'::jsonb))
    union all
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb))
  loop
    v_resource := case lower(coalesce(v_addon_line->>'entitlement_key', ''))
      when 'unit' then 'unit'
      when 'box' then 'box'
      when 'carton' then 'carton'
      when 'pallet' then 'pallet'
      when 'seat' then 'seats'
      when 'plant' then 'plants'
      when 'handset' then 'handsets'
      else null
    end;

    if v_resource is null then
      continue;
    end if;

    if v_resource in ('seats', 'plants', 'handsets') then
      v_amount := greatest(coalesce(nullif(v_addon_line->>'allocated_capacity', ''), nullif(v_addon_line->>'quantity', ''), '0')::integer, 0);
      v_capacity_addon_id := nullif(v_addon_line->>'addon_id', '')::uuid;
      v_capacity_duration_days := null;
      v_capacity_expires_at := v_period_end;

      if v_capacity_addon_id is not null then
        select duration_days
        into v_capacity_duration_days
        from public.add_ons
        where id = v_capacity_addon_id;
      end if;

      if v_capacity_duration_days in (30, 60, 90) then
        v_capacity_expires_at := least(v_period_end, v_period_start + make_interval(days => v_capacity_duration_days));
      end if;
    else
      v_amount := greatest(coalesce(nullif(v_addon_line->>'allocated_quota', ''), nullif(v_addon_line->>'quantity', ''), '0')::integer, 0);
      v_capacity_duration_days := null;
      v_capacity_expires_at := v_period_end;
    end if;

    if v_amount <= 0 then
      continue;
    end if;

    insert into public.quota_allocations (
      company_id,
      source,
      quota_type,
      resource,
      amount,
      expires_at,
      source_quote_id,
      metadata
    ) values (
      v_company_id,
      'addon',
      case when v_resource in ('seats', 'plants', 'handsets') then 'base' else 'variable' end,
      v_resource,
      v_amount,
      case when v_resource in ('seats', 'plants', 'handsets') then v_capacity_expires_at else v_period_end end,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'addon_id', v_addon_line->>'addon_id',
        'duration_days', v_capacity_duration_days,
        'correlation_id', p_correlation_id
      )
    )
    on conflict (company_id, source_quote_id, quota_type, resource) do update
      set amount = excluded.amount,
          expires_at = excluded.expires_at,
          metadata = excluded.metadata;
  end loop;

  for v_addon_line in
    select value from jsonb_array_elements(coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb))
  loop
    v_capacity_addon_id := nullif(v_addon_line->>'addon_id', '')::uuid;
    v_capacity_duration_days := null;
    v_capacity_expires_at := v_period_end;

    if v_capacity_addon_id is not null then
      select duration_days
      into v_capacity_duration_days
      from public.add_ons
      where id = v_capacity_addon_id;
    end if;

    if v_capacity_duration_days in (30, 60, 90) then
      v_capacity_expires_at := least(v_period_end, v_period_start + make_interval(days => v_capacity_duration_days));
    end if;

    insert into public.company_addon_subscriptions (
      company_id,
      addon_id,
      quantity,
      status,
      starts_at,
      ends_at,
      source_quote_id,
      metadata
    ) values (
      v_company_id,
      v_capacity_addon_id,
      greatest(coalesce(nullif(v_addon_line->>'quantity', ''), '1')::integer, 1),
      'active',
      v_period_start,
      v_capacity_expires_at,
      p_quote_id,
      jsonb_build_object(
        'quote_id', p_quote_id,
        'payment_intent_id', v_intent.id,
        'duration_days', v_capacity_duration_days,
        'correlation_id', p_correlation_id
      )
    )
    on conflict (company_id, addon_id, source_quote_id) do update
      set quantity = excluded.quantity,
          status = 'active',
          starts_at = excluded.starts_at,
          ends_at = excluded.ends_at,
          metadata = excluded.metadata,
          updated_at = v_now;
  end loop;

  insert into public.billing_invoices (
    company_id,
    invoice_type,
    status,
    reference,
    plan,
    amount,
    base_amount,
    addons_amount,
    discount_amount,
    tax_rate,
    tax_amount,
    billing_cycle,
    currency,
    period_start,
    period_end,
    issued_at,
    paid_at,
    provider,
    provider_payment_id,
    provider_subscription_id,
    metadata,
    updated_at
  ) values (
    v_company_id,
    case when v_has_plan then 'subscription' else 'addon_topup' end,
    'paid',
    v_invoice_reference,
    coalesce(nullif(v_plan_snapshot->>'name', ''), 'Subscription'),
    coalesce(nullif(v_totals_snapshot->>'final_total_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'subscription_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'addons_paise', ''), '0')::numeric / 100.0,
    coalesce(nullif(v_totals_snapshot->>'discount_paise', ''), '0')::numeric / 100.0,
    0.18,
    coalesce(nullif(v_totals_snapshot->>'gst_paise', ''), '0')::numeric / 100.0,
    v_billing_cycle,
    coalesce(nullif(v_quote.currency, ''), 'INR'),
    v_period_start,
    v_period_end,
    v_now,
    v_now,
    'razorpay',
    nullif(v_intent.razorpay_payment_id, ''),
    v_provider_subscription_id,
    jsonb_build_object(
      'quote_id', p_quote_id,
      'plan_snapshot', v_plan_snapshot,
      'addons_snapshot', jsonb_build_object(
        'capacity_addons', coalesce(v_addons_snapshot->'capacity_addons', '[]'::jsonb),
        'code_addons', coalesce(v_addons_snapshot->'code_addons', '[]'::jsonb)
      ),
      'totals_snapshot', v_totals_snapshot,
      'payment_intent_id', v_intent.id,
      'razorpay_order_id', v_intent.razorpay_order_id,
      'razorpay_payment_id', v_intent.razorpay_payment_id,
      'correlation_id', p_correlation_id
    ),
    v_now
  )
  on conflict (company_id, reference) do update
    set status = excluded.status,
        provider_payment_id = coalesce(excluded.provider_payment_id, public.billing_invoices.provider_payment_id),
        provider_subscription_id = coalesce(excluded.provider_subscription_id, public.billing_invoices.provider_subscription_id),
        metadata = excluded.metadata,
        updated_at = v_now
  returning * into v_invoice;

  update public.quotes
  set fulfilled_at = v_now,
      status = 'used'
  where id = p_quote_id
    and fulfilled_at is null;

  if not found then
    raise exception 'QUOTE_ALREADY_FULFILLED';
  end if;

  return jsonb_build_object(
    'success', true,
    'no_op', false,
    'quote_id', p_quote_id,
    'company_id', v_company_id,
    'invoice_reference', v_invoice_reference,
    'invoice_id', v_invoice.id
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.activate_handset_v2(p_token_hash text, p_device_id text, p_platform text, p_app_version text, p_device_name text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(token_id uuid, company_id uuid, handset_id uuid, activation_count integer, max_activations integer, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO pg_catalog,public,extensions,pg_temp
AS $function$
#variable_conflict use_column
DECLARE
  v_token public.handset_activation_tokens%ROWTYPE;
  v_handset_id uuid;
  v_existing_handset record;
  v_snapshot jsonb;
  v_remaining_handset integer := 0;
  v_existing_is_active boolean := false;
BEGIN
  IF nullif(btrim(p_device_id),'') IS NULL THEN RAISE EXCEPTION 'INVALID_DEVICE_ID'; END IF;
  -- Company lock before token/handset locks serializes capacity checks across tokens.
  PERFORM 1 FROM public.companies c WHERE c.id=(
    SELECT hat.company_id FROM public.handset_activation_tokens AS hat WHERE hat.token_hash=p_token_hash ORDER BY hat.created_at DESC LIMIT 1
  ) FOR UPDATE;
  SELECT *
  INTO v_token
  FROM public.handset_activation_tokens
  WHERE token_hash = p_token_hash
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'TOKEN_NOT_FOUND';
  END IF;

  IF v_token.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'TOKEN_REVOKED';
  END IF;

  IF v_token.expires_at <= now() THEN
    RAISE EXCEPTION 'TOKEN_EXPIRED';
  END IF;

  IF v_token.activation_count >= v_token.max_activations THEN
    RAISE EXCEPTION 'TOKEN_EXHAUSTED';
  END IF;

  SELECT h.id, h.status, h.disabled_at
  INTO v_existing_handset
  FROM public.handsets h
  WHERE h.company_id = v_token.company_id
    AND h.device_id = p_device_id
  LIMIT 1
  FOR UPDATE;

  v_existing_is_active := (
    v_existing_handset.id IS NOT NULL
    AND upper(coalesce(v_existing_handset.status, '')) = 'ACTIVE'
    AND v_existing_handset.disabled_at IS NULL
  );

  IF NOT v_existing_is_active THEN
    v_snapshot := public.get_company_entitlement_snapshot(v_token.company_id, now());
    v_remaining_handset := greatest(coalesce((v_snapshot -> 'remaining' ->> 'handset')::integer, 0), 0);

    IF v_remaining_handset <= 0 THEN
      RAISE EXCEPTION 'HANDSET_QUOTA_EXCEEDED';
    END IF;
  END IF;

  UPDATE public.handset_activation_tokens AS hat
  SET activation_count = hat.activation_count + 1
  WHERE hat.id = v_token.id;

  INSERT INTO public.handsets (
    company_id,
    status,
    device_id,
    device_fingerprint,
    platform,
    app_version,
    device_name,
    activated_by,
    activated_at,
    disabled_by,
    disabled_at
  )
  VALUES (
    v_token.company_id,
    'ACTIVE',
    p_device_id,
    p_device_id,
    lower(coalesce(nullif(p_platform, ''), 'android')),
    nullif(p_app_version, ''),
    nullif(p_device_name, ''),
    p_actor_user_id,
    now(),
    NULL,
    NULL
  )
  ON CONFLICT (company_id, device_id) WHERE device_id IS NOT NULL
  DO UPDATE SET
    status = 'ACTIVE',
    platform = EXCLUDED.platform,
    app_version = EXCLUDED.app_version,
    device_name = EXCLUDED.device_name,
    activated_by = EXCLUDED.activated_by,
    activated_at = now(),
    disabled_by = NULL,
    disabled_at = NULL
  RETURNING id INTO v_handset_id;

  INSERT INTO public.handset_logs (
    company_id,
    handset_id,
    event_type,
    metadata,
    created_by
  )
  VALUES (
    v_token.company_id,
    v_handset_id,
    'token_activated',
    jsonb_build_object(
      'token_id', v_token.id,
      'activation_count', v_token.activation_count + 1,
      'max_activations', v_token.max_activations,
      'device_id', p_device_id,
      'platform', lower(coalesce(nullif(p_platform, ''), 'android'))
    ),
    p_actor_user_id
  );

  RETURN QUERY
  SELECT
    v_token.id,
    v_token.company_id,
    v_handset_id,
    v_token.activation_count + 1,
    v_token.max_activations,
    v_token.expires_at;
END;
$function$;

-- UNION (not UNION ALL) terminates cycles and deduplicates repeated edges.
CREATE OR REPLACE FUNCTION public.full_trace_hierarchy(p_company_id uuid,p_code text)
RETURNS TABLE(level text,code text,parent_level text,parent_code text)
LANGUAGE sql SET search_path=pg_catalog,public,pg_temp AS $$
WITH RECURSIVE up_trace AS (
 SELECT child_level AS level,child_code AS code,parent_level,parent_code FROM public.packaging_hierarchy
 WHERE company_id=p_company_id AND child_code=p_code
 UNION
 SELECT ph.child_level,ph.child_code,ph.parent_level,ph.parent_code FROM public.packaging_hierarchy ph
 JOIN up_trace u ON ph.child_code=u.parent_code WHERE ph.company_id=p_company_id
), down_trace AS (
 SELECT parent_level AS level,parent_code AS code,NULL::text AS parent_level,NULL::text AS parent_code
 FROM public.packaging_hierarchy WHERE company_id=p_company_id AND parent_code=p_code
 UNION
 SELECT ph.child_level,ph.child_code,ph.parent_level,ph.parent_code FROM public.packaging_hierarchy ph
 JOIN down_trace d ON ph.parent_code=d.code WHERE ph.company_id=p_company_id
)
SELECT * FROM up_trace UNION SELECT * FROM down_trace;
$$;
REVOKE ALL ON FUNCTION public.full_trace_hierarchy(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.full_trace_hierarchy(uuid,text) TO service_role;
COMMIT;
