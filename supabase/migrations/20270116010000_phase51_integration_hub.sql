BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.integration_providers (
  provider_key text PRIMARY KEY CHECK (provider_key ~ '^[a-z0-9_-]{2,64}$'),
  category text NOT NULL CHECK (category IN ('erp','wms','mes','pos','3pl','regulatory')),
  display_name text NOT NULL,
  auth_strategies jsonb NOT NULL DEFAULT '[]'::jsonb,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  adapter_version text NOT NULL,
  connection_mode text NOT NULL DEFAULT 'configuration_only'
    CHECK (connection_mode IN ('configuration_only','file_exchange','verified_api')),
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.integration_providers
  (provider_key, category, display_name, auth_strategies, capabilities, adapter_version, connection_mode)
VALUES
  ('sap_s4hana','erp','SAP S/4HANA','["oauth2","client_credentials","certificate"]','["products","batches","production_orders","inventory","shipments","receipts"]','phase51-1.0.0','configuration_only'),
  ('sap_business_one','erp','SAP Business One','["oauth2","api_key"]','["products","batches","production_orders","inventory","shipments","receipts"]','phase51-1.0.0','configuration_only'),
  ('zoho_books','erp','Zoho Books','["oauth2"]','["products","orders","shipments","inventory"]','phase51-1.0.0','configuration_only'),
  ('zoho_inventory','erp','Zoho Inventory','["oauth2"]','["products","batches","orders","shipments","inventory"]','phase51-1.0.0','configuration_only'),
  ('oracle_erp','erp','Oracle ERP','["oauth2","client_credentials"]','["products","orders","inventory","shipments"]','phase51-1.0.0','configuration_only'),
  ('microsoft_dynamics_365','erp','Microsoft Dynamics 365','["oauth2","client_credentials"]','["products","batches","production_orders","inventory","shipments"]','phase51-1.0.0','configuration_only'),
  ('tally','erp','Tally','["file_exchange","basic"]','["products","orders","inventory"]','phase51-1.0.0','configuration_only'),
  ('generic_rest','erp','Generic REST API','["oauth2","api_key","client_credentials"]','["products","batches","production_orders","inventory","shipments","receipts","serials","aggregation","epcis"]','phase51-1.0.0','configuration_only'),
  ('generic_soap','erp','Generic SOAP API','["basic","client_credentials","certificate"]','["products","orders","inventory","shipments"]','phase51-1.0.0','configuration_only'),
  ('csv_file_exchange','erp','CSV File Exchange','["file_exchange"]','["products","batches","inventory","shipments","serials","aggregation"]','phase51-1.0.0','file_exchange'),
  ('trusttags_file_exchange','regulatory','TrustTags File Exchange','["file_exchange"]','["epcis","reconciliation"]','ke-file-v1','file_exchange'),
  ('kenya_ppb_epcis_file_exchange','regulatory','Kenya PPB / EPCIS File Exchange','["file_exchange"]','["epcis","reconciliation"]','ke-file-v1','file_exchange')
ON CONFLICT (provider_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.company_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  provider_key text NOT NULL REFERENCES public.integration_providers(provider_key),
  category text NOT NULL CHECK (category IN ('erp','wms','mes','pos','3pl','regulatory')),
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  regulatory_scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  display_name text NOT NULL,
  environment text NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
  auth_strategy text NOT NULL DEFAULT 'file_exchange',
  api_version text,
  endpoint_url text,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  sync_direction text NOT NULL DEFAULT 'inbound' CHECK (sync_direction IN ('inbound','outbound','bidirectional')),
  sync_modes jsonb NOT NULL DEFAULT '["manual"]'::jsonb,
  webhook_enabled boolean NOT NULL DEFAULT false,
  polling_interval_seconds integer CHECK (polling_interval_seconds IS NULL OR polling_interval_seconds BETWEEN 60 AND 86400),
  retry_policy jsonb NOT NULL DEFAULT '{"max_attempts":3,"backoff_seconds":[60,300,900]}'::jsonb,
  rate_limit jsonb NOT NULL DEFAULT '{}'::jsonb,
  adapter_version text NOT NULL,
  plant_id uuid REFERENCES public.plants(id) ON DELETE RESTRICT,
  production_line_id uuid,
  warehouse_code text,
  status text NOT NULL DEFAULT 'configuration_required'
    CHECK (status IN ('configuration_required','configured','active','paused','error','disabled')),
  CHECK (production_line_id IS NULL OR plant_id IS NOT NULL),
  last_connection_status text NOT NULL DEFAULT 'not_tested'
    CHECK (last_connection_status IN ('not_tested','configuration_required','configured','connected','authentication_failed','endpoint_unavailable','permission_denied','rate_limited','error')),
  last_connection_checked_at timestamptz,
  last_successful_sync_at timestamptz,
  last_failed_sync_at timestamptz,
  idempotency_key text NOT NULL,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id,id),
  UNIQUE (company_id,idempotency_key),
  FOREIGN KEY (company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (company_id,plant_id,production_line_id) REFERENCES public.plant_production_lines(company_id,plant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS phase51_company_integrations_scope_idx
  ON public.company_integrations(company_id,plant_id,production_line_id,status);

CREATE TABLE IF NOT EXISTS public.integration_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  auth_strategy text NOT NULL,
  encrypted_payload text NOT NULL,
  credential_label text,
  expires_at timestamptz,
  rotated_at timestamptz,
  created_by uuid NOT NULL,
  updated_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,integration_id),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_field_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  idempotency_key text NOT NULL,
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  sample_preview jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,integration_id,version),
  UNIQUE(company_id,integration_id,idempotency_key),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_sync_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  request_id text NOT NULL,
  idempotency_key text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('inbound','outbound')),
  record_type text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','running','completed','partially_completed','failed','retrying','paused','configuration_required')),
  records_processed integer NOT NULL DEFAULT 0 CHECK(records_processed >= 0),
  records_succeeded integer NOT NULL DEFAULT 0 CHECK(records_succeeded >= 0),
  records_failed integer NOT NULL DEFAULT 0 CHECK(records_failed >= 0),
  records_skipped integer NOT NULL DEFAULT 0 CHECK(records_skipped >= 0),
  cursor_value text,
  started_at timestamptz,
  completed_at timestamptz,
  duration_ms integer CHECK(duration_ms IS NULL OR duration_ms >= 0),
  error_code text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,integration_id,idempotency_key),
  UNIQUE(company_id,integration_id,id),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS phase51_sync_jobs_history_idx
  ON public.integration_sync_jobs(company_id,integration_id,created_at DESC);

