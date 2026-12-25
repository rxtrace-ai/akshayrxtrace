-- Forward correction for the verified 2026-12-25 snapshot. No function bodies,
-- financial data, plan limits or prices are changed. Review callers before deploy.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $migration$
DECLARE relation_name text; routine record;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'ack_logs','add_ons','admin_idempotency_keys','admin_roles','admin_users',
    'billing_events','coupon_redemptions','coupons','discounts',
    'entitlement_operation_log','erp_import_sessions','handset_tokens',
    'payment_events','payment_intents','plan_items','plant_limit_profiles',
    'printers','quota_allocations','quota_balances','quotes','seat_limit_profiles',
    'sscc_counters','strips_map','subscription_plan_templates','usage_counters',
    'usage_events','user_idempotency_keys','webhook_events','zoho_contact_mapping',
    'zoho_item_mapping','zoho_oauth_tokens','zoho_organization_config',
    'otp_verifications','razorpay_orders','billing_usage'
  ] LOOP
    IF to_regclass(format('public.%I', relation_name)) IS NULL THEN
      RAISE EXCEPTION 'Phase 0 baseline mismatch: missing public.%', relation_name;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', relation_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', relation_name);
  END LOOP;

  -- These routines are called by trusted server routes in this repository.
  -- Revoke every overload, preserving its body and identity. The absent refund
  -- routine is deliberately not reconstructed from historical SQL.
  FOR routine IN
    SELECT p.oid::regprocedure AS identity
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.proname = ANY(ARRAY[
      'consume_entitlement','refund_entitlement','apply_cycle_reset',
      'process_payment_intent_capture','process_razorpay_webhook_event',
      'finalize_paid_quote','admin_company_bonus_quota_mutation',
      'admin_company_freeze_mutation','admin_company_soft_delete_mutation',
      'admin_company_reset_trial_mutation','next_sscc_serial_refs',
      'activate_plant_atomic','create_seat_invitation_atomic',
      'accept_seat_invitation','deactivate_seat_atomic','activate_handset_v2'
    ])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', routine.identity);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', routine.identity);
  END LOOP;
END
$migration$;

-- Row-level policies do not protect TRUNCATE or sequence maintenance.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
-- Direct client inserts into scan/code tables may need identity sequence USAGE.
-- Those paths use the server in this application; no browser sequence grant is required.

REVOKE ALL ON public.audit_logs_unified, public.v_container_hierarchy,
  public.company_quota_snapshot FROM PUBLIC, anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "Authenticated users can read audit_logs_archive" ON public.audit_logs_archive;
CREATE POLICY "Phase0 tenant audit archive read" ON public.audit_logs_archive
FOR SELECT TO authenticated USING (
  company_id IN (SELECT id FROM public.companies WHERE user_id = auth.uid())
  OR company_id IN (SELECT company_id FROM public.seats
    WHERE user_id = auth.uid() AND status = 'active' AND role = 'admin')
);

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.user_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.user_profiles TO authenticated;
CREATE POLICY "Phase0 own profile read" ON public.user_profiles
FOR SELECT TO authenticated USING (id = auth.uid());
CREATE POLICY "Phase0 own profile insert" ON public.user_profiles
FOR INSERT TO authenticated WITH CHECK (id = auth.uid() AND (user_id IS NULL OR user_id = auth.uid()));
CREATE POLICY "Phase0 own profile update" ON public.user_profiles
FOR UPDATE TO authenticated USING (id = auth.uid())
WITH CHECK (id = auth.uid() AND (user_id IS NULL OR user_id = auth.uid()));

-- Applies to objects created by the migration executor. Defaults belonging to
-- other owners require a separately authorized owner-specific review.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
-- PostgreSQL's implicit PUBLIC EXECUTE is global; a per-schema revoke alone
-- cannot subtract it. New functions must receive explicit intended grants.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
COMMIT;
