-- REVIEW ONLY. Do not run until the guards below match the approved production evidence.
-- Uses public.refund_entitlement so source ledgers, counters, and refund audit rows
-- are handled by the canonical idempotent compensation mechanism.
BEGIN;

DO $recovery$
DECLARE
  v_company_id constant uuid := 'da88b818-7a18-406f-9f12-65ae1b198010';
  v_session_id constant uuid := '9d05de0e-1f42-4e5d-9eae-190d1f94ba14';
  v_debit_request_id constant text := 'erp:unit_ingest:9d05de0e-1f42-4e5d-9eae-190d1f94ba14:batch:0';
  v_session public.erp_import_sessions%ROWTYPE;
  v_source public.entitlement_consumption_sources%ROWTYPE;
  v_refund public.entitlement_refunds%ROWTYPE;
  v_saved_labels integer;
  v_accepted_snapshot_labels integer;
  v_matching_debits integer;
  v_session_debits integer;
  v_refund_rows integer;
  v_response jsonb;
BEGIN
  PERFORM 1 FROM public.companies WHERE id = v_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECOVERY_GUARD_COMPANY_NOT_FOUND'; END IF;

  SELECT * INTO v_session
  FROM public.erp_import_sessions
  WHERE company_id = v_company_id AND id = v_session_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'RECOVERY_GUARD_IMPORT_SESSION_NOT_FOUND'; END IF;
  IF v_session.import_type <> 'unit' OR v_session.status <> 'failed' OR v_session.imported_rows <> 0 THEN
    RAISE EXCEPTION 'RECOVERY_GUARD_SESSION_STATE_MISMATCH: type %, status %, imported rows %',
      v_session.import_type, v_session.status, v_session.imported_rows;
  END IF;

  SELECT count(*)::integer INTO v_saved_labels
  FROM public.labels_units
  WHERE company_id = v_company_id AND import_session_id = v_session_id;
  SELECT count(*)::integer INTO v_accepted_snapshot_labels
  FROM public.erp_import_session_labels
  WHERE company_id = v_company_id AND import_session_id = v_session_id;
  IF v_saved_labels <> 0 OR v_accepted_snapshot_labels <> 0 THEN
    RAISE EXCEPTION 'RECOVERY_GUARD_LABELS_EXIST: labels %, accepted snapshots %',
      v_saved_labels, v_accepted_snapshot_labels;
  END IF;

  SELECT count(*)::integer INTO v_session_debits
  FROM public.entitlement_operation_log
  WHERE company_id = v_company_id AND operation = 'consume' AND metric = 'unit'
    AND request_id LIKE 'erp:unit_ingest:' || v_session_id::text || ':batch:%';
  IF v_session_debits <> 1 THEN
    RAISE EXCEPTION 'RECOVERY_GUARD_EXPECTED_ONE_SESSION_DEBIT: found %', v_session_debits;
  END IF;

  SELECT count(*)::integer INTO v_matching_debits
  FROM public.entitlement_operation_log
  WHERE company_id = v_company_id AND operation = 'consume'
    AND request_id = v_debit_request_id AND metric = 'unit' AND quantity = 2;
  IF v_matching_debits <> 1 THEN
    RAISE EXCEPTION 'RECOVERY_GUARD_EXPECTED_UNIT_DEBIT_OF_TWO: found %', v_matching_debits;
  END IF;

  SELECT * INTO v_source
  FROM public.entitlement_consumption_sources
  WHERE company_id = v_company_id AND request_id = v_debit_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_source.metric <> 'unit' OR v_source.quantity <> 2 THEN
    RAISE EXCEPTION 'RECOVERY_GUARD_CONSUMPTION_SOURCE_MISMATCH';
  END IF;

  SELECT count(*)::integer INTO v_refund_rows
  FROM public.entitlement_refunds
  WHERE company_id = v_company_id AND consumption_request_id = v_debit_request_id;
  IF v_refund_rows = 0 THEN
    IF v_source.refunded_quantity <> 0 THEN
      RAISE EXCEPTION 'RECOVERY_GUARD_REFUND_LEDGER_MISMATCH: refunded quantity % without refund row', v_source.refunded_quantity;
    END IF;
  ELSIF v_refund_rows = 1 THEN
    SELECT * INTO v_refund
    FROM public.entitlement_refunds
    WHERE company_id = v_company_id AND consumption_request_id = v_debit_request_id;
    IF v_refund.request_id <> (v_debit_request_id || ':refund')
       OR v_refund.metric <> 'unit' OR v_refund.quantity <> 2
       OR v_refund.response_json->>'ok' IS DISTINCT FROM 'true'
       OR v_source.refunded_quantity <> 2 THEN
      RAISE EXCEPTION 'RECOVERY_GUARD_EXISTING_REFUND_MISMATCH';
    END IF;
  ELSE
    RAISE EXCEPTION 'RECOVERY_GUARD_MULTIPLE_REFUNDS: found %', v_refund_rows;
  END IF;

  -- This is an idempotent replay if the exact refund already exists.
  SELECT public.refund_entitlement(
    v_company_id,
    'unit'::public.entitlement_key_enum,
    2,
    v_debit_request_id || ':refund',
    v_debit_request_id
  ) INTO v_response;
  IF coalesce((v_response->>'ok')::boolean, false) IS NOT TRUE
     OR coalesce((v_response->>'refunded')::integer, 0) <> 2 THEN
    RAISE EXCEPTION 'RECOVERY_REFUND_NOT_CONFIRMED: %', v_response;
  END IF;

  RAISE NOTICE 'Guarded ERP import quota refund confirmed: company %, session %, labels %, debit 2, response %',
    v_company_id, v_session_id, v_saved_labels, v_response;
END
$recovery$;

COMMIT;
