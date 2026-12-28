-- Add only the production-line metadata used by the current Plant Management
-- flow. Existing rows remain valid and receive NULL for these optional fields.
ALTER TABLE public.plant_production_lines
  ADD COLUMN IF NOT EXISTS line_code text,
  ADD COLUMN IF NOT EXISTS description text;

-- Preserve legacy duplicates if they exist; enforce case-insensitive line-code
-- uniqueness within a company and plant when the existing data permits it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.plant_production_lines
    WHERE line_code IS NOT NULL
    GROUP BY company_id, plant_id, lower(line_code)
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS plant_production_lines_code_key
      ON public.plant_production_lines (company_id, plant_id, lower(line_code))
      WHERE line_code IS NOT NULL;
  ELSE
    RAISE NOTICE 'Skipping plant_production_lines_code_key because existing line codes are duplicated within a plant';
  END IF;
END;
$$;