CREATE TABLE IF NOT EXISTS public.integration_sync_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  job_id uuid NOT NULL,
  record_type text NOT NULL,
  rxtrace_identifier text,
  external_identifier text,
  idempotency_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('succeeded','failed','skipped','pending')),
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,integration_id,idempotency_key),
  UNIQUE(company_id,integration_id,id),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE,
  FOREIGN KEY(company_id,integration_id,job_id) REFERENCES public.integration_sync_jobs(company_id,integration_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_sync_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  job_id uuid NOT NULL,
  sync_record_id uuid,
  record_type text NOT NULL,
  rxtrace_identifier text,
  external_identifier text,
  error_category text NOT NULL,
  friendly_message text NOT NULL,
  technical_details text,
  error_code text,
  retryable boolean NOT NULL DEFAULT false,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE,
  FOREIGN KEY(company_id,integration_id,job_id) REFERENCES public.integration_sync_jobs(company_id,integration_id,id) ON DELETE CASCADE,
  FOREIGN KEY(company_id,integration_id,sync_record_id) REFERENCES public.integration_sync_records(company_id,integration_id,id) ON DELETE SET NULL (sync_record_id)
);
CREATE INDEX IF NOT EXISTS phase51_sync_errors_open_idx
  ON public.integration_sync_errors(company_id,integration_id,created_at DESC) WHERE resolved_at IS NULL;

