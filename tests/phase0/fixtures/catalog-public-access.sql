-- Supplied public views and RLS policies, applied after functions are installed.
CREATE VIEW public."audit_logs_unified" AS  SELECT audit_logs.id,
    audit_logs.company_id,
    audit_logs.actor,
    audit_logs.action,
    audit_logs.status,
    audit_logs.integration_system,
    audit_logs.old_value,
    audit_logs.new_value,
    audit_logs.performed_by,
    audit_logs.performed_by_email,
    audit_logs.metadata,
    audit_logs.created_at,
    'active'::text AS log_source,
    NULL::timestamp with time zone AS archived_at
   FROM audit_logs
  WHERE NOT (audit_logs.id IN ( SELECT audit_logs_archive.id
           FROM audit_logs_archive))
UNION ALL
 SELECT audit_logs_archive.id,
    audit_logs_archive.company_id,
    audit_logs_archive.actor,
    audit_logs_archive.action,
    audit_logs_archive.status,
    audit_logs_archive.integration_system,
    audit_logs_archive.old_value,
    audit_logs_archive.new_value,
    audit_logs_archive.performed_by,
    audit_logs_archive.performed_by_email,
    audit_logs_archive.metadata,
    audit_logs_archive.created_at,
    'archived'::text AS log_source,
    audit_logs_archive.archived_at
   FROM audit_logs_archive;;
CREATE VIEW public."company_quota_snapshot" AS  SELECT company_id,
    sum(
        CASE
            WHEN resource = 'unit'::text THEN amount
            ELSE 0
        END) AS unit_quota,
    sum(
        CASE
            WHEN resource = 'box'::text THEN amount
            ELSE 0
        END) AS box_quota,
    sum(
        CASE
            WHEN resource = 'carton'::text THEN amount
            ELSE 0
        END) AS carton_quota,
    sum(
        CASE
            WHEN resource = 'pallet'::text THEN amount
            ELSE 0
        END) AS pallet_quota,
    sum(
        CASE
            WHEN resource = 'plants'::text THEN amount
            ELSE 0
        END) AS plants_limit,
    sum(
        CASE
            WHEN resource = 'seats'::text THEN amount
            ELSE 0
        END) AS seats_limit,
    sum(
        CASE
            WHEN resource = 'handsets'::text THEN amount
            ELSE 0
        END) AS handsets_limit
   FROM quota_allocations
  WHERE expires_at > now()
  GROUP BY company_id;;
CREATE VIEW public."v_container_hierarchy" AS  SELECT 'unit'::text AS level,
    u.id,
    u.serial AS code,
    u.gs1_payload,
    u.box_id,
    b.sscc AS box_sscc,
    b.carton_id,
    c.sscc AS carton_sscc,
    c.pallet_id,
    p.sscc AS pallet_sscc,
    u.company_id,
    u.sku_id,
    u.created_at
   FROM labels_units u
     LEFT JOIN boxes b ON u.box_id = b.id
     LEFT JOIN cartons c ON b.carton_id = c.id
     LEFT JOIN pallets p ON c.pallet_id = p.id
UNION ALL
 SELECT 'box'::text AS level,
    b.id,
    b.sscc AS code,
    NULL::text AS gs1_payload,
    NULL::uuid AS box_id,
    NULL::character varying AS box_sscc,
    b.carton_id,
    c.sscc AS carton_sscc,
    c.pallet_id,
    p.sscc AS pallet_sscc,
    b.company_id,
    b.sku_id,
    b.created_at
   FROM boxes b
     LEFT JOIN cartons c ON b.carton_id = c.id
     LEFT JOIN pallets p ON c.pallet_id = p.id
UNION ALL
 SELECT 'carton'::text AS level,
    c.id,
    c.sscc AS code,
    NULL::text AS gs1_payload,
    NULL::uuid AS box_id,
    NULL::character varying AS box_sscc,
    NULL::uuid AS carton_id,
    NULL::character varying AS carton_sscc,
    c.pallet_id,
    p.sscc AS pallet_sscc,
    c.company_id,
    c.sku_id,
    c.created_at
   FROM cartons c
     LEFT JOIN pallets p ON c.pallet_id = p.id
UNION ALL
 SELECT 'pallet'::text AS level,
    p.id,
    p.sscc AS code,
    NULL::text AS gs1_payload,
    NULL::uuid AS box_id,
    NULL::character varying AS box_sscc,
    NULL::uuid AS carton_id,
    NULL::character varying AS carton_sscc,
    NULL::uuid AS pallet_id,
    NULL::character varying AS pallet_sscc,
    p.company_id,
    p.sku_id,
    p.created_at
   FROM pallets p;;
