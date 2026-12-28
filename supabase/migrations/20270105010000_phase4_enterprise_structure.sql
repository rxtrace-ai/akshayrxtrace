BEGIN;
SET LOCAL lock_timeout = '5s';

-- Enrich the existing tenant-scoped plant and line records without replacing them.
ALTER TABLE public.plants
  ADD COLUMN IF NOT EXISTS plant_code text,
  ADD COLUMN IF NOT EXISTS address text,
  ADD COLUMN IF NOT EXISTS city text,
  ADD COLUMN IF NOT EXISTS state text,
  ADD COLUMN IF NOT EXISTS country text,
  ADD COLUMN IF NOT EXISTS timezone text,
  ADD COLUMN IF NOT EXISTS contact_name text,
  ADD COLUMN IF NOT EXISTS contact_email text,
  ADD COLUMN IF NOT EXISTS contact_phone text;
CREATE UNIQUE INDEX IF NOT EXISTS plants_company_code_key
  ON public.plants(company_id, lower(plant_code)) WHERE plant_code IS NOT NULL;

ALTER TABLE public.plant_production_lines
  ADD COLUMN IF NOT EXISTS line_code text,
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS packaging_capability jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS default_label_template text,
  ADD COLUMN IF NOT EXISTS default_printer_profile_id uuid,
  ADD COLUMN IF NOT EXISTS timezone text;
ALTER TABLE public.aggregation_sessions ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.aggregation_sessions DROP CONSTRAINT IF EXISTS aggregation_sessions_line_tenant;
ALTER TABLE public.aggregation_sessions ADD CONSTRAINT aggregation_sessions_line_tenant
  FOREIGN KEY(production_line_id)
  REFERENCES public.plant_production_lines(id);
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS production_line_id uuid,
  ADD COLUMN IF NOT EXISTS dispatched_by uuid;
ALTER TABLE public.shipments DROP CONSTRAINT IF EXISTS shipments_source_line_tenant;
ALTER TABLE public.shipments ADD CONSTRAINT shipments_source_line_tenant
  FOREIGN KEY(production_line_id)
  REFERENCES public.plant_production_lines(id);
ALTER TABLE public.traceability_events ADD COLUMN IF NOT EXISTS production_line_id uuid;
ALTER TABLE public.traceability_events DROP CONSTRAINT IF EXISTS traceability_events_line_tenant;
ALTER TABLE public.traceability_events ADD CONSTRAINT traceability_events_line_tenant
  FOREIGN KEY(production_line_id)
  REFERENCES public.plant_production_lines(id);
CREATE UNIQUE INDEX IF NOT EXISTS plant_production_lines_code_key
  ON public.plant_production_lines(company_id,plant_id,lower(line_code)) WHERE line_code IS NOT NULL;
CREATE INDEX IF NOT EXISTS plant_production_lines_active_scope_idx
  ON public.plant_production_lines(company_id,plant_id,is_active,name);

-- Assignment records are tenant checked and retained by deactivation.
CREATE TABLE IF NOT EXISTS public.seat_line_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  seat_id uuid NOT NULL,
  plant_id uuid NOT NULL,
  production_line_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','deactivated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(seat_id) REFERENCES public.seats(id) ON DELETE CASCADE,
  FOREIGN KEY(production_line_id) REFERENCES public.plant_production_lines(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS seat_line_assignments_unique_active
  ON public.seat_line_assignments(seat_id,production_line_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS seat_line_assignments_scope_idx
  ON public.seat_line_assignments(company_id,seat_id,plant_id,status);
ALTER TABLE public.seat_line_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.seat_line_assignments FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.seat_line_assignments TO service_role;

-- Line ownership is required when a default printer is assigned.
ALTER TABLE public.plant_production_lines DROP CONSTRAINT IF EXISTS plant_production_lines_default_printer_tenant;
ALTER TABLE public.plant_production_lines ADD CONSTRAINT plant_production_lines_default_printer_tenant
  FOREIGN KEY(default_printer_profile_id)
  REFERENCES public.print_printer_profiles(id);
CREATE INDEX IF NOT EXISTS print_printer_profiles_location_idx
  ON public.print_printer_profiles(company_id,plant_id,production_line_id,is_active);

ALTER TABLE public.seats DROP CONSTRAINT IF EXISTS seats_role_check;
ALTER TABLE public.seats ADD CONSTRAINT seats_role_check
  CHECK (role IN ('admin','company_admin','plant_manager','line_supervisor','operator','viewer','auditor'));
DO $$
DECLARE source text;
BEGIN
  source := pg_get_functiondef('public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text)'::regprocedure);
  source := replace(source,
    'IF v_role NOT IN (''admin'', ''operator'', ''viewer'') THEN',
    'IF v_role NOT IN (''admin'', ''company_admin'', ''plant_manager'', ''line_supervisor'', ''operator'', ''viewer'', ''auditor'') THEN');
  EXECUTE source;
  source := pg_get_functiondef('public.transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamp with time zone)'::regprocedure);
  source := replace(source,
    'received_by = CASE WHEN p_transition = ''receive'' THEN p_actor_id ELSE received_by END,',
    'dispatched_by = CASE WHEN p_transition = ''dispatch'' THEN p_actor_id ELSE dispatched_by END,' || chr(10) || '      received_by = CASE WHEN p_transition = ''receive'' THEN p_actor_id ELSE received_by END,');
  EXECUTE source;
END $$;

COMMIT;