CREATE TABLE IF NOT EXISTS public.integration_webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  provider_event_id text,
  replay_key text NOT NULL,
  signature_valid boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  status text NOT NULL DEFAULT 'rejected' CHECK (status IN ('received','processed','rejected','duplicate','failed')),
  error_code text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE(company_id,integration_id,replay_key),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_reconciliation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  request_id text NOT NULL,
  idempotency_key text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','partially_completed','failed','configuration_required')),
  compared_count integer NOT NULL DEFAULT 0,
  matched_count integer NOT NULL DEFAULT 0,
  missing_rxtrace_count integer NOT NULL DEFAULT 0,
  missing_external_count integer NOT NULL DEFAULT 0,
  differences jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE(company_id,integration_id,idempotency_key),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_external_refs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  record_type text NOT NULL,
  rxtrace_identifier text NOT NULL,
  external_identifier text NOT NULL,
  external_document_number text,
  plant_id uuid,
  warehouse_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,integration_id,record_type,external_identifier),
  UNIQUE(company_id,integration_id,record_type,rxtrace_identifier),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_rate_limit_windows (
  company_id uuid NOT NULL,
  integration_id uuid NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,integration_id,window_start),
  FOREIGN KEY(company_id,integration_id) REFERENCES public.company_integrations(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.integration_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
  integration_id uuid,
  actor_user_id uuid,
  action text NOT NULL,
  request_id text,
  result text NOT NULL CHECK (result IN ('success','failed')),
  previous_state jsonb,
  new_state jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS phase51_integration_audit_history_idx
  ON public.integration_audit_events(company_id,integration_id,created_at DESC);

CREATE OR REPLACE FUNCTION public.phase51_user_in_company(p_company_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public AS $$
  SELECT EXISTS (SELECT 1 FROM public.companies c WHERE c.id=p_company_id AND c.user_id=auth.uid())
      OR EXISTS (SELECT 1 FROM public.seats s WHERE s.company_id=p_company_id AND s.user_id=auth.uid() AND s.status='active' AND s.active=true);
$$;

CREATE OR REPLACE FUNCTION public.phase51_can_access_scope(p_company_id uuid,p_plant_id uuid,p_line_id uuid,p_for_write boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_owner boolean; v_seat public.seats%ROWTYPE; v_role text;
BEGIN
  SELECT EXISTS(SELECT 1 FROM public.companies c WHERE c.id=p_company_id AND c.user_id=auth.uid()) INTO v_owner;
  IF v_owner THEN RETURN true; END IF;
  SELECT s.* INTO v_seat FROM public.seats s
    WHERE s.company_id=p_company_id AND s.user_id=auth.uid() AND s.status='active' AND s.active=true LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  v_role := lower(replace(replace(v_seat.role,' ','_'),'-','_'));
  IF v_role IN ('admin','owner') THEN RETURN true; END IF;
  IF p_for_write THEN
    IF v_role NOT IN ('plant_manager','manager') OR p_plant_id IS NULL THEN RETURN false; END IF;
    RETURN EXISTS (SELECT 1 FROM public.seat_plant_assignments a WHERE a.company_id=p_company_id AND a.seat_id=v_seat.id AND a.plant_id=p_plant_id AND a.status='active')
      AND (p_line_id IS NULL OR EXISTS (SELECT 1 FROM public.plant_production_lines l WHERE l.company_id=p_company_id AND l.plant_id=p_plant_id AND l.id=p_line_id AND l.is_active=true));
  END IF;
  IF v_role IN ('auditor','auditor_viewer','viewer') THEN RETURN true; END IF;
  IF p_plant_id IS NULL THEN RETURN false; END IF;
  IF v_role IN ('plant_manager','manager') THEN
    RETURN EXISTS (SELECT 1 FROM public.seat_plant_assignments a WHERE a.company_id=p_company_id AND a.seat_id=v_seat.id AND a.plant_id=p_plant_id AND a.status='active')
      AND (p_line_id IS NULL OR EXISTS (SELECT 1 FROM public.plant_production_lines l WHERE l.company_id=p_company_id AND l.plant_id=p_plant_id AND l.id=p_line_id AND l.is_active=true));
  END IF;
  RETURN p_line_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.seat_line_assignments a
    JOIN public.plant_production_lines l ON l.company_id=a.company_id AND l.plant_id=a.plant_id AND l.id=a.production_line_id AND l.is_active=true
    WHERE a.company_id=p_company_id AND a.seat_id=v_seat.id AND a.plant_id=p_plant_id AND a.production_line_id=p_line_id AND a.status='active'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.phase51_audit_integration_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_old jsonb; v_new jsonb; v_row jsonb; v_company uuid; v_integration uuid; v_actor uuid; v_action text;
BEGIN
  IF TG_OP <> 'INSERT' THEN v_old := to_jsonb(OLD); END IF;
  IF TG_OP <> 'DELETE' THEN v_new := to_jsonb(NEW); END IF;
  v_row := coalesce(v_new,v_old);
  v_company := (v_row->>'company_id')::uuid;
  v_integration := CASE WHEN TG_TABLE_NAME='company_integrations' THEN (v_row->>'id')::uuid ELSE (v_row->>'integration_id')::uuid END;
  v_actor := nullif(v_row->>'updated_by','')::uuid;
  IF v_actor IS NULL THEN v_actor := nullif(v_row->>'created_by','')::uuid; END IF;
  v_action := 'integration.' || lower(TG_TABLE_NAME) || '.' || lower(TG_OP);
  INSERT INTO public.integration_audit_events(company_id,integration_id,actor_user_id,action,result,previous_state,new_state)
  VALUES (v_company,v_integration,v_actor,v_action,'success',
    CASE WHEN v_old IS NULL THEN NULL ELSE v_old - 'encrypted_payload' END,
    CASE WHEN v_new IS NULL THEN NULL ELSE v_new - 'encrypted_payload' END);
  RETURN NULL;
END;
$$;
CREATE OR REPLACE FUNCTION public.phase51_audit_webhook_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO public.integration_audit_events(company_id,integration_id,actor_user_id,action,request_id,result,new_state)
  VALUES (NEW.company_id,NEW.integration_id,NULL,'integration.webhook.received',NEW.provider_event_id,
    CASE WHEN NEW.signature_valid AND NEW.status IN ('received','processed') THEN 'success' ELSE 'failed' END,
    jsonb_build_object('provider_event_id',NEW.provider_event_id,'status',NEW.status,'signature_valid',NEW.signature_valid,'error_code',NEW.error_code));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS phase51_company_integration_audit ON public.company_integrations;
CREATE TRIGGER phase51_company_integration_audit AFTER INSERT OR UPDATE OR DELETE ON public.company_integrations
  FOR EACH ROW EXECUTE FUNCTION public.phase51_audit_integration_change();
DROP TRIGGER IF EXISTS phase51_credentials_audit ON public.integration_credentials;
CREATE TRIGGER phase51_credentials_audit AFTER INSERT OR UPDATE OR DELETE ON public.integration_credentials
  FOR EACH ROW EXECUTE FUNCTION public.phase51_audit_integration_change();
DROP TRIGGER IF EXISTS phase51_mapping_audit ON public.integration_field_mappings;
CREATE TRIGGER phase51_mapping_audit AFTER INSERT OR UPDATE OR DELETE ON public.integration_field_mappings
  FOR EACH ROW EXECUTE FUNCTION public.phase51_audit_integration_change();
DROP TRIGGER IF EXISTS phase51_webhook_audit ON public.integration_webhook_events;
CREATE TRIGGER phase51_webhook_audit AFTER INSERT ON public.integration_webhook_events
  FOR EACH ROW EXECUTE FUNCTION public.phase51_audit_webhook_event();

CREATE OR REPLACE FUNCTION public.phase51_reject_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Phase 5.1 integration audit events are append-only.' USING ERRCODE='55000';
END;
$$;
CREATE OR REPLACE FUNCTION public.phase51_consume_webhook_rate_limit(p_company_id uuid,p_integration_id uuid,p_now timestamptz,p_limit integer DEFAULT 120)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_count integer; v_window timestamptz;
BEGIN
  v_window := date_trunc('minute',p_now);
  INSERT INTO public.integration_rate_limit_windows(company_id,integration_id,window_start,request_count,updated_at)
    VALUES(p_company_id,p_integration_id,v_window,1,p_now)
    ON CONFLICT(company_id,integration_id,window_start) DO UPDATE
      SET request_count=public.integration_rate_limit_windows.request_count+1,updated_at=excluded.updated_at
    RETURNING request_count INTO v_count;
  RETURN v_count <= greatest(1,least(coalesce(p_limit,120),1000));
END;
$$;
DROP TRIGGER IF EXISTS phase51_integration_audit_append_only ON public.integration_audit_events;
CREATE TRIGGER phase51_integration_audit_append_only BEFORE UPDATE OR DELETE ON public.integration_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.phase51_reject_audit_mutation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'company_integrations','integration_credentials','integration_field_mappings','integration_sync_jobs',
    'integration_sync_records','integration_sync_errors','integration_webhook_events',
    'integration_reconciliation_runs','integration_external_refs','integration_audit_events','integration_rate_limit_windows'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',t);
    IF t='integration_audit_events' THEN
      EXECUTE format('GRANT SELECT, INSERT ON TABLE public.%I TO service_role',t);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role',t);
    END IF;
    IF t NOT IN ('integration_credentials','integration_rate_limit_windows') THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated',t);
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS phase51_tenant_select ON public.%I',t);
    IF t IN ('integration_credentials','integration_rate_limit_windows') THEN
      NULL;
    ELSIF t='company_integrations' THEN
      EXECUTE 'CREATE POLICY phase51_tenant_select ON public.company_integrations FOR SELECT TO authenticated USING (public.phase51_can_access_scope(company_id,plant_id,production_line_id,false))';
    ELSIF t='integration_audit_events' THEN
      EXECUTE 'CREATE POLICY phase51_tenant_select ON public.integration_audit_events FOR SELECT TO authenticated USING ((integration_id IS NULL AND public.phase51_user_in_company(company_id)) OR EXISTS (SELECT 1 FROM public.company_integrations ci WHERE ci.company_id=integration_audit_events.company_id AND ci.id=integration_audit_events.integration_id AND public.phase51_can_access_scope(ci.company_id,ci.plant_id,ci.production_line_id,false)))';
    ELSE
      EXECUTE format('CREATE POLICY phase51_tenant_select ON public.%I FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.company_integrations ci WHERE ci.company_id=%I.company_id AND ci.id=%I.integration_id AND public.phase51_can_access_scope(ci.company_id,ci.plant_id,ci.production_line_id,false)))',t,t,t);
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.integration_providers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.integration_providers FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.integration_providers TO authenticated, service_role;
DROP POLICY IF EXISTS phase51_providers_read ON public.integration_providers;
CREATE POLICY phase51_providers_read ON public.integration_providers FOR SELECT TO authenticated, service_role USING (enabled OR current_user='service_role');

REVOKE ALL ON FUNCTION public.phase51_user_in_company(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.phase51_can_access_scope(uuid,uuid,uuid,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.phase51_user_in_company(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.phase51_can_access_scope(uuid,uuid,uuid,boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.phase51_reject_audit_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.phase51_audit_integration_change() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.phase51_audit_webhook_event() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.phase51_consume_webhook_rate_limit(uuid,uuid,timestamptz,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase51_consume_webhook_rate_limit(uuid,uuid,timestamptz,integer) TO service_role;

COMMENT ON TABLE public.company_integrations IS 'Phase 5.1 tenant-scoped connector configuration. Provider credentials are stored separately as server-encrypted ciphertext.';
COMMENT ON TABLE public.integration_audit_events IS 'Append-only audit history for integration configuration, mappings, and credential rotation. Never contains plaintext credentials.';

COMMIT;
