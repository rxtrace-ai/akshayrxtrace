-- Synthetic integration baseline: public table metadata from supplied catalog; no records.
-- Enum labels from local definitions; auth.users and auth.uid are test-only shims.
CREATE SCHEMA auth; CREATE SCHEMA extensions;
CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
CREATE TYPE public.addon_billing_mode_enum AS ENUM ('recurring', 'one_time');
CREATE TYPE public.addon_kind_enum AS ENUM ('structural', 'variable_quota');
CREATE TYPE public.checkout_session_status_enum AS ENUM (
      'created',
      'quote_locked',
      'subscription_initiated',
      'subscription_paid',
      'topup_initiated',
      'topup_paid',
      'partial_success',
      'completed',
      'failed',
      'expired',
      'cancelled'
    );
CREATE TYPE public.code_mode_enum AS ENUM ('GS1', 'PIC');
CREATE TYPE public.coupon_scope_enum AS ENUM ('subscription', 'addons', 'both');
CREATE TYPE public.entitlement_key_enum AS ENUM ('seat', 'plant', 'handset', 'unit', 'box', 'carton', 'pallet');
CREATE SEQUENCE public.codes_id_seq;
CREATE SEQUENCE public.printers_id_seq;
CREATE SEQUENCE public.scan_logs_id_seq;
CREATE SEQUENCE public.sscc_serial_seq;
CREATE TABLE public."audit_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "actor" text NOT NULL,
  "action" text NOT NULL,
  "status" text NOT NULL,
  "integration_system" text,
  "metadata" jsonb,
  "created_at" timestamp with time zone DEFAULT now(),
  "old_value" jsonb,
  "new_value" jsonb,
  "performed_by" uuid,
  "performed_by_email" text,
  "correlation_id" text,
  "entity_type" text,
  "entity_id" text,
  "before_state_json" jsonb,
  "after_state_json" jsonb
);
CREATE TABLE public."ack_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "user_id" uuid,
  "code_mode" code_mode_enum NOT NULL,
  "ack_text_version" text NOT NULL,
  "request_id" text,
  "ack_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."add_ons" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "description" text,
  "price" numeric(12,2) NOT NULL,
  "unit" text NOT NULL,
  "recurring" boolean DEFAULT false NOT NULL,
  "razorpay_item_id" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "addon_kind" addon_kind_enum DEFAULT 'variable_quota'::addon_kind_enum NOT NULL,
  "entitlement_key" entitlement_key_enum DEFAULT 'unit'::entitlement_key_enum NOT NULL,
  "billing_mode" addon_billing_mode_enum DEFAULT 'one_time'::addon_billing_mode_enum NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "limits_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "pricing_unit_size" integer DEFAULT 1 NOT NULL,
  "duration_days" integer
);
CREATE TABLE public."addon_carts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "user_id" uuid,
  "order_id" text,
  "currency" text DEFAULT 'INR'::text,
  "total_paise" integer NOT NULL,
  "items" jsonb NOT NULL,
  "applied_items" jsonb DEFAULT '[]'::jsonb,
  "status" text DEFAULT 'created'::text,
  "applied_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "coupon_id" uuid,
  "discount_paise" integer DEFAULT 0 NOT NULL
);
CREATE TABLE public."admin_idempotency_keys" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "admin_id" uuid NOT NULL,
  "endpoint" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "response_snapshot_json" jsonb NOT NULL,
  "status_code" integer NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "correlation_id" text
);
CREATE TABLE public."admin_mutation_audit_events" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "admin_id" uuid NOT NULL,
  "endpoint" text NOT NULL,
  "action" text NOT NULL,
  "entity_type" text NOT NULL,
  "entity_id" text,
  "before_state_json" jsonb,
  "after_state_json" jsonb,
  "correlation_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."admin_roles" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "role_name" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."admin_users" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "role" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "role_name" text DEFAULT 'support_admin'::text
);
CREATE TABLE public."audit_logs_archive" (
  "id" uuid NOT NULL,
  "company_id" uuid,
  "actor" text,
  "action" text NOT NULL,
  "status" text,
  "integration_system" text,
  "old_value" jsonb,
  "new_value" jsonb,
  "performed_by" uuid,
  "performed_by_email" text,
  "metadata" jsonb,
  "created_at" timestamp with time zone NOT NULL,
  "archived_at" timestamp with time zone DEFAULT now() NOT NULL,
  "archive_reason" text DEFAULT 'retention_policy'::text,
  "original_table" text DEFAULT 'audit_logs'::text
);
CREATE TABLE public."billing_events" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "provider" text NOT NULL,
  "event_id" text NOT NULL,
  "event_type" text NOT NULL,
  "payload_json" jsonb NOT NULL,
  "received_at" timestamp with time zone DEFAULT now() NOT NULL,
  "processed_at" timestamp with time zone,
  "process_status" text DEFAULT 'pending'::text NOT NULL,
  "error" text
);
CREATE TABLE public."billing_invoices" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "invoice_type" text DEFAULT 'subscription'::text NOT NULL,
  "status" text DEFAULT 'issued'::text NOT NULL,
  "reference" text,
  "plan" text,
  "amount" numeric(18,2) DEFAULT 0 NOT NULL,
  "base_amount" numeric(18,2) DEFAULT 0,
  "addons_amount" numeric(18,2) DEFAULT 0,
  "discount_amount" numeric(18,2) DEFAULT 0,
  "tax_amount" numeric(18,2) DEFAULT 0,
  "currency" text DEFAULT 'INR'::text NOT NULL,
  "provider" text DEFAULT 'razorpay'::text NOT NULL,
  "provider_invoice_id" text,
  "provider_payment_id" text,
  "provider_subscription_id" text,
  "period_start" timestamp with time zone,
  "period_end" timestamp with time zone,
  "due_at" timestamp with time zone,
  "issued_at" timestamp with time zone,
  "paid_at" timestamp with time zone,
  "invoice_pdf_url" text,
  "checkout_session_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "correlation_id" text,
  "tax_rate" numeric(6,4),
  "billing_cycle" text
);
CREATE TABLE public."billing_usage" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "billing_period_start" timestamp with time zone NOT NULL,
  "billing_period_end" timestamp with time zone NOT NULL,
  "plan" text NOT NULL,
  "unit_labels_quota" integer DEFAULT 0,
  "box_labels_quota" integer DEFAULT 0,
  "carton_labels_quota" integer DEFAULT 0,
  "pallet_labels_quota" integer DEFAULT 0,
  "user_seats_quota" integer DEFAULT 1,
  "unit_labels_used" integer DEFAULT 0,
  "box_labels_used" integer DEFAULT 0,
  "carton_labels_used" integer DEFAULT 0,
  "pallet_labels_used" integer DEFAULT 0,
  "user_seats_used" integer DEFAULT 1,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "sscc_labels_quota" integer DEFAULT 0,
  "sscc_labels_used" integer DEFAULT 0
);
CREATE TABLE public."boxes" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "carton_id" uuid,
  "company_id" uuid NOT NULL,
  "code" text,
  "meta" jsonb DEFAULT '{}'::jsonb,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sscc_level" text,
  "parent_sscc" text,
  "sku_id" uuid,
  "sscc" character varying(18),
  "sscc_with_ai" text,
  "pallet_id" uuid,
  "unit_sku_master_id" uuid,
  "generation_batch_id" uuid
);
CREATE TABLE public."cartons" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "pallet_id" uuid,
  "sku_id" uuid,
  "code" text,
  "meta" jsonb DEFAULT '{}'::jsonb,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sscc_level" text,
  "parent_sscc" text,
  "sscc" character varying(18),
  "sscc_with_ai" text,
  "unit_sku_master_id" uuid,
  "generation_batch_id" uuid
);
CREATE TABLE public."checkout_sessions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "owner_user_id" uuid NOT NULL,
  "idempotency_key" text NOT NULL,
  "quote_hash" text NOT NULL,
  "quote_payload_json" jsonb NOT NULL,
  "status" checkout_session_status_enum DEFAULT 'created'::checkout_session_status_enum NOT NULL,
  "selected_plan_template_id" uuid,
  "selected_plan_version_id" uuid,
  "coupon_code" text,
  "coupon_id" uuid,
  "coupon_snapshot_json" jsonb,
  "subscription_payload_json" jsonb,
  "topup_payload_json" jsonb,
  "provider_subscription_id" text,
  "provider_topup_order_id" text,
  "totals_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "completed_at" timestamp with time zone,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "correlation_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."code_generation_batches" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "batch_no" text NOT NULL,
  "generation_family" text NOT NULL,
  "source" text DEFAULT 'MANUAL'::text NOT NULL,
  "status" text DEFAULT 'PENDING'::text NOT NULL,
  "unit_sku_master_id" uuid,
  "sku_id" uuid,
  "sku_code_snapshot" text NOT NULL,
  "product_batch_snapshot" text,
  "code_mode" code_mode_enum,
  "symbol_type" text,
  "requested_qty" integer NOT NULL,
  "generated_qty" integer DEFAULT 0 NOT NULL,
  "failed_qty" integer DEFAULT 0 NOT NULL,
  "request_id" text,
  "created_by" uuid,
  "meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "gtin_snapshot" text
);
CREATE TABLE public."codes" (
  "id" bigint NOT NULL,
  "serial" text NOT NULL,
  "gtin" text,
  "batch" text,
  "mfd" date,
  "exp" date,
  "printed_by" text,
  "manual_serial" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now(),
  "mfg" date,
  "expiry" date,
  "gs1_payload" text,
  "printer_ref" bigint,
  "issued_by" text,
  "issued_at" timestamp with time zone DEFAULT now(),
  "secret_version" integer DEFAULT 1,
  "manual" boolean DEFAULT false,
  "format" text DEFAULT 'QR'::text,
  "printer_id" text,
  "status" text DEFAULT 'issued'::text
);
CREATE TABLE public."companies" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "company_name" text NOT NULL,
  "contact_person" text NOT NULL,
  "phone" text NOT NULL,
  "address" text NOT NULL,
  "gst_number" text,
  "gtin_prefix" text,
  "total_skus" integer,
  "industry" text NOT NULL,
  "business_type" text NOT NULL,
  "labels_per_month" text,
  "user_id" uuid NOT NULL,
  "paid_until" timestamp with time zone,
  "extra_erp_integrations" integer DEFAULT 0 NOT NULL,
  "subscription_updated_at" timestamp with time zone,
  "firm_type" text,
  "business_category" text,
  "pan" text,
  "erp_ingestion_mode" text DEFAULT 'unit'::text,
  "last_quota_rollover_at" timestamp with time zone,
  "profile_completed" boolean DEFAULT false NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now(),
  "gst" text,
  "deleted_at" timestamp with time zone,
  "freeze_reason" text,
  "is_frozen" boolean DEFAULT false,
  "subscription_page_seen_at" timestamp with time zone
);
CREATE TABLE public."company_addon_subscriptions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "addon_id" uuid NOT NULL,
  "quantity" integer NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "razorpay_subscription_item_id" text,
  "checkout_session_id" uuid,
  "starts_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ends_at" timestamp with time zone,
  "legacy_company_add_on_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "correlation_id" text,
  "source_quote_id" uuid
);
CREATE TABLE public."company_addon_topups" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "addon_id" uuid,
  "entitlement_key" entitlement_key_enum NOT NULL,
  "purchased_quantity" bigint NOT NULL,
  "consumed_quantity" bigint DEFAULT 0 NOT NULL,
  "status" text DEFAULT 'paid'::text NOT NULL,
  "checkout_session_id" uuid,
  "provider" text DEFAULT 'razorpay'::text NOT NULL,
  "provider_order_id" text,
  "provider_payment_id" text,
  "amount" numeric(18,2) DEFAULT 0 NOT NULL,
  "currency" text DEFAULT 'INR'::text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "correlation_id" text
);
CREATE TABLE public."company_handsets" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" text NOT NULL,
  "handset_id" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "activated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deactivated_at" timestamp with time zone,
  "monthly_fee" double precision DEFAULT 100 NOT NULL
);
CREATE TABLE public."company_seats" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" text NOT NULL,
  "seat_id" text NOT NULL,
  "active" boolean DEFAULT true NOT NULL,
  "activated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deactivated_at" timestamp with time zone,
  "monthly_fee" double precision DEFAULT 200 NOT NULL
);
CREATE TABLE public."company_subscriptions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "plan_version_id" uuid,
  "plan_template_id" uuid,
  "razorpay_subscription_id" text,
  "razorpay_customer_id" text,
  "current_period_start" timestamp with time zone,
  "current_period_end" timestamp with time zone,
  "next_billing_at" timestamp with time zone,
  "cancel_at_period_end" boolean DEFAULT false NOT NULL,
  "activated_at" timestamp with time zone,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "provider" text DEFAULT 'razorpay'::text NOT NULL,
  "provider_customer_id" text,
  "provider_subscription_id" text,
  "plan_code" text,
  "ended_at" timestamp with time zone,
  "billing_cycle" text,
  "start_date" timestamp with time zone,
  "renewal_date" timestamp with time zone,
  "unit_subscription_quota" integer DEFAULT 0 NOT NULL,
  "box_subscription_quota" integer DEFAULT 0 NOT NULL,
  "carton_subscription_quota" integer DEFAULT 0 NOT NULL,
  "pallet_subscription_quota" integer DEFAULT 0 NOT NULL,
  "seat_limit" integer DEFAULT 0 NOT NULL,
  "handset_limit" integer DEFAULT 0 NOT NULL,
  "plant_limit" integer DEFAULT 0 NOT NULL
);
CREATE TABLE public."coupon_redemptions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "coupon_id" uuid NOT NULL,
  "company_id" uuid NOT NULL,
  "quote_id" uuid,
  "invoice_id" uuid,
  "code" text NOT NULL,
  "status" text DEFAULT 'redeemed'::text NOT NULL,
  "discount_paise" integer DEFAULT 0 NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."coupons" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "code" text NOT NULL,
  "discount_type" text NOT NULL,
  "discount_value" integer NOT NULL,
  "max_discount_paise" integer,
  "active" boolean DEFAULT true NOT NULL,
  "valid_from" timestamp with time zone,
  "valid_until" timestamp with time zone,
  "usage_limit" integer,
  "used_count" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."demo_requests" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "company_name" text NOT NULL,
  "email" text NOT NULL,
  "phone" text NOT NULL,
  "message" text,
  "source" text DEFAULT 'landing'::text NOT NULL,
  "ip" text,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."discounts" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "code" text NOT NULL,
  "type" text NOT NULL,
  "value" numeric(12,2) NOT NULL,
  "valid_from" timestamp with time zone DEFAULT now() NOT NULL,
  "valid_to" timestamp with time zone,
  "usage_limit" integer,
  "usage_count" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "razorpay_offer_id" text,
  "scope" coupon_scope_enum DEFAULT 'both'::coupon_scope_enum NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."entitlement_operation_log" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "operation" text NOT NULL,
  "request_id" text NOT NULL,
  "response_json" jsonb,
  "created_at" timestamp with time zone DEFAULT now(),
  "metric" text,
  "quantity" integer
);
CREATE TABLE public."erp_import_sessions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "actor" uuid,
  "import_type" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "status" text DEFAULT 'processing'::text NOT NULL,
  "total_rows" integer DEFAULT 0 NOT NULL,
  "validated_rows" integer DEFAULT 0 NOT NULL,
  "imported_rows" integer DEFAULT 0 NOT NULL,
  "duplicate_rows" integer DEFAULT 0 NOT NULL,
  "skipped_rows" integer DEFAULT 0 NOT NULL,
  "invalid_rows" integer DEFAULT 0 NOT NULL,
  "response_status" integer DEFAULT 200 NOT NULL,
  "error_message" text,
  "result_json" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."generated_labels" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "user_id" uuid NOT NULL,
  "company_id" uuid,
  "label_type" text NOT NULL,
  "format" text NOT NULL,
  "quantity" integer DEFAULT 1,
  "gtin" text,
  "batch_no" text,
  "expiry_date" text
);
CREATE TABLE public."generation_jobs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "request_id" text,
  "sku_id" uuid,
  "packing_rule_id" uuid,
  "total_strips" bigint,
  "expected_boxes" integer,
  "expected_cartons" integer,
  "expected_pallets" integer,
  "status" text DEFAULT 'PENDING'::text NOT NULL,
  "error_text" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "generation_level" text
);
CREATE TABLE public."handset_activation_tokens" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "token_hash" text NOT NULL,
  "created_by" uuid,
  "intended_user" text,
  "max_activations" integer DEFAULT 10 NOT NULL,
  "activation_count" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."handset_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "handset_id" uuid,
  "event_type" text NOT NULL,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."handset_tokens" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "token" text NOT NULL,
  "high_scan" boolean DEFAULT false,
  "used" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now(),
  "disabled" boolean DEFAULT false NOT NULL,
  "activated_at" timestamp without time zone,
  "activated_handset" text,
  "used_count" integer DEFAULT 0,
  "max_activations" integer DEFAULT 10,
  "expired" boolean DEFAULT false
);
CREATE TABLE public."handsets" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "device_fingerprint" text NOT NULL,
  "high_scan_enabled" boolean DEFAULT false,
  "status" text DEFAULT 'ACTIVE'::text,
  "activated_at" timestamp with time zone DEFAULT now(),
  "deactivated_at" timestamp without time zone,
  "last_seen" timestamp without time zone,
  "token_id" uuid,
  "company_id" uuid NOT NULL,
  "device_id" text,
  "platform" text,
  "app_version" text,
  "device_name" text,
  "activated_by" uuid,
  "disabled_by" uuid,
  "disabled_at" timestamp with time zone
);
CREATE TABLE public."integrations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "system" text NOT NULL,
  "api_url" text NOT NULL,
  "api_key_secret_id" text NOT NULL,
  "sync_mode" text DEFAULT 'pull'::text,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."labels_units" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "company_id" uuid NOT NULL,
  "sku_id" uuid,
  "gtin" character varying(14),
  "batch" character varying(50) NOT NULL,
  "mfd" date NOT NULL,
  "expiry" date NOT NULL,
  "mrp" numeric(10,2) NOT NULL,
  "serial" character varying(100) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "gs1_payload" text NOT NULL,
  "box_id" uuid,
  "code_mode" code_mode_enum NOT NULL,
  "payload" text NOT NULL,
  "unit_sku_master_id" uuid,
  "generation_batch_id" uuid
);
CREATE TABLE public."operation_metrics" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "operation" text NOT NULL,
  "total_executions" integer DEFAULT 0,
  "successful" integer DEFAULT 0,
  "failed" integer DEFAULT 0,
  "total_duration_ms" bigint DEFAULT 0,
  "average_duration_ms" numeric(10,2),
  "last_execution_at" timestamp with time zone,
  "period_start" timestamp with time zone NOT NULL,
  "period_end" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."otp_verifications" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "email" text NOT NULL,
  "otp" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "verified" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."packaging_hierarchy" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "parent_code" text NOT NULL,
  "parent_level" text NOT NULL,
  "child_code" text NOT NULL,
  "child_level" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."packaging_rules" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "sku_id" uuid NOT NULL,
  "units_per_box" integer NOT NULL,
  "boxes_per_carton" integer NOT NULL,
  "cartons_per_pallet" integer NOT NULL,
  "is_locked" boolean DEFAULT false NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "used_at" timestamp without time zone
);
CREATE TABLE public."pallets" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "sku_id" uuid,
  "packing_rule_id" uuid,
  "sscc" character varying(18) NOT NULL,
  "sscc_with_ai" text,
  "meta" jsonb DEFAULT '{}'::jsonb,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sscc_level" text,
  "parent_sscc" text,
  "code" text,
  "unit_sku_master_id" uuid,
  "generation_batch_id" uuid
);
CREATE TABLE public."payment_events" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "event_id" text NOT NULL,
  "source" text DEFAULT 'razorpay'::text NOT NULL,
  "event_type" text NOT NULL,
  "company_id" uuid,
  "checkout_session_id" uuid,
  "payload_json" jsonb NOT NULL,
  "processing_status" text DEFAULT 'received'::text NOT NULL,
  "processed_at" timestamp with time zone,
  "error_message" text,
  "correlation_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."payment_intents" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "quote_id" uuid NOT NULL,
  "razorpay_order_id" text,
  "razorpay_payment_id" text,
  "amount_paise" integer NOT NULL,
  "status" text DEFAULT 'created'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "processed_at" timestamp with time zone,
  "processed_correlation_id" text,
  "correlation_id" text,
  "updated_at" timestamp with time zone DEFAULT now(),
  "provider" text,
  "provider_subscription_id" text,
  "provider_customer_id" text
);
CREATE TABLE public."plan_items" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "plan_id" uuid NOT NULL,
  "label" text NOT NULL,
  "value" text,
  "is_visible" boolean DEFAULT true NOT NULL,
  "display_order" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "limit_value" integer,
  "limit_type" text DEFAULT 'NONE'::text
);
CREATE TABLE public."plant_limit_profiles" (
  "plan_code" text NOT NULL,
  "plant_limit" integer NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."plants" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "name" text NOT NULL,
  "street_address" text NOT NULL,
  "city_state" text NOT NULL,
  "location_description" text,
  "status" text DEFAULT 'active'::text NOT NULL,
  "activated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "normalized_name" text GENERATED ALWAYS AS (lower(regexp_replace(TRIM(BOTH FROM name), '\s+'::text, ' '::text, 'g'::text))) STORED
);
CREATE TABLE public."printers" (
  "id" bigint DEFAULT nextval('printers_id_seq'::regclass) NOT NULL,
  "printer_id" text NOT NULL,
  "name" text NOT NULL,
  "owner_user_id" uuid,
  "printer_secret" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "registered_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_checkin" timestamp with time zone,
  "meta" jsonb DEFAULT '{}'::jsonb,
  "company_id" uuid
);
CREATE TABLE public."product_batches" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "company_name" text NOT NULL,
  "contact_person" text NOT NULL,
  "email" text NOT NULL,
  "phone" text NOT NULL,
  "address" text NOT NULL,
  "gst_number" text NOT NULL,
  "gtin" text,
  "sku_name" text NOT NULL,
  "batch_no" text NOT NULL,
  "mfd" date NOT NULL,
  "expiry" date NOT NULL,
  "mrp" numeric(10,2) NOT NULL,
  "labels_count" bigint NOT NULL,
  "generated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."quota_allocations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "quota_type" text NOT NULL,
  "resource" text NOT NULL,
  "amount" integer NOT NULL,
  "source" text NOT NULL,
  "expires_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "source_quote_id" uuid,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "subscription_id" uuid,
  "allocation_key" text,
  "period_start" timestamp with time zone
);
CREATE TABLE public."quota_balances" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "kind" text NOT NULL,
  "base_quota" bigint DEFAULT 0 NOT NULL,
  "addon_quota" bigint DEFAULT 0 NOT NULL,
  "used" bigint DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."quotes" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "plan_id" text,
  "addons_json" jsonb NOT NULL,
  "discount_paise" integer DEFAULT 0 NOT NULL,
  "taxable_subtotal_paise" integer NOT NULL,
  "gst_paise" integer NOT NULL,
  "final_total_paise" integer NOT NULL,
  "currency" text DEFAULT 'INR'::text NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "plan_snapshot_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "totals_snapshot_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "fulfilled_at" timestamp with time zone,
  "coupon_id" uuid,
  "coupon_code" text,
  "coupon_snapshot_json" jsonb DEFAULT '{}'::jsonb NOT NULL
);
CREATE TABLE public."razorpay_orders" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "order_id" text NOT NULL,
  "payment_id" text,
  "amount" numeric(10,2) NOT NULL,
  "amount_paise" integer NOT NULL,
  "currency" text DEFAULT 'INR'::text,
  "receipt" text,
  "status" text,
  "purpose" text,
  "paid_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."route_metrics" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "route" text NOT NULL,
  "method" text NOT NULL,
  "total_requests" integer DEFAULT 0,
  "successful" integer DEFAULT 0,
  "failed" integer DEFAULT 0,
  "total_duration_ms" bigint DEFAULT 0,
  "average_duration_ms" numeric(10,2),
  "last_request_at" timestamp with time zone,
  "period_start" timestamp with time zone NOT NULL,
  "period_end" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."scan_logs_backup_20261021" (
  "id" bigint,
  "raw_scan" text,
  "parsed" jsonb,
  "code_id" bigint,
  "scanner_printer_id" bigint,
  "scanned_at" timestamp with time zone,
  "ip" inet,
  "metadata" jsonb,
  "company_id" uuid,
  "endpoint" text,
  "idempotency_key" text,
  "request_hash" text
);
CREATE TABLE public."scan_logs" (
  "id" bigint DEFAULT nextval('scan_logs_id_seq'::regclass) NOT NULL,
  "raw_scan" text NOT NULL,
  "parsed" jsonb,
  "code_id" bigint,
  "scanner_printer_id" bigint,
  "scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "ip" inet,
  "metadata" jsonb DEFAULT '{}'::jsonb,
  "company_id" uuid,
  "endpoint" text,
  "idempotency_key" text,
  "request_hash" text,
  "status" text,
  "handset_id" uuid
);
CREATE TABLE public."scanner_request_idempotency" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "endpoint" text NOT NULL,
  "scope_key" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "state" text DEFAULT 'PENDING'::text NOT NULL,
  "status_code" integer,
  "response_snapshot_json" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."scanner_serial_registry" (
  "company_id" uuid NOT NULL,
  "serial" text NOT NULL,
  "first_scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_scanned_at" timestamp with time zone DEFAULT now() NOT NULL,
  "scan_count" bigint DEFAULT 1 NOT NULL
);
CREATE TABLE public."seat_invitations" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "seat_id" uuid NOT NULL,
  "company_id" uuid NOT NULL,
  "token_hash" text NOT NULL,
  "sent_to_email" text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "email" text NOT NULL,
  "role" text NOT NULL,
  "created_by" uuid
);
CREATE TABLE public."seat_limit_profiles" (
  "plan_code" text NOT NULL,
  "seat_limit" integer NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."seat_plant_assignments" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "seat_id" uuid NOT NULL,
  "plant_id" uuid NOT NULL,
  "status" text DEFAULT 'active'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."seats" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "user_id" uuid,
  "email" text,
  "role" text DEFAULT 'operator'::text,
  "active" boolean DEFAULT false,
  "status" text DEFAULT 'pending'::text,
  "invited_at" timestamp with time zone,
  "activated_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone DEFAULT now(),
  "normalized_email" text GENERATED ALWAYS AS (lower(TRIM(BOTH FROM email))) STORED,
  "full_name" text
);
CREATE TABLE public."skus" (
  "id" uuid DEFAULT uuid_generate_v4() NOT NULL,
  "company_id" uuid NOT NULL,
  "sku_code" character varying(100) NOT NULL,
  "sku_name" character varying(255) NOT NULL,
  "created_at" timestamp with time zone DEFAULT now(),
  "updated_at" timestamp with time zone,
  "deleted_at" timestamp with time zone,
  "gtin" text
);
CREATE TABLE public."sscc_counters" (
  "sequence_key" text NOT NULL,
  "last_serial" bigint DEFAULT 0 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."strips_map" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "strip_code" text NOT NULL,
  "box_id" uuid,
  "carton_id" uuid,
  "pallet_id" uuid,
  "sku_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."subscription_plan_templates" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "razorpay_plan_id" text,
  "billing_cycle" text NOT NULL,
  "amount_from_razorpay" bigint DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "description" text,
  "plan_price" bigint DEFAULT 0 NOT NULL,
  "pricing_unit_size" integer DEFAULT 1 NOT NULL
);
CREATE TABLE public."subscription_plan_versions" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "template_id" uuid NOT NULL,
  "version_number" integer NOT NULL,
  "unit_limit" integer DEFAULT 0 NOT NULL,
  "box_limit" integer DEFAULT 0 NOT NULL,
  "carton_limit" integer DEFAULT 0 NOT NULL,
  "pallet_limit" integer DEFAULT 0 NOT NULL,
  "seat_limit" integer DEFAULT 0 NOT NULL,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "plant_limit" integer DEFAULT 0 NOT NULL,
  "handset_limit" integer DEFAULT 0 NOT NULL,
  "effective_from" timestamp with time zone DEFAULT now() NOT NULL,
  "effective_to" timestamp with time zone,
  "change_note" text,
  "limits_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "unit_quota_units" integer DEFAULT 0 NOT NULL,
  "box_quota_units" integer DEFAULT 0 NOT NULL,
  "carton_quota_units" integer DEFAULT 0 NOT NULL,
  "pallet_quota_units" integer DEFAULT 0 NOT NULL
);
CREATE TABLE public."support_requests" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "full_name" text NOT NULL,
  "company_name" text NOT NULL,
  "email" text NOT NULL,
  "category" text NOT NULL,
  "priority" text DEFAULT 'normal'::text NOT NULL,
  "message" text NOT NULL,
  "company_id" uuid,
  "ip" text,
  "user_agent" text,
  "created_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."unit_sku_master" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "sku_code" text NOT NULL,
  "gtin" text,
  "batch" text NOT NULL,
  "expiry" date NOT NULL,
  "mfd" date,
  "mrp" numeric(10,2),
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone
);
CREATE TABLE public."usage_counters" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "metric_type" text NOT NULL,
  "period_start" date NOT NULL,
  "period_end" date NOT NULL,
  "used_quantity" integer DEFAULT 0 NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."usage_events" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "metric_type" text NOT NULL,
  "quantity" integer DEFAULT 1 NOT NULL,
  "source" text NOT NULL,
  "reference_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "request_id" text,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL
);
CREATE TABLE public."user_idempotency_keys" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "endpoint" text NOT NULL,
  "idempotency_key" text NOT NULL,
  "request_hash" text NOT NULL,
  "response_snapshot_json" jsonb NOT NULL,
  "status_code" integer NOT NULL,
  "correlation_id" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."user_profiles" (
  "id" uuid DEFAULT auth.uid() NOT NULL,
  "full_name" text NOT NULL,
  "email" text NOT NULL,
  "phone" text,
  "created_at" timestamp without time zone DEFAULT now(),
  "updated_at" timestamp without time zone DEFAULT now(),
  "user_id" uuid
);
CREATE TABLE public."webhook_events" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "event_id" text NOT NULL,
  "event_type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "processed" boolean DEFAULT false,
  "created_at" timestamp with time zone DEFAULT now()
);
CREATE TABLE public."zoho_contact_mapping" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" text NOT NULL,
  "zoho_contact_id" text NOT NULL,
  "zoho_contact_name" text NOT NULL,
  "last_synced_at" timestamp with time zone DEFAULT now() NOT NULL,
  "sync_status" text DEFAULT 'synced'::text NOT NULL,
  "sync_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."zoho_item_mapping" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "item_type" text NOT NULL,
  "item_name" text NOT NULL,
  "zoho_item_id" text NOT NULL,
  "zoho_item_name" text NOT NULL,
  "unit_price" numeric(18,2) NOT NULL,
  "tax_id" text,
  "account_id" text,
  "description" text,
  "is_active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."zoho_oauth_tokens" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "access_token" text NOT NULL,
  "refresh_token" text NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "scope" text,
  "api_domain" text DEFAULT 'https://www.zohoapis.in'::text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."zoho_organization_config" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "organization_id" text NOT NULL,
  "organization_name" text NOT NULL,
  "currency_code" text DEFAULT 'INR'::text NOT NULL,
  "currency_symbol" text DEFAULT '₹'::text NOT NULL,
  "tax_name" text DEFAULT 'GST'::text,
  "tax_percentage" numeric(5,2) DEFAULT 18.00,
  "invoice_prefix" text DEFAULT 'INV'::text,
  "logo_url" text,
  "terms" text,
  "notes" text,
  "custom_fields" jsonb DEFAULT '{}'::jsonb,
  "sync_enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."distributed_rate_limits" (
  "key" text NOT NULL,
  "tokens" numeric NOT NULL,
  "last_refill_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."notification_delivery_logs" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "event_type" text NOT NULL,
  "company_id" uuid,
  "recipient_email" text NOT NULL,
  "status" text DEFAULT 'pending'::text NOT NULL,
  "sent_at" timestamp with time zone,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "idempotency_key" text NOT NULL,
  "last_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE public."subscription_quota_periods" (
  "id" uuid DEFAULT gen_random_uuid() NOT NULL,
  "company_id" uuid NOT NULL,
  "subscription_id" uuid NOT NULL,
  "period_start" timestamp with time zone NOT NULL,
  "period_end" timestamp with time zone NOT NULL,
  "source" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "plan_version_id" uuid,
  "quota_snapshot_json" jsonb
);
ALTER TABLE public."ack_logs" ADD CONSTRAINT "ack_logs_pkey" PRIMARY KEY (id);
ALTER TABLE public."add_ons" ADD CONSTRAINT "add_ons_duration_days_check" CHECK (duration_days IS NULL OR (duration_days = ANY (ARRAY[30, 60, 90])));
ALTER TABLE public."add_ons" ADD CONSTRAINT "add_ons_pkey" PRIMARY KEY (id);
ALTER TABLE public."add_ons" ADD CONSTRAINT "add_ons_price_check" CHECK (price >= 0::numeric);
ALTER TABLE public."addon_carts" ADD CONSTRAINT "addon_carts_pkey" PRIMARY KEY (id);
ALTER TABLE public."admin_idempotency_keys" ADD CONSTRAINT "admin_idempotency_keys_pkey" PRIMARY KEY (id);
ALTER TABLE public."admin_mutation_audit_events" ADD CONSTRAINT "admin_mutation_audit_events_pkey" PRIMARY KEY (id);
ALTER TABLE public."admin_roles" ADD CONSTRAINT "admin_roles_pkey" PRIMARY KEY (id);
ALTER TABLE public."admin_roles" ADD CONSTRAINT "admin_roles_role_name_check" CHECK (role_name = ANY (ARRAY['super_admin'::text, 'billing_admin'::text, 'support_admin'::text]));
ALTER TABLE public."admin_roles" ADD CONSTRAINT "admin_roles_role_name_key" UNIQUE (role_name);
ALTER TABLE public."admin_users" ADD CONSTRAINT "admin_users_pkey" PRIMARY KEY (id);
ALTER TABLE public."admin_users" ADD CONSTRAINT "admin_users_role_name_check" CHECK (role_name = ANY (ARRAY['super_admin'::text, 'billing_admin'::text, 'support_admin'::text]));
ALTER TABLE public."admin_users" ADD CONSTRAINT "admin_users_user_id_key" UNIQUE (user_id);
ALTER TABLE public."audit_logs_archive" ADD CONSTRAINT "audit_logs_archive_pkey" PRIMARY KEY (id);
ALTER TABLE public."audit_logs" ADD CONSTRAINT "audit_logs_pkey" PRIMARY KEY (id);
ALTER TABLE public."audit_logs" ADD CONSTRAINT "audit_logs_status_check" CHECK (status = ANY (ARRAY['success'::text, 'failed'::text]));
ALTER TABLE public."billing_events" ADD CONSTRAINT "billing_events_pkey" PRIMARY KEY (id);
ALTER TABLE public."billing_events" ADD CONSTRAINT "billing_events_process_status_check" CHECK (process_status = ANY (ARRAY['pending'::text, 'processed'::text, 'failed'::text]));
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_amount_check" CHECK (amount >= 0::numeric);
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_invoice_type_check" CHECK (invoice_type = ANY (ARRAY['subscription'::text, 'addon_recurring'::text, 'addon_topup'::text, 'adjustment'::text]));
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_pkey" PRIMARY KEY (id);
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_status_check" CHECK (status = ANY (ARRAY['draft'::text, 'issued'::text, 'paid'::text, 'payment_failed'::text, 'void'::text]));
ALTER TABLE public."billing_usage" ADD CONSTRAINT "billing_usage_pkey" PRIMARY KEY (id);
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_pkey" PRIMARY KEY (id);
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_sscc_level_check" CHECK (sscc_level = ANY (ARRAY['box'::text, 'carton'::text, 'pallet'::text]));
ALTER TABLE public."cartons" ADD CONSTRAINT "cartons_pkey" PRIMARY KEY (id);
ALTER TABLE public."cartons" ADD CONSTRAINT "cartons_sscc_level_check" CHECK (sscc_level = ANY (ARRAY['box'::text, 'carton'::text, 'pallet'::text]));
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_company_id_idempotency_key_key" UNIQUE (company_id, idempotency_key);
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_pkey" PRIMARY KEY (id);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "chk_boxes_per_carton_positive" CHECK (boxes_per_carton > 0);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "chk_cartons_per_pallet_positive" CHECK (cartons_per_pallet > 0);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "chk_units_per_box_positive" CHECK (units_per_box > 0);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_batch_no_key" UNIQUE (batch_no);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_failed_qty_check" CHECK (failed_qty >= 0);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_generated_qty_check" CHECK (generated_qty >= 0);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_generation_family_check" CHECK (generation_family = ANY (ARRAY['UNIT'::text, 'SSCC'::text]));
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_pkey" PRIMARY KEY (id);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_requested_qty_check" CHECK (requested_qty > 0);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_source_check" CHECK (source = ANY (ARRAY['MANUAL'::text, 'CSV'::text, 'ERP'::text, 'API'::text]));
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_status_check" CHECK (status = ANY (ARRAY['PENDING'::text, 'SUCCESS'::text, 'PARTIAL_FAILED'::text, 'FAILED'::text]));
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_symbol_type_check" CHECK (symbol_type = ANY (ARRAY['QR'::text, 'DATAMATRIX'::text]));
ALTER TABLE public."codes" ADD CONSTRAINT "codes_pkey" PRIMARY KEY (id);
ALTER TABLE public."codes" ADD CONSTRAINT "codes_serial_key" UNIQUE (serial);
ALTER TABLE public."codes" ADD CONSTRAINT "codes_status_check" CHECK (status = ANY (ARRAY['issued'::text, 'verified'::text, 'expired'::text, 'recalled'::text, 'blacklisted'::text]));
ALTER TABLE public."companies" ADD CONSTRAINT "companies_erp_ingestion_mode_check" CHECK (erp_ingestion_mode = ANY (ARRAY['unit'::text, 'sscc'::text, 'both'::text]));
ALTER TABLE public."companies" ADD CONSTRAINT "companies_gst_number_key" UNIQUE (gst_number);
ALTER TABLE public."companies" ADD CONSTRAINT "companies_industry_check" CHECK (industry = ANY (ARRAY['Pharmaceutical'::text, 'Biotechnology'::text, 'Medical Devices'::text, 'Healthcare'::text, 'Food & Beverage'::text, 'Cosmetics & Personal Care'::text, 'Agriculture & Seeds'::text, 'Chemicals'::text, 'Electronics'::text, 'Automotive'::text, 'Consumer Goods'::text, 'Logistics & Distribution'::text]));
ALTER TABLE public."companies" ADD CONSTRAINT "companies_pkey" PRIMARY KEY (id);
ALTER TABLE public."companies" ADD CONSTRAINT "companies_user_id_key" UNIQUE (user_id);
ALTER TABLE public."companies" ADD CONSTRAINT "companies_user_id_unique" UNIQUE (user_id);
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_pkey" PRIMARY KEY (id);
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_quantity_check" CHECK (quantity > 0);
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_status_check" CHECK (status = ANY (ARRAY['active'::text, 'paused'::text, 'cancelled'::text, 'expired'::text]));
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_amount_check" CHECK (amount >= 0::numeric);
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_consumed_quantity_check" CHECK (consumed_quantity >= 0);
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_pkey" PRIMARY KEY (id);
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_purchased_quantity_check" CHECK (purchased_quantity > 0);
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_status_check" CHECK (status = ANY (ARRAY['created'::text, 'paid'::text, 'failed'::text, 'cancelled'::text, 'expired'::text, 'consumed'::text]));
ALTER TABLE public."company_handsets" ADD CONSTRAINT "company_handsets_pkey" PRIMARY KEY (id);
ALTER TABLE public."company_seats" ADD CONSTRAINT "company_seats_pkey" PRIMARY KEY (id);
ALTER TABLE public."company_subscriptions" ADD CONSTRAINT "company_subscriptions_pkey" PRIMARY KEY (id);
ALTER TABLE public."company_subscriptions" ADD CONSTRAINT "company_subscriptions_status_check" CHECK (status = ANY (ARRAY['active'::text, 'pending'::text, 'pending_payment'::text, 'expired'::text, 'cancelled'::text]));
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_discount_paise_check" CHECK (discount_paise >= 0);
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY (id);
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_status_check" CHECK (status = ANY (ARRAY['redeemed'::text, 'reversed'::text]));
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_code_key" UNIQUE (code);
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_discount_type_check" CHECK (discount_type = ANY (ARRAY['percentage'::text, 'flat'::text]));
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_discount_value_check" CHECK (discount_value >= 0);
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_max_discount_paise_check" CHECK (max_discount_paise IS NULL OR max_discount_paise >= 0);
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_pkey" PRIMARY KEY (id);
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_usage_limit_check" CHECK (usage_limit IS NULL OR usage_limit >= 0);
ALTER TABLE public."coupons" ADD CONSTRAINT "coupons_used_count_check" CHECK (used_count >= 0);
ALTER TABLE public."demo_requests" ADD CONSTRAINT "demo_requests_pkey" PRIMARY KEY (id);
ALTER TABLE public."discounts" ADD CONSTRAINT "discounts_code_key" UNIQUE (code);
ALTER TABLE public."discounts" ADD CONSTRAINT "discounts_pkey" PRIMARY KEY (id);
ALTER TABLE public."discounts" ADD CONSTRAINT "discounts_type_check" CHECK (type = ANY (ARRAY['percentage'::text, 'flat'::text]));
ALTER TABLE public."discounts" ADD CONSTRAINT "discounts_valid_window_check" CHECK (valid_to IS NULL OR valid_to >= valid_from);
ALTER TABLE public."discounts" ADD CONSTRAINT "discounts_value_check" CHECK (value >= 0::numeric);
ALTER TABLE public."distributed_rate_limits" ADD CONSTRAINT "distributed_rate_limits_pkey" PRIMARY KEY (key);
ALTER TABLE public."entitlement_operation_log" ADD CONSTRAINT "entitlement_operation_log_pkey" PRIMARY KEY (id);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_duplicate_rows_check" CHECK (duplicate_rows >= 0);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_import_type_check" CHECK (import_type = ANY (ARRAY['unit'::text, 'sscc'::text]));
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_imported_rows_check" CHECK (imported_rows >= 0);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_invalid_rows_check" CHECK (invalid_rows >= 0);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_pkey" PRIMARY KEY (id);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_response_status_check" CHECK (response_status >= 100 AND response_status <= 599);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_skipped_rows_check" CHECK (skipped_rows >= 0);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_status_check" CHECK (status = ANY (ARRAY['processing'::text, 'completed'::text, 'failed'::text]));
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_total_rows_check" CHECK (total_rows >= 0);
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_validated_rows_check" CHECK (validated_rows >= 0);
ALTER TABLE public."generated_labels" ADD CONSTRAINT "generated_labels_pkey" PRIMARY KEY (id);
ALTER TABLE public."generation_jobs" ADD CONSTRAINT "generation_jobs_generation_level_check" CHECK (generation_level = ANY (ARRAY['UNIT'::text, 'BOX'::text, 'CARTON'::text, 'PALLET'::text]));
ALTER TABLE public."generation_jobs" ADD CONSTRAINT "generation_jobs_pkey" PRIMARY KEY (id);
ALTER TABLE public."generation_jobs" ADD CONSTRAINT "generation_jobs_request_id_key" UNIQUE (request_id);
ALTER TABLE public."handset_activation_tokens" ADD CONSTRAINT "handset_activation_tokens_activation_count_check" CHECK (activation_count >= 0);
ALTER TABLE public."handset_activation_tokens" ADD CONSTRAINT "handset_activation_tokens_max_activations_check" CHECK (max_activations > 0);
ALTER TABLE public."handset_activation_tokens" ADD CONSTRAINT "handset_activation_tokens_pkey" PRIMARY KEY (id);
ALTER TABLE public."handset_logs" ADD CONSTRAINT "handset_logs_pkey" PRIMARY KEY (id);
ALTER TABLE public."handset_tokens" ADD CONSTRAINT "handset_tokens_pkey" PRIMARY KEY (id);
ALTER TABLE public."handset_tokens" ADD CONSTRAINT "handset_tokens_token_key" UNIQUE (token);
ALTER TABLE public."handsets" ADD CONSTRAINT "handsets_device_fingerprint_key" UNIQUE (device_fingerprint);
ALTER TABLE public."handsets" ADD CONSTRAINT "handsets_pkey" PRIMARY KEY (id);
ALTER TABLE public."integrations" ADD CONSTRAINT "integrations_pkey" PRIMARY KEY (id);
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_pkey" PRIMARY KEY (id);
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_unique_company_gtin_serial" UNIQUE (company_id, gtin, serial);
ALTER TABLE public."notification_delivery_logs" ADD CONSTRAINT "notification_delivery_logs_idempotency_key_key" UNIQUE (idempotency_key);
ALTER TABLE public."notification_delivery_logs" ADD CONSTRAINT "notification_delivery_logs_pkey" PRIMARY KEY (id);
ALTER TABLE public."notification_delivery_logs" ADD CONSTRAINT "notification_delivery_logs_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text]));
ALTER TABLE public."operation_metrics" ADD CONSTRAINT "operation_metrics_operation_period_start_period_end_key" UNIQUE (operation, period_start, period_end);
ALTER TABLE public."operation_metrics" ADD CONSTRAINT "operation_metrics_pkey" PRIMARY KEY (id);
ALTER TABLE public."otp_verifications" ADD CONSTRAINT "otp_verifications_pkey" PRIMARY KEY (id);
ALTER TABLE public."packaging_hierarchy" ADD CONSTRAINT "packaging_hierarchy_pkey" PRIMARY KEY (id);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "packaging_rules_boxes_per_carton_check" CHECK (boxes_per_carton > 0);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "packaging_rules_cartons_per_pallet_check" CHECK (cartons_per_pallet > 0);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "packaging_rules_pkey" PRIMARY KEY (id);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "packaging_rules_units_per_box_check" CHECK (units_per_box > 0);
ALTER TABLE public."pallets" ADD CONSTRAINT "pallets_pkey" PRIMARY KEY (id);
ALTER TABLE public."pallets" ADD CONSTRAINT "pallets_sscc_key" UNIQUE (sscc);
ALTER TABLE public."pallets" ADD CONSTRAINT "pallets_sscc_level_check" CHECK (sscc_level = ANY (ARRAY['box'::text, 'carton'::text, 'pallet'::text]));
ALTER TABLE public."payment_events" ADD CONSTRAINT "payment_events_event_id_key" UNIQUE (event_id);
ALTER TABLE public."payment_events" ADD CONSTRAINT "payment_events_pkey" PRIMARY KEY (id);
ALTER TABLE public."payment_events" ADD CONSTRAINT "payment_events_processing_status_check" CHECK (processing_status = ANY (ARRAY['received'::text, 'processing'::text, 'processed'::text, 'failed'::text, 'ignored_duplicate'::text]));
ALTER TABLE public."payment_intents" ADD CONSTRAINT "payment_intents_pkey" PRIMARY KEY (id);
ALTER TABLE public."payment_intents" ADD CONSTRAINT "payment_intents_quote_id_unique" UNIQUE (quote_id);
ALTER TABLE public."payment_intents" ADD CONSTRAINT "payment_intents_razorpay_order_id_key" UNIQUE (razorpay_order_id);
ALTER TABLE public."payment_intents" ADD CONSTRAINT "payment_intents_razorpay_payment_id_key" UNIQUE (razorpay_payment_id);
ALTER TABLE public."plan_items" ADD CONSTRAINT "plan_items_limit_type_check" CHECK (limit_type = ANY (ARRAY['HARD'::text, 'SOFT'::text, 'NONE'::text]));
ALTER TABLE public."plan_items" ADD CONSTRAINT "plan_items_pkey" PRIMARY KEY (id);
ALTER TABLE public."plant_limit_profiles" ADD CONSTRAINT "plant_limit_profiles_pkey" PRIMARY KEY (plan_code);
ALTER TABLE public."plant_limit_profiles" ADD CONSTRAINT "plant_limit_profiles_plant_limit_check" CHECK (plant_limit >= 0);
ALTER TABLE public."plants" ADD CONSTRAINT "plants_pkey" PRIMARY KEY (id);
ALTER TABLE public."plants" ADD CONSTRAINT "plants_status_check" CHECK (status = ANY (ARRAY['active'::text, 'deactivated'::text]));
ALTER TABLE public."printers" ADD CONSTRAINT "printers_pkey" PRIMARY KEY (id);
ALTER TABLE public."printers" ADD CONSTRAINT "printers_printer_id_key" UNIQUE (printer_id);
ALTER TABLE public."product_batches" ADD CONSTRAINT "product_batches_pkey" PRIMARY KEY (id);
ALTER TABLE public."quota_allocations" ADD CONSTRAINT "quota_allocations_pkey" PRIMARY KEY (id);
ALTER TABLE public."quota_balances" ADD CONSTRAINT "quota_balances_company_kind_unique" UNIQUE (company_id, kind);
ALTER TABLE public."quota_balances" ADD CONSTRAINT "quota_balances_pkey" PRIMARY KEY (id);
ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_pkey" PRIMARY KEY (id);
ALTER TABLE public."razorpay_orders" ADD CONSTRAINT "razorpay_orders_order_id_key" UNIQUE (order_id);
ALTER TABLE public."razorpay_orders" ADD CONSTRAINT "razorpay_orders_pkey" PRIMARY KEY (id);
ALTER TABLE public."route_metrics" ADD CONSTRAINT "route_metrics_pkey" PRIMARY KEY (id);
ALTER TABLE public."route_metrics" ADD CONSTRAINT "route_metrics_route_method_period_start_period_end_key" UNIQUE (route, method, period_start, period_end);
ALTER TABLE public."scan_logs" ADD CONSTRAINT "scan_logs_pkey" PRIMARY KEY (id);
ALTER TABLE public."scanner_request_idempotency" ADD CONSTRAINT "scanner_request_idempotency_endpoint_check" CHECK (endpoint = ANY (ARRAY['/api/scan'::text, '/api/verify'::text]));
ALTER TABLE public."scanner_request_idempotency" ADD CONSTRAINT "scanner_request_idempotency_endpoint_scope_key_idempotency__key" UNIQUE (endpoint, scope_key, idempotency_key);
ALTER TABLE public."scanner_request_idempotency" ADD CONSTRAINT "scanner_request_idempotency_pkey" PRIMARY KEY (id);
ALTER TABLE public."scanner_request_idempotency" ADD CONSTRAINT "scanner_request_idempotency_state_check" CHECK (state = ANY (ARRAY['PENDING'::text, 'COMPLETED'::text]));
ALTER TABLE public."scanner_serial_registry" ADD CONSTRAINT "scanner_serial_registry_pkey" PRIMARY KEY (company_id, serial);
ALTER TABLE public."seat_invitations" ADD CONSTRAINT "seat_invitations_pkey" PRIMARY KEY (id);
ALTER TABLE public."seat_invitations" ADD CONSTRAINT "seat_invitations_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'accepted'::text, 'expired'::text, 'revoked'::text]));
ALTER TABLE public."seat_limit_profiles" ADD CONSTRAINT "seat_limit_profiles_pkey" PRIMARY KEY (plan_code);
ALTER TABLE public."seat_limit_profiles" ADD CONSTRAINT "seat_limit_profiles_seat_limit_check" CHECK (seat_limit >= 0);
ALTER TABLE public."seat_plant_assignments" ADD CONSTRAINT "seat_plant_assignments_pkey" PRIMARY KEY (id);
ALTER TABLE public."seat_plant_assignments" ADD CONSTRAINT "seat_plant_assignments_status_check" CHECK (status = ANY (ARRAY['active'::text, 'deactivated'::text]));
ALTER TABLE public."seats" ADD CONSTRAINT "seats_pkey" PRIMARY KEY (id);
ALTER TABLE public."seats" ADD CONSTRAINT "seats_role_check" CHECK (role = ANY (ARRAY['admin'::text, 'operator'::text, 'viewer'::text]));
ALTER TABLE public."seats" ADD CONSTRAINT "seats_status_check" CHECK (status = ANY (ARRAY['pending'::text, 'active'::text, 'inactive'::text, 'revoked'::text]));
ALTER TABLE public."skus" ADD CONSTRAINT "skus_company_id_sku_code_key" UNIQUE (company_id, sku_code);
ALTER TABLE public."skus" ADD CONSTRAINT "skus_company_sku_code_unique" UNIQUE (company_id, sku_code);
ALTER TABLE public."skus" ADD CONSTRAINT "skus_pkey" PRIMARY KEY (id);
ALTER TABLE public."sscc_counters" ADD CONSTRAINT "sscc_counters_pkey" PRIMARY KEY (sequence_key);
ALTER TABLE public."strips_map" ADD CONSTRAINT "strips_map_pkey" PRIMARY KEY (id);
ALTER TABLE public."strips_map" ADD CONSTRAINT "strips_map_strip_code_key" UNIQUE (strip_code);
ALTER TABLE public."subscription_plan_templates" ADD CONSTRAINT "subscription_plan_templates_amount_from_razorpay_check" CHECK (amount_from_razorpay >= 0);
ALTER TABLE public."subscription_plan_templates" ADD CONSTRAINT "subscription_plan_templates_billing_cycle_check" CHECK (billing_cycle = ANY (ARRAY['monthly'::text, 'yearly'::text]));
ALTER TABLE public."subscription_plan_templates" ADD CONSTRAINT "subscription_plan_templates_pkey" PRIMARY KEY (id);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_box_limit_check" CHECK (box_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_carton_limit_check" CHECK (carton_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_handset_limit_check" CHECK (handset_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_pallet_limit_check" CHECK (pallet_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_pkey" PRIMARY KEY (id);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_plant_limit_check" CHECK (plant_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_seat_limit_check" CHECK (seat_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_template_id_version_number_key" UNIQUE (template_id, version_number);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_unit_limit_check" CHECK (unit_limit >= 0);
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_version_number_check" CHECK (version_number > 0);
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_once" UNIQUE (subscription_id, period_start);
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_pkey" PRIMARY KEY (id);
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_source_check" CHECK (source = ANY (ARRAY['free_monthly'::text, 'paid_monthly'::text, 'paid_yearly'::text]));
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_valid_window" CHECK (period_end > period_start);
ALTER TABLE public."support_requests" ADD CONSTRAINT "support_requests_pkey" PRIMARY KEY (id);
ALTER TABLE public."companies" ADD CONSTRAINT "unique_company_per_user" UNIQUE (user_id);
ALTER TABLE public."codes" ADD CONSTRAINT "unique_gtin_serial" UNIQUE (gtin, serial);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_batch_not_blank" CHECK (btrim(batch) <> ''::text);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_gtin_not_blank" CHECK (gtin IS NULL OR btrim(gtin) <> ''::text);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_mrp_nonnegative" CHECK (mrp IS NULL OR mrp >= 0::numeric);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_pkey" PRIMARY KEY (id);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_sku_code_not_blank" CHECK (btrim(sku_code) <> ''::text);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "uq_company_sku" UNIQUE (company_id, sku_id);
ALTER TABLE public."usage_counters" ADD CONSTRAINT "usage_counters_company_id_metric_type_period_start_key" UNIQUE (company_id, metric_type, period_start);
ALTER TABLE public."usage_counters" ADD CONSTRAINT "usage_counters_metric_type_check" CHECK (metric_type = ANY (ARRAY['UNIT'::text, 'BOX'::text, 'CARTON'::text, 'SSCC'::text, 'API'::text]));
ALTER TABLE public."usage_counters" ADD CONSTRAINT "usage_counters_pkey" PRIMARY KEY (id);
ALTER TABLE public."usage_counters" ADD CONSTRAINT "usage_counters_used_quantity_check" CHECK (used_quantity >= 0);
ALTER TABLE public."usage_events" ADD CONSTRAINT "usage_events_metric_type_check" CHECK (metric_type = ANY (ARRAY['UNIT'::text, 'BOX'::text, 'CARTON'::text, 'SSCC'::text, 'API'::text]));
ALTER TABLE public."usage_events" ADD CONSTRAINT "usage_events_pkey" PRIMARY KEY (id);
ALTER TABLE public."usage_events" ADD CONSTRAINT "usage_events_quantity_check" CHECK (quantity > 0);
ALTER TABLE public."usage_events" ADD CONSTRAINT "usage_events_source_check" CHECK (source = ANY (ARRAY['ui'::text, 'csv'::text, 'api'::text]));
ALTER TABLE public."user_idempotency_keys" ADD CONSTRAINT "user_idempotency_keys_pkey" PRIMARY KEY (id);
ALTER TABLE public."user_idempotency_keys" ADD CONSTRAINT "user_idempotency_keys_user_id_endpoint_idempotency_key_key" UNIQUE (user_id, endpoint, idempotency_key);
ALTER TABLE public."user_profiles" ADD CONSTRAINT "user_profiles_email_key" UNIQUE (email);
ALTER TABLE public."user_profiles" ADD CONSTRAINT "user_profiles_pkey" PRIMARY KEY (id);
ALTER TABLE public."user_profiles" ADD CONSTRAINT "user_profiles_user_id_unique" UNIQUE (user_id);
ALTER TABLE public."webhook_events" ADD CONSTRAINT "webhook_events_event_id_key" UNIQUE (event_id);
ALTER TABLE public."webhook_events" ADD CONSTRAINT "webhook_events_pkey" PRIMARY KEY (id);
ALTER TABLE public."zoho_contact_mapping" ADD CONSTRAINT "zoho_contact_mapping_company_id_key" UNIQUE (company_id);
ALTER TABLE public."zoho_contact_mapping" ADD CONSTRAINT "zoho_contact_mapping_pkey" PRIMARY KEY (id);
ALTER TABLE public."zoho_item_mapping" ADD CONSTRAINT "zoho_item_mapping_organization_id_item_type_key" UNIQUE (organization_id, item_type);
ALTER TABLE public."zoho_item_mapping" ADD CONSTRAINT "zoho_item_mapping_pkey" PRIMARY KEY (id);
ALTER TABLE public."zoho_oauth_tokens" ADD CONSTRAINT "zoho_oauth_tokens_organization_id_key" UNIQUE (organization_id);
ALTER TABLE public."zoho_oauth_tokens" ADD CONSTRAINT "zoho_oauth_tokens_pkey" PRIMARY KEY (id);
ALTER TABLE public."zoho_organization_config" ADD CONSTRAINT "zoho_organization_config_organization_id_key" UNIQUE (organization_id);
ALTER TABLE public."zoho_organization_config" ADD CONSTRAINT "zoho_organization_config_pkey" PRIMARY KEY (id);
CREATE INDEX add_ons_entitlement_mode_idx ON public.add_ons USING btree (entitlement_key, billing_mode) WHERE (is_active = true);
CREATE INDEX add_ons_kind_active_idx ON public.add_ons USING btree (addon_kind, is_active, display_order);
CREATE INDEX admin_idempotency_keys_correlation_idx ON public.admin_idempotency_keys USING btree (correlation_id);
CREATE INDEX admin_idempotency_keys_created_at_idx ON public.admin_idempotency_keys USING btree (created_at DESC);
CREATE UNIQUE INDEX admin_idempotency_keys_unique_key ON public.admin_idempotency_keys USING btree (admin_id, endpoint, idempotency_key);
CREATE INDEX admin_mutation_audit_events_admin_created_idx ON public.admin_mutation_audit_events USING btree (admin_id, created_at DESC);
CREATE INDEX admin_mutation_audit_events_correlation_idx ON public.admin_mutation_audit_events USING btree (correlation_id);
CREATE INDEX admin_mutation_audit_events_entity_idx ON public.admin_mutation_audit_events USING btree (entity_type, entity_id, created_at DESC);
CREATE INDEX admin_users_role_name_idx ON public.admin_users USING btree (role_name);
CREATE INDEX audit_logs_company_time ON public.audit_logs USING btree (company_id, created_at DESC);
CREATE INDEX audit_logs_correlation_id_idx ON public.audit_logs USING btree (correlation_id);
CREATE INDEX billing_invoices_company_created_idx ON public.billing_invoices USING btree (company_id, created_at DESC);
CREATE UNIQUE INDEX billing_invoices_provider_invoice_key ON public.billing_invoices USING btree (provider, provider_invoice_id) WHERE (provider_invoice_id IS NOT NULL);
CREATE INDEX checkout_sessions_owner_created_idx ON public.checkout_sessions USING btree (owner_user_id, created_at DESC);
CREATE INDEX checkout_sessions_status_expiry_idx ON public.checkout_sessions USING btree (status, expires_at);
CREATE INDEX companies_deleted_at_idx ON public.companies USING btree (deleted_at);
CREATE INDEX company_addon_subscriptions_addon_idx ON public.company_addon_subscriptions USING btree (addon_id, status);
CREATE UNIQUE INDEX company_addon_subscriptions_checkout_unique ON public.company_addon_subscriptions USING btree (company_id, addon_id, checkout_session_id) WHERE (checkout_session_id IS NOT NULL);
CREATE UNIQUE INDEX company_addon_subscriptions_company_addon_quote_key ON public.company_addon_subscriptions USING btree (company_id, addon_id, source_quote_id) WHERE (source_quote_id IS NOT NULL);
CREATE INDEX company_addon_subscriptions_company_status_idx ON public.company_addon_subscriptions USING btree (company_id, status, created_at DESC);
CREATE UNIQUE INDEX company_addon_subscriptions_legacy_id_key ON public.company_addon_subscriptions USING btree (legacy_company_add_on_id) WHERE (legacy_company_add_on_id IS NOT NULL);
CREATE INDEX company_addon_topups_company_status_idx ON public.company_addon_topups USING btree (company_id, status, created_at DESC);
CREATE UNIQUE INDEX company_addon_topups_provider_payment_key ON public.company_addon_topups USING btree (provider, provider_payment_id) WHERE (provider_payment_id IS NOT NULL);
CREATE INDEX company_subscriptions_company_status_idx ON public.company_subscriptions USING btree (company_id, status, updated_at DESC);
CREATE UNIQUE INDEX company_subscriptions_one_active_paid_idx ON public.company_subscriptions USING btree (company_id) WHERE (lower(COALESCE(status, ''::text)) = ANY (ARRAY['active'::text, 'authenticated'::text, 'pending'::text, 'paused'::text, 'past_due'::text]));
CREATE INDEX company_subscriptions_plan_template_id_idx ON public.company_subscriptions USING btree (plan_template_id);
CREATE INDEX company_subscriptions_razorpay_subscription_id_idx ON public.company_subscriptions USING btree (razorpay_subscription_id) WHERE (razorpay_subscription_id IS NOT NULL);
CREATE INDEX coupon_redemptions_coupon_company_idx ON public.coupon_redemptions USING btree (coupon_id, company_id, created_at DESC);
CREATE UNIQUE INDEX coupon_redemptions_quote_id_key ON public.coupon_redemptions USING btree (quote_id) WHERE (quote_id IS NOT NULL);
CREATE INDEX coupons_active_validity_idx ON public.coupons USING btree (active, valid_from, valid_until);
CREATE UNIQUE INDEX coupons_code_unique_idx ON public.coupons USING btree (upper(code));
CREATE INDEX coupons_usage_idx ON public.coupons USING btree (usage_limit, used_count);
CREATE INDEX demo_requests_created_at_idx ON public.demo_requests USING btree (created_at DESC);
CREATE INDEX demo_requests_email_idx ON public.demo_requests USING btree (email);
CREATE INDEX demo_requests_source_idx ON public.demo_requests USING btree (source, created_at DESC);
CREATE INDEX discounts_scope_active_idx ON public.discounts USING btree (scope, is_active, valid_from, valid_to);
CREATE INDEX erp_import_sessions_company_created_idx ON public.erp_import_sessions USING btree (company_id, created_at DESC);
CREATE UNIQUE INDEX erp_import_sessions_company_type_key ON public.erp_import_sessions USING btree (company_id, import_type, idempotency_key);
CREATE INDEX erp_import_sessions_status_idx ON public.erp_import_sessions USING btree (status, updated_at DESC);
CREATE INDEX handset_tokens_disabled_idx ON public.handset_tokens USING btree (disabled);
CREATE INDEX handset_tokens_used_idx ON public.handset_tokens USING btree (used);
CREATE INDEX idx_ack_logs_ack_at ON public.ack_logs USING btree (ack_at DESC);
CREATE INDEX idx_ack_logs_company_id ON public.ack_logs USING btree (company_id);
CREATE INDEX idx_ack_logs_request_id ON public.ack_logs USING btree (company_id, request_id) WHERE (request_id IS NOT NULL);
CREATE INDEX idx_ack_logs_user_id ON public.ack_logs USING btree (user_id) WHERE (user_id IS NOT NULL);
CREATE INDEX idx_add_ons_active ON public.add_ons USING btree (is_active, display_order);
CREATE INDEX idx_addon_carts_company_id ON public.addon_carts USING btree (company_id);
CREATE INDEX idx_addon_carts_order_id ON public.addon_carts USING btree (order_id);
CREATE INDEX idx_addon_carts_status ON public.addon_carts USING btree (status);
CREATE INDEX idx_audit_logs_action ON public.audit_logs USING btree (action);
CREATE INDEX idx_audit_logs_actor ON public.audit_logs USING btree (actor);
CREATE INDEX idx_audit_logs_archive_action ON public.audit_logs_archive USING btree (action);
CREATE INDEX idx_audit_logs_archive_actor ON public.audit_logs_archive USING btree (actor);
CREATE INDEX idx_audit_logs_archive_archived_at ON public.audit_logs_archive USING btree (archived_at DESC);
CREATE INDEX idx_audit_logs_archive_company_id ON public.audit_logs_archive USING btree (company_id);
CREATE INDEX idx_audit_logs_archive_created_at ON public.audit_logs_archive USING btree (created_at DESC);
CREATE INDEX idx_audit_logs_archive_performed_by ON public.audit_logs_archive USING btree (performed_by);
CREATE INDEX idx_audit_logs_company_action ON public.audit_logs USING btree (company_id, action);
CREATE INDEX idx_audit_logs_company_id ON public.audit_logs USING btree (company_id);
CREATE INDEX idx_audit_logs_created_at ON public.audit_logs USING btree (created_at DESC);
CREATE INDEX idx_audit_logs_status ON public.audit_logs USING btree (status);
CREATE UNIQUE INDEX idx_billing_events_provider_event_id_unique ON public.billing_events USING btree (provider, event_id);
CREATE INDEX idx_billing_events_status_received ON public.billing_events USING btree (process_status, received_at DESC);
CREATE INDEX idx_billing_invoices_provider_invoice_id ON public.billing_invoices USING btree (provider_invoice_id);
CREATE INDEX idx_billing_usage_company_id ON public.billing_usage USING btree (company_id);
CREATE INDEX idx_billing_usage_period ON public.billing_usage USING btree (billing_period_start, billing_period_end);
CREATE INDEX idx_billing_usage_plan ON public.billing_usage USING btree (plan);
CREATE INDEX idx_boxes_carton_id ON public.boxes USING btree (carton_id);
CREATE INDEX idx_boxes_carton ON public.boxes USING btree (carton_id);
CREATE INDEX idx_boxes_company_id ON public.boxes USING btree (company_id);
CREATE INDEX idx_boxes_generation_batch_id ON public.boxes USING btree (generation_batch_id);
CREATE INDEX idx_boxes_pallet_id ON public.boxes USING btree (pallet_id);
CREATE INDEX idx_boxes_parent_sscc ON public.boxes USING btree (parent_sscc) WHERE (parent_sscc IS NOT NULL);
CREATE INDEX idx_boxes_sku_id ON public.boxes USING btree (sku_id) WHERE (sku_id IS NOT NULL);
CREATE INDEX idx_boxes_sscc_level ON public.boxes USING btree (sscc_level) WHERE (sscc_level IS NOT NULL);
CREATE INDEX idx_boxes_sscc ON public.boxes USING btree (sscc) WHERE (sscc IS NOT NULL);
CREATE INDEX idx_boxes_unit_sku_master_id ON public.boxes USING btree (unit_sku_master_id);
CREATE INDEX idx_cartons_company_id ON public.cartons USING btree (company_id);
CREATE INDEX idx_cartons_generation_batch_id ON public.cartons USING btree (generation_batch_id);
CREATE INDEX idx_cartons_pallet_id ON public.cartons USING btree (pallet_id);
CREATE INDEX idx_cartons_pallet ON public.cartons USING btree (pallet_id);
CREATE INDEX idx_cartons_parent_sscc ON public.cartons USING btree (parent_sscc) WHERE (parent_sscc IS NOT NULL);
CREATE INDEX idx_cartons_sscc_level ON public.cartons USING btree (sscc_level) WHERE (sscc_level IS NOT NULL);
CREATE INDEX idx_cartons_sscc ON public.cartons USING btree (sscc) WHERE (sscc IS NOT NULL);
CREATE INDEX idx_cartons_unit_sku_master_id ON public.cartons USING btree (unit_sku_master_id);
CREATE INDEX idx_code_generation_batches_company_batch_created_at ON public.code_generation_batches USING btree (company_id, product_batch_snapshot, created_at DESC);
CREATE INDEX idx_code_generation_batches_company_created_at ON public.code_generation_batches USING btree (company_id, created_at DESC);
CREATE INDEX idx_code_generation_batches_company_family_created_at ON public.code_generation_batches USING btree (company_id, generation_family, created_at DESC);
CREATE INDEX idx_code_generation_batches_company_gtin_created_at ON public.code_generation_batches USING btree (company_id, gtin_snapshot, created_at DESC);
CREATE UNIQUE INDEX idx_code_generation_batches_company_request_id_unique ON public.code_generation_batches USING btree (company_id, request_id) WHERE (request_id IS NOT NULL);
CREATE INDEX idx_code_generation_batches_company_sku_created_at ON public.code_generation_batches USING btree (company_id, sku_code_snapshot, created_at DESC);
CREATE INDEX idx_code_generation_batches_company_status_created_at ON public.code_generation_batches USING btree (company_id, status, created_at DESC);
CREATE INDEX idx_code_generation_batches_request_id ON public.code_generation_batches USING btree (request_id) WHERE (request_id IS NOT NULL);
CREATE INDEX idx_codes_gtin_serial ON public.codes USING btree (gtin, serial);
CREATE INDEX idx_codes_lookup ON public.codes USING btree (gtin, serial);
CREATE UNIQUE INDEX idx_codes_serial_unique ON public.codes USING btree (serial);
CREATE INDEX idx_codes_status ON public.codes USING btree (status);
CREATE UNIQUE INDEX idx_companies_name_unique ON public.companies USING btree (lower(TRIM(BOTH FROM company_name)));
CREATE INDEX idx_companies_pan ON public.companies USING btree (pan) WHERE (pan IS NOT NULL);
CREATE INDEX idx_companies_quota_rollover ON public.companies USING btree (last_quota_rollover_at) WHERE (last_quota_rollover_at IS NOT NULL);
CREATE INDEX idx_companies_user_id ON public.companies USING btree (user_id);
CREATE INDEX idx_company_handsets_company_id ON public.company_handsets USING btree (company_id);
CREATE INDEX idx_company_seats_company_id ON public.company_seats USING btree (company_id);
CREATE UNIQUE INDEX idx_company_subscriptions_provider_subscription_id_unique ON public.company_subscriptions USING btree (provider_subscription_id) WHERE (provider_subscription_id IS NOT NULL);
CREATE INDEX idx_company_subscriptions_status_period_end ON public.company_subscriptions USING btree (status, current_period_end);
CREATE INDEX idx_distributed_rate_limits_updated_at ON public.distributed_rate_limits USING btree (updated_at DESC);
CREATE INDEX idx_entitlement_operation_log_req ON public.entitlement_operation_log USING btree (company_id, operation, request_id);
CREATE INDEX idx_handset_activation_tokens_company_id ON public.handset_activation_tokens USING btree (company_id);
CREATE INDEX idx_handset_activation_tokens_expires_at ON public.handset_activation_tokens USING btree (expires_at);
CREATE INDEX idx_handset_activation_tokens_hash ON public.handset_activation_tokens USING btree (token_hash);
CREATE INDEX idx_handset_logs_company_created ON public.handset_logs USING btree (company_id, created_at DESC);
CREATE INDEX idx_handset_logs_handset_created ON public.handset_logs USING btree (handset_id, created_at DESC);
CREATE UNIQUE INDEX idx_handsets_company_device_unique ON public.handsets USING btree (company_id, device_id) WHERE (device_id IS NOT NULL);
CREATE INDEX idx_handsets_company_status ON public.handsets USING btree (company_id, status);
CREATE INDEX idx_hierarchy_child ON public.packaging_hierarchy USING btree (child_code);
CREATE INDEX idx_hierarchy_parent ON public.packaging_hierarchy USING btree (parent_code);
CREATE INDEX idx_labels_units_box_id ON public.labels_units USING btree (box_id);
CREATE INDEX idx_labels_units_company_gtin_batch ON public.labels_units USING btree (company_id, gtin, batch);
CREATE INDEX idx_labels_units_company_gtin_serial ON public.labels_units USING btree (company_id, gtin, serial);
CREATE UNIQUE INDEX idx_labels_units_company_gtin_unique ON public.labels_units USING btree (company_id, gtin);
CREATE INDEX idx_labels_units_company_id ON public.labels_units USING btree (company_id);
CREATE INDEX idx_labels_units_company_serial ON public.labels_units USING btree (company_id, serial);
CREATE INDEX idx_labels_units_created_at ON public.labels_units USING btree (created_at DESC);
CREATE INDEX idx_labels_units_generation_batch_id ON public.labels_units USING btree (generation_batch_id);
CREATE INDEX idx_labels_units_sku_id ON public.labels_units USING btree (sku_id);
CREATE INDEX idx_labels_units_unit_sku_master_id ON public.labels_units USING btree (unit_sku_master_id);
CREATE INDEX idx_operation_metrics_last_execution ON public.operation_metrics USING btree (last_execution_at);
CREATE INDEX idx_operation_metrics_operation ON public.operation_metrics USING btree (operation);
CREATE INDEX idx_operation_metrics_period ON public.operation_metrics USING btree (period_start, period_end);
CREATE INDEX idx_otp_email ON public.otp_verifications USING btree (email);
CREATE INDEX idx_otp_expires_at ON public.otp_verifications USING btree (expires_at);
CREATE INDEX idx_otp_verified ON public.otp_verifications USING btree (verified);
CREATE INDEX idx_pallets_code ON public.pallets USING btree (code) WHERE (code IS NOT NULL);
CREATE INDEX idx_pallets_company_id ON public.pallets USING btree (company_id);
CREATE INDEX idx_pallets_company ON public.pallets USING btree (company_id);
CREATE INDEX idx_pallets_generation_batch_id ON public.pallets USING btree (generation_batch_id);
CREATE INDEX idx_pallets_parent_sscc ON public.pallets USING btree (parent_sscc) WHERE (parent_sscc IS NOT NULL);
CREATE INDEX idx_pallets_sku_id ON public.pallets USING btree (sku_id);
CREATE INDEX idx_pallets_sscc_level ON public.pallets USING btree (sscc_level) WHERE (sscc_level IS NOT NULL);
CREATE INDEX idx_pallets_sscc ON public.pallets USING btree (sscc);
CREATE INDEX idx_pallets_unit_sku_master_id ON public.pallets USING btree (unit_sku_master_id);
CREATE INDEX idx_plan_items_plan ON public.plan_items USING btree (plan_id, display_order);
CREATE INDEX idx_plants_company_id ON public.plants USING btree (company_id);
CREATE INDEX idx_plants_company_status ON public.plants USING btree (company_id, status);
CREATE INDEX idx_product_batches_generated ON public.product_batches USING btree (generated_at DESC);
CREATE INDEX idx_product_batches_user_id ON public.product_batches USING btree (user_id);
CREATE INDEX idx_quotes_company_user_status ON public.quotes USING btree (company_id, user_id, status, expires_at DESC);
CREATE INDEX idx_razorpay_orders_order_id ON public.razorpay_orders USING btree (order_id);
CREATE INDEX idx_razorpay_orders_purpose ON public.razorpay_orders USING btree (purpose);
CREATE INDEX idx_razorpay_orders_status ON public.razorpay_orders USING btree (status);
CREATE INDEX idx_route_metrics_last_request ON public.route_metrics USING btree (last_request_at);
CREATE INDEX idx_route_metrics_period ON public.route_metrics USING btree (period_start, period_end);
CREATE INDEX idx_route_metrics_route_method ON public.route_metrics USING btree (route, method);
CREATE INDEX idx_scan_logs_code_id ON public.scan_logs USING btree (code_id);
CREATE INDEX idx_scan_logs_company_endpoint_scanned_at ON public.scan_logs USING btree (company_id, endpoint, scanned_at DESC);
CREATE INDEX idx_scan_logs_company_id ON public.scan_logs USING btree (company_id);
CREATE INDEX idx_scan_logs_company_status_scanned_at ON public.scan_logs USING btree (company_id, status, scanned_at DESC);
CREATE INDEX idx_scan_logs_parsed_gin ON public.scan_logs USING gin (parsed);
CREATE INDEX idx_scan_logs_parsed_jsonb ON public.scan_logs USING gin (parsed jsonb_path_ops);
CREATE INDEX idx_scan_logs_scanned_at ON public.scan_logs USING btree (scanned_at);
CREATE INDEX idx_scanner_request_idempotency_created_at ON public.scanner_request_idempotency USING btree (created_at DESC);
CREATE INDEX idx_scanner_serial_registry_company_last ON public.scanner_serial_registry USING btree (company_id, last_scanned_at DESC);
CREATE INDEX idx_seats_active ON public.seats USING btree (active);
CREATE UNIQUE INDEX idx_seats_company_email_unique ON public.seats USING btree (company_id, email) WHERE (status = ANY (ARRAY['active'::text, 'pending'::text]));
CREATE INDEX idx_seats_company_id ON public.seats USING btree (company_id);
CREATE INDEX idx_seats_email ON public.seats USING btree (email);
CREATE INDEX idx_seats_normalized_email ON public.seats USING btree (normalized_email);
CREATE INDEX idx_seats_status ON public.seats USING btree (status);
CREATE INDEX idx_seats_user_id ON public.seats USING btree (user_id);
CREATE UNIQUE INDEX idx_skus_company_id_gtin_unique ON public.skus USING btree (company_id, gtin) WHERE (gtin IS NOT NULL);
CREATE INDEX idx_strips_map_box ON public.strips_map USING btree (box_id);
CREATE INDEX idx_strips_map_stripcode ON public.strips_map USING btree (strip_code);
CREATE INDEX idx_subscription_quota_periods_company ON public.subscription_quota_periods USING btree (company_id, period_start DESC);
CREATE UNIQUE INDEX idx_unique_active_plant_name_per_company ON public.plants USING btree (company_id, name) WHERE (status = 'active'::text);
CREATE UNIQUE INDEX idx_unit_sku_master_active_business_key ON public.unit_sku_master USING btree (company_id, lower(btrim(sku_code)), lower(btrim(batch)), expiry, COALESCE(mfd, '0001-01-01'::date), COALESCE(mrp, (- (1)::numeric))) WHERE (deleted_at IS NULL);
CREATE INDEX idx_unit_sku_master_company_active_gtin ON public.unit_sku_master USING btree (company_id, gtin) WHERE ((deleted_at IS NULL) AND (gtin IS NOT NULL) AND (btrim(gtin) <> ''::text));
CREATE INDEX idx_unit_sku_master_company_active ON public.unit_sku_master USING btree (company_id, created_at DESC) WHERE (deleted_at IS NULL);
CREATE INDEX idx_unit_sku_master_company_id ON public.unit_sku_master USING btree (company_id);
CREATE INDEX idx_unit_sku_master_company_sku_code ON public.unit_sku_master USING btree (company_id, sku_code) WHERE (deleted_at IS NULL);
CREATE INDEX idx_units_box_id ON public.labels_units USING btree (box_id);
CREATE INDEX idx_units_serial ON public.labels_units USING btree (serial);
CREATE INDEX idx_usage_counters_company ON public.usage_counters USING btree (company_id, period_start);
CREATE INDEX idx_usage_counters_metric ON public.usage_counters USING btree (metric_type, period_start);
CREATE INDEX idx_usage_counters_period ON public.usage_counters USING btree (period_start, period_end);
CREATE INDEX idx_usage_events_company_metric_created_at_desc ON public.usage_events USING btree (company_id, metric_type, created_at DESC);
CREATE UNIQUE INDEX idx_usage_events_company_metric_request_id_unique ON public.usage_events USING btree (company_id, metric_type, request_id) WHERE (request_id IS NOT NULL);
CREATE INDEX idx_usage_events_company ON public.usage_events USING btree (company_id, created_at);
CREATE INDEX idx_usage_events_created ON public.usage_events USING btree (created_at);
CREATE INDEX idx_usage_events_metric ON public.usage_events USING btree (metric_type, created_at);
CREATE INDEX idx_user_profiles_user_id ON public.user_profiles USING btree (id);
CREATE INDEX idx_webhook_events_event_type ON public.webhook_events USING btree (event_type);
CREATE INDEX idx_zoho_contact_mapping_company_id ON public.zoho_contact_mapping USING btree (company_id);
CREATE INDEX idx_zoho_contact_mapping_zoho_id ON public.zoho_contact_mapping USING btree (zoho_contact_id);
CREATE INDEX idx_zoho_item_mapping_org_id ON public.zoho_item_mapping USING btree (organization_id);
CREATE INDEX idx_zoho_item_mapping_type ON public.zoho_item_mapping USING btree (item_type);
CREATE INDEX idx_zoho_oauth_tokens_org_id ON public.zoho_oauth_tokens USING btree (organization_id);
CREATE INDEX idx_zoho_org_config_org_id ON public.zoho_organization_config USING btree (organization_id);
CREATE UNIQUE INDEX integrations_company_unique ON public.integrations USING btree (company_id);
CREATE INDEX payment_events_company_created_idx ON public.payment_events USING btree (company_id, created_at DESC);
CREATE INDEX payment_events_status_created_idx ON public.payment_events USING btree (processing_status, created_at DESC);
CREATE UNIQUE INDEX payment_intents_correlation_id_key ON public.payment_intents USING btree (correlation_id);
CREATE UNIQUE INDEX payment_intents_provider_subscription_id_key ON public.payment_intents USING btree (provider_subscription_id) WHERE (provider_subscription_id IS NOT NULL);
CREATE UNIQUE INDEX plants_company_normalized_name_key ON public.plants USING btree (company_id, normalized_name);
CREATE UNIQUE INDEX seat_invitations_company_email_unique ON public.seat_invitations USING btree (company_id, email);
CREATE INDEX seat_invitations_company_idx ON public.seat_invitations USING btree (company_id);
CREATE INDEX seat_invitations_company_status_idx ON public.seat_invitations USING btree (company_id, status, expires_at DESC);
CREATE INDEX seat_invitations_seat_id_idx ON public.seat_invitations USING btree (seat_id);
CREATE INDEX seat_invitations_token_hash_idx ON public.seat_invitations USING btree (token_hash);
CREATE UNIQUE INDEX seat_invitations_token_hash_key ON public.seat_invitations USING btree (token_hash);
CREATE INDEX seat_plant_assignments_company_idx ON public.seat_plant_assignments USING btree (company_id, seat_id);
CREATE INDEX seat_plant_assignments_plant_idx ON public.seat_plant_assignments USING btree (company_id, plant_id);
CREATE UNIQUE INDEX seat_plant_assignments_unique_active ON public.seat_plant_assignments USING btree (seat_id, plant_id) WHERE (status = 'active'::text);
CREATE INDEX skus_company_active_idx ON public.skus USING btree (company_id) WHERE (deleted_at IS NULL);
CREATE INDEX skus_company_id_idx ON public.skus USING btree (company_id);
CREATE UNIQUE INDEX subscription_plan_templates_razorpay_plan_id_key ON public.subscription_plan_templates USING btree (razorpay_plan_id);
CREATE UNIQUE INDEX uniq_billing_invoices_company_reference ON public.billing_invoices USING btree (company_id, reference) WHERE (reference IS NOT NULL);
CREATE UNIQUE INDEX uniq_billing_invoices_provider_invoice ON public.billing_invoices USING btree (provider, provider_invoice_id) WHERE ((provider IS NOT NULL) AND (provider_invoice_id IS NOT NULL));
CREATE UNIQUE INDEX uniq_billing_usage_company_period_start ON public.billing_usage USING btree (company_id, billing_period_start);
CREATE UNIQUE INDEX unique_sscc_per_company ON public.pallets USING btree (company_id, sscc);
CREATE UNIQUE INDEX unique_unit_serial_per_company ON public.labels_units USING btree (company_id, serial);
CREATE UNIQUE INDEX uq_payment_intents_quote_id ON public.payment_intents USING btree (quote_id);
CREATE UNIQUE INDEX uq_quota_allocations_company_quote_type_resource_full ON public.quota_allocations USING btree (company_id, source_quote_id, quota_type, resource);
CREATE UNIQUE INDEX uq_quota_allocations_period_resource ON public.quota_allocations USING btree (company_id, allocation_key, resource) WHERE (allocation_key IS NOT NULL);
CREATE UNIQUE INDEX uq_quota_allocations_source_quote_resource ON public.quota_allocations USING btree (company_id, source_quote_id, quota_type, resource) WHERE (source_quote_id IS NOT NULL);
CREATE UNIQUE INDEX uq_scan_logs_company_endpoint_idempotency ON public.scan_logs USING btree (company_id, endpoint, idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX user_idempotency_keys_user_endpoint_created_idx ON public.user_idempotency_keys USING btree (user_id, endpoint, created_at DESC);
ALTER TABLE public."ack_logs" ADD CONSTRAINT "ack_logs_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."ack_logs" ADD CONSTRAINT "ack_logs_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public."admin_idempotency_keys" ADD CONSTRAINT "admin_idempotency_keys_admin_id_fkey" FOREIGN KEY (admin_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public."admin_mutation_audit_events" ADD CONSTRAINT "admin_mutation_audit_events_admin_id_fkey" FOREIGN KEY (admin_id) REFERENCES auth.users(id) ON DELETE RESTRICT;
ALTER TABLE public."admin_users" ADD CONSTRAINT "admin_users_role_name_fk" FOREIGN KEY (role_name) REFERENCES admin_roles(role_name);
ALTER TABLE public."audit_logs_archive" ADD CONSTRAINT "audit_logs_archive_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE public."audit_logs_archive" ADD CONSTRAINT "audit_logs_archive_performed_by_fkey" FOREIGN KEY (performed_by) REFERENCES auth.users(id);
ALTER TABLE public."audit_logs" ADD CONSTRAINT "audit_logs_performed_by_fkey" FOREIGN KEY (performed_by) REFERENCES auth.users(id);
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_checkout_session_id_fkey" FOREIGN KEY (checkout_session_id) REFERENCES checkout_sessions(id);
ALTER TABLE public."billing_invoices" ADD CONSTRAINT "billing_invoices_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."billing_usage" ADD CONSTRAINT "billing_usage_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_carton_id_fkey" FOREIGN KEY (carton_id) REFERENCES cartons(id) ON DELETE SET NULL;
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_generation_batch_id_fkey" FOREIGN KEY (generation_batch_id) REFERENCES code_generation_batches(id) ON DELETE SET NULL;
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_pallet_id_fkey" FOREIGN KEY (pallet_id) REFERENCES pallets(id) ON DELETE SET NULL;
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_sku_id_fkey" FOREIGN KEY (sku_id) REFERENCES skus(id) ON DELETE SET NULL;
ALTER TABLE public."boxes" ADD CONSTRAINT "boxes_unit_sku_master_id_fkey" FOREIGN KEY (unit_sku_master_id) REFERENCES unit_sku_master(id) ON DELETE SET NULL;
ALTER TABLE public."cartons" ADD CONSTRAINT "cartons_generation_batch_id_fkey" FOREIGN KEY (generation_batch_id) REFERENCES code_generation_batches(id) ON DELETE SET NULL;
ALTER TABLE public."cartons" ADD CONSTRAINT "cartons_pallet_id_fkey" FOREIGN KEY (pallet_id) REFERENCES pallets(id) ON DELETE SET NULL;
ALTER TABLE public."cartons" ADD CONSTRAINT "cartons_unit_sku_master_id_fkey" FOREIGN KEY (unit_sku_master_id) REFERENCES unit_sku_master(id) ON DELETE SET NULL;
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_coupon_id_fkey" FOREIGN KEY (coupon_id) REFERENCES discounts(id);
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_owner_user_id_fkey" FOREIGN KEY (owner_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_selected_plan_template_id_fkey" FOREIGN KEY (selected_plan_template_id) REFERENCES subscription_plan_templates(id);
ALTER TABLE public."checkout_sessions" ADD CONSTRAINT "checkout_sessions_selected_plan_version_id_fkey" FOREIGN KEY (selected_plan_version_id) REFERENCES subscription_plan_versions(id);
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_sku_id_fkey" FOREIGN KEY (sku_id) REFERENCES skus(id) ON DELETE SET NULL;
ALTER TABLE public."code_generation_batches" ADD CONSTRAINT "code_generation_batches_unit_sku_master_id_fkey" FOREIGN KEY (unit_sku_master_id) REFERENCES unit_sku_master(id) ON DELETE SET NULL;
ALTER TABLE public."codes" ADD CONSTRAINT "codes_printer_ref_fkey" FOREIGN KEY (printer_ref) REFERENCES printers(id) ON DELETE SET NULL;
ALTER TABLE public."companies" ADD CONSTRAINT "companies_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id);
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_addon_id_fkey" FOREIGN KEY (addon_id) REFERENCES add_ons(id);
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."company_addon_subscriptions" ADD CONSTRAINT "company_addon_subscriptions_source_quote_id_fkey" FOREIGN KEY (source_quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_addon_id_fkey" FOREIGN KEY (addon_id) REFERENCES add_ons(id);
ALTER TABLE public."company_addon_topups" ADD CONSTRAINT "company_addon_topups_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."company_subscriptions" ADD CONSTRAINT "company_subscriptions_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."company_subscriptions" ADD CONSTRAINT "company_subscriptions_plan_template_id_fkey" FOREIGN KEY (plan_template_id) REFERENCES subscription_plan_templates(id);
ALTER TABLE public."company_subscriptions" ADD CONSTRAINT "company_subscriptions_plan_version_id_fkey" FOREIGN KEY (plan_version_id) REFERENCES subscription_plan_versions(id);
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE CASCADE;
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_invoice_id_fkey" FOREIGN KEY (invoice_id) REFERENCES billing_invoices(id) ON DELETE SET NULL;
ALTER TABLE public."coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_quote_id_fkey" FOREIGN KEY (quote_id) REFERENCES quotes(id) ON DELETE SET NULL;
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_actor_fkey" FOREIGN KEY (actor) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public."erp_import_sessions" ADD CONSTRAINT "erp_import_sessions_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."labels_units" ADD CONSTRAINT "fk_labels_units_company" FOREIGN KEY (company_id) REFERENCES companies(id);
ALTER TABLE public."labels_units" ADD CONSTRAINT "fk_labels_units_sku" FOREIGN KEY (sku_id) REFERENCES skus(id);
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "fk_packaging_company" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."packaging_rules" ADD CONSTRAINT "fk_packaging_sku" FOREIGN KEY (sku_id) REFERENCES skus(id) ON DELETE CASCADE;
ALTER TABLE public."handsets" ADD CONSTRAINT "fk_token" FOREIGN KEY (token_id) REFERENCES handset_tokens(id) ON DELETE SET NULL;
ALTER TABLE public."generated_labels" ADD CONSTRAINT "generated_labels_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id);
ALTER TABLE public."generated_labels" ADD CONSTRAINT "generated_labels_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id);
ALTER TABLE public."handset_activation_tokens" ADD CONSTRAINT "handset_activation_tokens_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."handset_logs" ADD CONSTRAINT "handset_logs_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."handset_logs" ADD CONSTRAINT "handset_logs_handset_id_fkey" FOREIGN KEY (handset_id) REFERENCES handsets(id) ON DELETE SET NULL;
ALTER TABLE public."handsets" ADD CONSTRAINT "handsets_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_box_id_fkey" FOREIGN KEY (box_id) REFERENCES boxes(id) ON DELETE SET NULL;
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_generation_batch_id_fkey" FOREIGN KEY (generation_batch_id) REFERENCES code_generation_batches(id) ON DELETE SET NULL;
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_sku_id_fkey" FOREIGN KEY (sku_id) REFERENCES skus(id);
ALTER TABLE public."labels_units" ADD CONSTRAINT "labels_units_unit_sku_master_id_fkey" FOREIGN KEY (unit_sku_master_id) REFERENCES unit_sku_master(id) ON DELETE SET NULL;
ALTER TABLE public."notification_delivery_logs" ADD CONSTRAINT "notification_delivery_logs_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE public."pallets" ADD CONSTRAINT "pallets_generation_batch_id_fkey" FOREIGN KEY (generation_batch_id) REFERENCES code_generation_batches(id) ON DELETE SET NULL;
ALTER TABLE public."pallets" ADD CONSTRAINT "pallets_unit_sku_master_id_fkey" FOREIGN KEY (unit_sku_master_id) REFERENCES unit_sku_master(id) ON DELETE SET NULL;
ALTER TABLE public."payment_events" ADD CONSTRAINT "payment_events_checkout_session_id_fkey" FOREIGN KEY (checkout_session_id) REFERENCES checkout_sessions(id) ON DELETE SET NULL;
ALTER TABLE public."payment_events" ADD CONSTRAINT "payment_events_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE SET NULL;
ALTER TABLE public."payment_intents" ADD CONSTRAINT "payment_intents_quote_id_fkey" FOREIGN KEY (quote_id) REFERENCES quotes(id);
ALTER TABLE public."plants" ADD CONSTRAINT "plants_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."product_batches" ADD CONSTRAINT "product_batches_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id);
ALTER TABLE public."quota_allocations" ADD CONSTRAINT "quota_allocations_subscription_id_fkey" FOREIGN KEY (subscription_id) REFERENCES company_subscriptions(id) ON DELETE CASCADE;
ALTER TABLE public."quotes" ADD CONSTRAINT "quotes_coupon_id_fkey" FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE SET NULL;
ALTER TABLE public."scan_logs" ADD CONSTRAINT "scan_logs_code_id_fkey" FOREIGN KEY (code_id) REFERENCES codes(id) ON DELETE SET NULL;
ALTER TABLE public."scan_logs" ADD CONSTRAINT "scan_logs_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."scan_logs" ADD CONSTRAINT "scan_logs_handset_id_fkey" FOREIGN KEY (handset_id) REFERENCES handsets(id) ON DELETE SET NULL NOT VALID;
ALTER TABLE public."scan_logs" ADD CONSTRAINT "scan_logs_scanner_printer_id_fkey" FOREIGN KEY (scanner_printer_id) REFERENCES printers(id) ON DELETE SET NULL;
ALTER TABLE public."scanner_serial_registry" ADD CONSTRAINT "scanner_serial_registry_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."seat_invitations" ADD CONSTRAINT "seat_invitations_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."seat_plant_assignments" ADD CONSTRAINT "seat_plant_assignments_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."seat_plant_assignments" ADD CONSTRAINT "seat_plant_assignments_plant_id_fkey" FOREIGN KEY (plant_id) REFERENCES plants(id) ON DELETE CASCADE;
ALTER TABLE public."seats" ADD CONSTRAINT "seats_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."seats" ADD CONSTRAINT "seats_user_id_fk" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public."strips_map" ADD CONSTRAINT "strips_map_box_id_fkey" FOREIGN KEY (box_id) REFERENCES boxes(id) ON DELETE SET NULL;
ALTER TABLE public."strips_map" ADD CONSTRAINT "strips_map_carton_id_fkey" FOREIGN KEY (carton_id) REFERENCES cartons(id) ON DELETE SET NULL;
ALTER TABLE public."strips_map" ADD CONSTRAINT "strips_map_pallet_id_fkey" FOREIGN KEY (pallet_id) REFERENCES pallets(id) ON DELETE SET NULL;
ALTER TABLE public."subscription_plan_versions" ADD CONSTRAINT "subscription_plan_versions_template_id_fkey" FOREIGN KEY (template_id) REFERENCES subscription_plan_templates(id) ON DELETE CASCADE;
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_plan_version_id_fkey" FOREIGN KEY (plan_version_id) REFERENCES subscription_plan_versions(id) ON DELETE SET NULL;
ALTER TABLE public."subscription_quota_periods" ADD CONSTRAINT "subscription_quota_periods_subscription_id_fkey" FOREIGN KEY (subscription_id) REFERENCES company_subscriptions(id) ON DELETE CASCADE;
ALTER TABLE public."support_requests" ADD CONSTRAINT "support_requests_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id);
ALTER TABLE public."unit_sku_master" ADD CONSTRAINT "unit_sku_master_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."usage_counters" ADD CONSTRAINT "usage_counters_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."usage_events" ADD CONSTRAINT "usage_events_company_id_fkey" FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE;
ALTER TABLE public."user_idempotency_keys" ADD CONSTRAINT "user_idempotency_keys_user_id_fkey" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
ALTER TABLE public."user_profiles" ADD CONSTRAINT "user_profiles_user_id_fk" FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
