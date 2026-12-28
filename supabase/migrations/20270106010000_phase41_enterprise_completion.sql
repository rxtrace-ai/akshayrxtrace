BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep seat_plant_assignments intact. Line assignments are a separate, historical relation.
CREATE TABLE IF NOT EXISTS public.seat_line_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  seat_id uuid NOT NULL REFERENCES public.seats(id) ON DELETE CASCADE,
  plant_id uuid NOT NULL REFERENCES public.plants(id) ON DELETE CASCADE,
  production_line_id uuid NOT NULL REFERENCES public.plant_production_lines(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.seat_line_assignments'::regclass
      AND conname = 'seat_line_assignments_plant_id_fkey'
  ) THEN
    ALTER TABLE public.seat_line_assignments
      ADD CONSTRAINT seat_line_assignments_plant_id_fkey
      FOREIGN KEY (plant_id) REFERENCES public.plants(id) ON DELETE CASCADE;
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS seat_line_assignments_unique_active
  ON public.seat_line_assignments (seat_id, production_line_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS seat_line_assignments_scope_idx
  ON public.seat_line_assignments (company_id, seat_id, plant_id, status);

CREATE OR REPLACE FUNCTION public.validate_seat_line_assignment_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_seat_company_id uuid;
  v_plant_company_id uuid;
  v_line_company_id uuid;
  v_line_plant_id uuid;
BEGIN
  SELECT s.company_id INTO v_seat_company_id
  FROM public.seats s WHERE s.id = NEW.seat_id;
  SELECT p.company_id INTO v_plant_company_id
  FROM public.plants p WHERE p.id = NEW.plant_id;
  SELECT l.company_id, l.plant_id INTO v_line_company_id, v_line_plant_id
  FROM public.plant_production_lines l WHERE l.id = NEW.production_line_id;

  IF v_seat_company_id IS NULL OR v_plant_company_id IS NULL OR v_line_company_id IS NULL THEN
    RAISE EXCEPTION 'ASSIGNMENT_ENTITY_NOT_FOUND';
  END IF;
  IF NEW.company_id IS DISTINCT FROM v_seat_company_id
     OR NEW.company_id IS DISTINCT FROM v_plant_company_id
     OR NEW.company_id IS DISTINCT FROM v_line_company_id
     OR NEW.plant_id IS DISTINCT FROM v_line_plant_id THEN
    RAISE EXCEPTION 'ASSIGNMENT_TENANT_OR_PLANT_MISMATCH';
  END IF;
  IF NEW.status = 'active' AND NOT EXISTS (
    SELECT 1 FROM public.seat_plant_assignments spa
    WHERE spa.company_id = NEW.company_id
      AND spa.seat_id = NEW.seat_id
      AND spa.plant_id = NEW.plant_id
      AND spa.status = 'active'
  ) THEN
    RAISE EXCEPTION 'ACTIVE_PLANT_ASSIGNMENT_REQUIRED';
  END IF;
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS seat_line_assignments_tenant_guard ON public.seat_line_assignments;
CREATE TRIGGER seat_line_assignments_tenant_guard
BEFORE INSERT OR UPDATE ON public.seat_line_assignments
FOR EACH ROW EXECUTE FUNCTION public.validate_seat_line_assignment_tenant();

ALTER TABLE public.seat_line_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.seat_line_assignments FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.seat_line_assignments TO service_role;

COMMIT;
