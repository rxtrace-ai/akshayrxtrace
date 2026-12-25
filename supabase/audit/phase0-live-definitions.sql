-- READ ONLY. Review function literals privately before sharing output.
-- Does not call application functions, inspect customer rows or mutate schema.
SELECT n.nspname AS schema_name, p.proname,
       pg_get_function_identity_arguments(p.oid) AS identity_arguments,
       pg_get_functiondef(p.oid) AS definition,
       md5(pg_get_functiondef(p.oid)) AS definition_fingerprint
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.prokind = 'f'
  AND (p.prosecdef OR p.proname IN (
    'is_company_member', 'full_trace_hierarchy', 'create_full_hierarchy',
    'allocate_sscc_serials', 'make_sscc', 'consume_quota_balance',
    'refund_quota_balance', 'handle_trial_order_paid', 'enforce_billing_invoice_immutable'
  ))
ORDER BY p.proname, pg_get_function_identity_arguments(p.oid);

SELECT n.nspname AS schema_name, t.typname, e.enumlabel, e.enumsortorder
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
JOIN pg_enum e ON e.enumtypid = t.oid
WHERE n.nspname = 'public' ORDER BY t.typname, e.enumsortorder;
