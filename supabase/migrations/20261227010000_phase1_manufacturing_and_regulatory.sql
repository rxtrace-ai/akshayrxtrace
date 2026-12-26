BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.company_compliance_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  profile_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, country_code, profile_key)
);

CREATE TABLE IF NOT EXISTS public.regulatory_integrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  provider_key text NOT NULL CHECK (provider_key ~ '^[a-z0-9_-]{2,64}$'),
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  mode text NOT NULL DEFAULT 'sandbox' CHECK (mode IN ('sandbox','production')),
  enabled boolean NOT NULL DEFAULT false,
  endpoint_url text,
  credential_ciphertext text,
  protocol_confirmed boolean NOT NULL DEFAULT false,
  connection_status text NOT NULL DEFAULT 'not_connected'
    CHECK (connection_status IN ('not_connected','configured','verified','error')),
  connection_checked_at timestamptz,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, provider_key)
);

CREATE TABLE IF NOT EXISTS public.regulatory_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  provider_key text NOT NULL,
  request_id text NOT NULL,
  request_hash text NOT NULL,
  submission_type text NOT NULL,
  product_batch_id uuid,
  request_payload jsonb NOT NULL,
  response_payload jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('accepted','rejected','warning','pending','not_connected')),
  warning_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  error_messages jsonb NOT NULL DEFAULT '[]'::jsonb,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  submitted_by uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, provider_key, request_id)
);
CREATE INDEX IF NOT EXISTS regulatory_transactions_company_time_idx
  ON public.regulatory_transactions(company_id, submitted_at DESC);

CREATE TABLE IF NOT EXISTS public.aggregation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid REFERENCES public.plants(id) ON DELETE SET NULL,
  parent_level text NOT NULL CHECK (parent_level IN ('box','carton','pallet')),
  parent_code text NOT NULL,
  expected_batch text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','reconciled','submitted','cancelled')),
  expected_child_count integer CHECK (expected_child_count IS NULL OR expected_child_count >= 0),
  created_by uuid,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE INDEX IF NOT EXISTS aggregation_sessions_company_status_idx
  ON public.aggregation_sessions(company_id, status, created_at DESC);
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.plants'::regclass AND conname='phase1_plants_company_id_id_key') THEN
    ALTER TABLE public.plants ADD CONSTRAINT phase1_plants_company_id_id_key UNIQUE(company_id,id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.aggregation_sessions'::regclass AND conname='phase1_aggregation_session_plant_tenant') THEN
    ALTER TABLE public.aggregation_sessions ADD CONSTRAINT phase1_aggregation_session_plant_tenant
      FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.aggregation_scan_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  idempotency_key text NOT NULL,
  code text NOT NULL,
  packaging_level text NOT NULL CHECK (packaging_level IN ('unit','box','carton','pallet')),
  batch text,
  scan_status text NOT NULL CHECK (scan_status IN ('accepted','duplicate','wrong_level','wrong_batch','invalid')),
  detail text,
  handset_id uuid,
  actor_id uuid,
  scanned_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, session_id) REFERENCES public.aggregation_sessions(company_id, id) ON DELETE CASCADE,
  UNIQUE (company_id, session_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS aggregation_scan_events_session_idx
  ON public.aggregation_scan_events(company_id, session_id, scanned_at);
CREATE UNIQUE INDEX IF NOT EXISTS aggregation_scan_events_accepted_code_key
  ON public.aggregation_scan_events(company_id, session_id, code)
  WHERE scan_status = 'accepted';

CREATE TABLE IF NOT EXISTS public.print_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  plant_id uuid REFERENCES public.plants(id) ON DELETE SET NULL,
  generation_batch_id uuid,
  format text NOT NULL CHECK (format IN ('pdf','png','zpl','epl','csv')),
  item_count integer NOT NULL CHECK (item_count >= 0),
  checksum_sha256 text,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','downloaded','sent_to_printer','completed','failed')),
  printer_name text,
  requested_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS print_manifests_company_time_idx
  ON public.print_manifests(company_id, created_at DESC);
ALTER TABLE public.print_manifests ADD CONSTRAINT phase1_print_manifest_plant_tenant
  FOREIGN KEY(company_id,plant_id) REFERENCES public.plants(company_id,id) ON DELETE SET NULL (plant_id);

CREATE TABLE IF NOT EXISTS public.label_dispositions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  label_unit_id uuid REFERENCES public.labels_units(id) ON DELETE SET NULL,
  generation_batch_id uuid,
  disposition text NOT NULL CHECK (disposition IN ('reprint_requested','rejected','damaged','voided')),
  reason text NOT NULL,
  replacement_label_unit_id uuid REFERENCES public.labels_units(id) ON DELETE SET NULL,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS label_dispositions_company_time_idx
  ON public.label_dispositions(company_id, created_at DESC);

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'company_compliance_profiles','regulatory_integrations','regulatory_transactions',
    'aggregation_sessions','aggregation_scan_events','print_manifests','label_dispositions'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', table_name);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role', table_name);
  END LOOP;
END $$;

COMMIT;