ALTER TABLE public."audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."addon_carts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."admin_mutation_audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."audit_logs_archive" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."billing_invoices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."billing_usage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."boxes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."cartons" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."checkout_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."code_generation_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."codes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."companies" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."company_addon_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."company_addon_topups" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."company_handsets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."company_seats" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."company_subscriptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."demo_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."generated_labels" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."generation_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."handset_activation_tokens" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."handset_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."handsets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."integrations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."labels_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."operation_metrics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."otp_verifications" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."packaging_hierarchy" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."packaging_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."pallets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."plants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."product_batches" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."razorpay_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."route_metrics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."scan_logs_backup_20261021" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."scan_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."scanner_request_idempotency" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."scanner_serial_registry" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."seat_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."seat_plant_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."seats" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."skus" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."subscription_plan_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."support_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."unit_sku_master" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."distributed_rate_limits" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."notification_delivery_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."subscription_quota_periods" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admin mutation audits read by admins" ON public."admin_mutation_audit_events" AS PERMISSIVE FOR SELECT TO PUBLIC USING (is_admin_rbac_user(auth.uid()));
CREATE POLICY "Anyone can insert OTP" ON public."otp_verifications" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY "Authenticated users can read audit_logs_archive" ON public."audit_logs_archive" AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated users can read operation_metrics" ON public."operation_metrics" AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY "Authenticated users can read route_metrics" ON public."route_metrics" AS PERMISSIVE FOR SELECT TO authenticated USING (true);
CREATE POLICY "boxes_tenant_rw" ON public."boxes" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "cartons_tenant_rw" ON public."cartons" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "Checkout sessions read own" ON public."checkout_sessions" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((owner_user_id = auth.uid()) AND (EXISTS ( SELECT 1
   FROM companies c
  WHERE ((c.id = checkout_sessions.company_id) AND (c.user_id = auth.uid()))))));
