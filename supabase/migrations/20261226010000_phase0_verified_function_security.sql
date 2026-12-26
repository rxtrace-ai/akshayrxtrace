-- Forward-only hardening of signatures verified in the supplied live export.
-- Run after the three earlier Phase 0 migrations, in staging first.
-- Bodies, prices, verification and subscription rules are unchanged.
BEGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    REVOKE CREATE ON SCHEMA extensions FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

ALTER FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid) TO service_role;

ALTER FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid, p_email text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid, p_email text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_seat_invitation(p_token_hash text, p_user_id uuid, p_email text) TO service_role;

ALTER FUNCTION public.activate_handset_v2(p_token_hash text, p_device_id text, p_platform text, p_app_version text, p_device_name text, p_actor_user_id uuid) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.activate_handset_v2(p_token_hash text, p_device_id text, p_platform text, p_app_version text, p_device_name text, p_actor_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_handset_v2(p_token_hash text, p_device_id text, p_platform text, p_app_version text, p_device_name text, p_actor_user_id uuid) TO service_role;

ALTER FUNCTION public.activate_plant_atomic(p_company_id uuid, p_actor_user_id uuid, p_name text, p_street_address text, p_city_state text, p_location_description text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.activate_plant_atomic(p_company_id uuid, p_actor_user_id uuid, p_name text, p_street_address text, p_city_state text, p_location_description text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_plant_atomic(p_company_id uuid, p_actor_user_id uuid, p_name text, p_street_address text, p_city_state text, p_location_description text) TO service_role;

ALTER FUNCTION public.admin_company_bonus_quota_mutation(p_admin_id uuid, p_box_bonus integer, p_carton_bonus integer, p_company_id uuid, p_correlation_id text, p_endpoint text, p_hard_max integer, p_idempotency_key text, p_pallet_bonus integer, p_request_hash text, p_unit_bonus integer) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.admin_company_bonus_quota_mutation(p_admin_id uuid, p_box_bonus integer, p_carton_bonus integer, p_company_id uuid, p_correlation_id text, p_endpoint text, p_hard_max integer, p_idempotency_key text, p_pallet_bonus integer, p_request_hash text, p_unit_bonus integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_company_bonus_quota_mutation(p_admin_id uuid, p_box_bonus integer, p_carton_bonus integer, p_company_id uuid, p_correlation_id text, p_endpoint text, p_hard_max integer, p_idempotency_key text, p_pallet_bonus integer, p_request_hash text, p_unit_bonus integer) TO service_role;

ALTER FUNCTION public.admin_company_bonus_quota_mutation(p_company_id uuid, p_admin_id uuid, p_unit_bonus integer, p_sscc_bonus integer, p_reason text, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.admin_company_bonus_quota_mutation(p_company_id uuid, p_admin_id uuid, p_unit_bonus integer, p_sscc_bonus integer, p_reason text, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_company_bonus_quota_mutation(p_company_id uuid, p_admin_id uuid, p_unit_bonus integer, p_sscc_bonus integer, p_reason text, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) TO service_role;

ALTER FUNCTION public.admin_company_freeze_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text, p_freeze boolean, p_reason text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.admin_company_freeze_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text, p_freeze boolean, p_reason text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_company_freeze_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text, p_freeze boolean, p_reason text) TO service_role;

ALTER FUNCTION public.admin_company_reset_trial_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.admin_company_reset_trial_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_company_reset_trial_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) TO service_role;

ALTER FUNCTION public.admin_company_soft_delete_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.admin_company_soft_delete_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_company_soft_delete_mutation(p_company_id uuid, p_admin_id uuid, p_endpoint text, p_idempotency_key text, p_request_hash text, p_correlation_id text) TO service_role;

ALTER FUNCTION public.allocate_sscc_serials(p_sequence_key text, p_count integer) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.allocate_sscc_serials(p_sequence_key text, p_count integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_sscc_serials(p_sequence_key text, p_count integer) TO service_role;

ALTER FUNCTION public.consume_entitlement(p_company_id uuid, p_metric public.entitlement_key_enum, p_qty integer, p_request_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.consume_entitlement(p_company_id uuid, p_metric public.entitlement_key_enum, p_qty integer, p_request_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_entitlement(p_company_id uuid, p_metric public.entitlement_key_enum, p_qty integer, p_request_id text) TO service_role;

ALTER FUNCTION public.consume_quota_balance(p_company_id uuid, p_kind text, p_qty integer, p_now timestamp with time zone) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.consume_quota_balance(p_company_id uuid, p_kind text, p_qty integer, p_now timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_quota_balance(p_company_id uuid, p_kind text, p_qty integer, p_now timestamp with time zone) TO service_role;

ALTER FUNCTION public.create_full_hierarchy(p_company_id uuid, p_sku_id uuid, p_packing_rule_id uuid, p_total_strips bigint, p_request_id text, p_strip_codes text[]) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.create_full_hierarchy(p_company_id uuid, p_sku_id uuid, p_packing_rule_id uuid, p_total_strips bigint, p_request_id text, p_strip_codes text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_full_hierarchy(p_company_id uuid, p_sku_id uuid, p_packing_rule_id uuid, p_total_strips bigint, p_request_id text, p_strip_codes text[]) TO service_role;

ALTER FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_role text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_role text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_invited_by uuid, p_plant_ids uuid[], p_role text) TO service_role;

ALTER FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_role text, p_created_by uuid) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_role text, p_created_by uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_seat_invitation_atomic(p_company_id uuid, p_email text, p_role text, p_created_by uuid) TO service_role;

ALTER FUNCTION public.deactivate_seat_atomic(p_company_id uuid, p_actor_user_id uuid, p_seat_id uuid) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.deactivate_seat_atomic(p_company_id uuid, p_actor_user_id uuid, p_seat_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deactivate_seat_atomic(p_company_id uuid, p_actor_user_id uuid, p_seat_id uuid) TO service_role;

ALTER FUNCTION public.finalize_paid_quote(p_quote_id uuid, p_expected_company_id uuid, p_expected_user_id uuid, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.finalize_paid_quote(p_quote_id uuid, p_expected_company_id uuid, p_expected_user_id uuid, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_paid_quote(p_quote_id uuid, p_expected_company_id uuid, p_expected_user_id uuid, p_correlation_id text) TO service_role;

ALTER FUNCTION public.full_trace_hierarchy(p_company_id uuid, p_code text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.full_trace_hierarchy(p_company_id uuid, p_code text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.full_trace_hierarchy(p_company_id uuid, p_code text) TO service_role;

ALTER FUNCTION public.next_sscc_serial_refs(p_count integer) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.next_sscc_serial_refs(p_count integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_sscc_serial_refs(p_count integer) TO service_role;

ALTER FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer) TO service_role;

ALTER FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_payment_intent_capture(p_razorpay_order_id text, p_razorpay_payment_id text, p_amount_paise integer, p_correlation_id text) TO service_role;

ALTER FUNCTION public.process_razorpay_webhook_event(p_event_id text, p_event_type text, p_payload jsonb, p_correlation_id text) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.process_razorpay_webhook_event(p_event_id text, p_event_type text, p_payload jsonb, p_correlation_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_razorpay_webhook_event(p_event_id text, p_event_type text, p_payload jsonb, p_correlation_id text) TO service_role;

ALTER FUNCTION public.refund_quota_balance(p_company_id uuid, p_kind text, p_qty integer) SET search_path = pg_catalog, public, extensions, pg_temp;
REVOKE ALL ON FUNCTION public.refund_quota_balance(p_company_id uuid, p_kind text, p_qty integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_quota_balance(p_company_id uuid, p_kind text, p_qty integer) TO service_role;

COMMIT;