CREATE POLICY "codes_service_role" ON public."codes" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "codes_tenant_rw" ON public."codes" AS PERMISSIVE FOR ALL TO PUBLIC USING ((EXISTS ( SELECT 1
   FROM skus
  WHERE ((skus.gtin = codes.gtin) AND is_company_member(skus.company_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM skus
  WHERE ((skus.gtin = codes.gtin) AND is_company_member(skus.company_id)))));
CREATE POLICY "Companies can view own audit logs" ON public."audit_logs" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Companies can view own billing usage" ON public."billing_usage" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "generation_jobs_tenant_rw" ON public."generation_jobs" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "labels_units_tenant_rw" ON public."labels_units" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "pallets_tenant_rw" ON public."pallets" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "Plants owner write" ON public."plants" AS PERMISSIVE FOR ALL TO PUBLIC USING ((EXISTS ( SELECT 1
   FROM companies c
  WHERE ((c.id = plants.company_id) AND (c.user_id = auth.uid()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM companies c
  WHERE ((c.id = plants.company_id) AND (c.user_id = auth.uid())))));
CREATE POLICY "scan_logs_tenant_rw" ON public."scan_logs" AS PERMISSIVE FOR ALL TO PUBLIC USING (is_company_member(company_id)) WITH CHECK (is_company_member(company_id));
CREATE POLICY "Seat invitations owner read" ON public."seat_invitations" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((EXISTS ( SELECT 1
   FROM companies c
  WHERE ((c.id = seat_invitations.company_id) AND (c.user_id = auth.uid())))));
CREATE POLICY "Service role can manage audit_logs_archive" ON public."audit_logs_archive" AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role can manage operation_metrics" ON public."operation_metrics" AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role can manage route_metrics" ON public."route_metrics" AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "Service role full access audit_logs" ON public."audit_logs" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access boxes" ON public."boxes" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access cartons" ON public."cartons" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access code generation batches" ON public."code_generation_batches" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text)) WITH CHECK ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access companies" ON public."companies" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access distributed_rate_limits" ON public."distributed_rate_limits" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text)) WITH CHECK ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access handset_activation_tokens" ON public."handset_activation_tokens" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text)) WITH CHECK ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access handset_logs" ON public."handset_logs" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text)) WITH CHECK ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access labels_units" ON public."labels_units" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access pallets" ON public."pallets" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access scan_logs" ON public."scan_logs" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access scanner_request_idempotency" ON public."scanner_request_idempotency" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access scanner_serial_registry" ON public."scanner_serial_registry" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "Service role full access" ON public."seats" AS PERMISSIVE FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY "service_role_all_companies" ON public."companies" AS PERMISSIVE FOR ALL TO PUBLIC USING ((auth.role() = 'service_role'::text));
CREATE POLICY "System can delete OTPs" ON public."otp_verifications" AS PERMISSIVE FOR DELETE TO PUBLIC USING (true);
CREATE POLICY "System can insert audit logs" ON public."audit_logs" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY "System can insert billing records" ON public."billing_usage" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (true);
CREATE POLICY "System can manage orders" ON public."razorpay_orders" AS PERMISSIVE FOR ALL TO PUBLIC USING (true) WITH CHECK (true);
CREATE POLICY "System can update billing records" ON public."billing_usage" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true);
CREATE POLICY "System can update OTPs" ON public."otp_verifications" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (true);
CREATE POLICY "Users can delete their company SKUs" ON public."skus" AS PERMISSIVE FOR DELETE TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can insert own company labels_units" ON public."labels_units" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = ANY (ARRAY['admin'::text, 'manager'::text])))))));
CREATE POLICY "Users can insert own company" ON public."companies" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "Users can insert their company SKUs" ON public."skus" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can insert their company unit sku master" ON public."unit_sku_master" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can insert their own labels" ON public."generated_labels" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "Users can manage own company boxes" ON public."boxes" AS PERMISSIVE FOR ALL TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = ANY (ARRAY['admin'::text, 'manager'::text])))))));
CREATE POLICY "Users can manage own company cartons" ON public."cartons" AS PERMISSIVE FOR ALL TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = ANY (ARRAY['admin'::text, 'manager'::text])))))));
CREATE POLICY "Users can manage own company pallets" ON public."pallets" AS PERMISSIVE FOR ALL TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = ANY (ARRAY['admin'::text, 'manager'::text])))))));
CREATE POLICY "Users can only insert their own data" ON public."product_batches" AS PERMISSIVE FOR INSERT TO PUBLIC WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "Users can only see their own data" ON public."product_batches" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((auth.uid() = user_id));
CREATE POLICY "Users can read own email OTP" ON public."otp_verifications" AS PERMISSIVE FOR SELECT TO PUBLIC USING (true);
CREATE POLICY "Users can update own company" ON public."companies" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((auth.uid() = user_id));
CREATE POLICY "Users can update their company SKUs" ON public."skus" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can update their company unit sku master" ON public."unit_sku_master" AS PERMISSIVE FOR UPDATE TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can view own company audit_logs" ON public."audit_logs" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = 'admin'::text))))));
CREATE POLICY "Users can view own company boxes" ON public."boxes" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text))))));
CREATE POLICY "Users can view own company cartons" ON public."cartons" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text))))));
CREATE POLICY "Users can view own company code generation batches" ON public."code_generation_batches" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text) AND (seats.role = 'admin'::text))))));
CREATE POLICY "Users can view own company labels_units" ON public."labels_units" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text))))));
CREATE POLICY "Users can view own company pallets" ON public."pallets" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text))))));
CREATE POLICY "Users can view own company scan_logs" ON public."scan_logs" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))) OR (company_id IN ( SELECT seats.company_id
   FROM seats
  WHERE ((seats.user_id = auth.uid()) AND (seats.status = 'active'::text))))));
CREATE POLICY "Users can view own company" ON public."companies" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((auth.uid() = user_id));
CREATE POLICY "Users can view own seat" ON public."seats" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((user_id = auth.uid()));
CREATE POLICY "Users can view their company SKUs" ON public."skus" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can view their company unit sku master" ON public."unit_sku_master" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((company_id IN ( SELECT companies.id
   FROM companies
  WHERE (companies.user_id = auth.uid()))));
CREATE POLICY "Users can view their own labels" ON public."generated_labels" AS PERMISSIVE FOR SELECT TO PUBLIC USING ((auth.uid() = user_id));
CREATE POLICY "users_read_own_company" ON public."companies" AS PERMISSIVE FOR SELECT TO PUBLIC USING (((user_id)::text = (auth.uid())::text));
CREATE POLICY "users_update_own_company" ON public."companies" AS PERMISSIVE FOR UPDATE TO PUBLIC USING (((user_id)::text = (auth.uid())::text));
