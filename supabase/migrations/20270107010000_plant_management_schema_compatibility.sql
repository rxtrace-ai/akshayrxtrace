-- Restore the nullable metadata columns used by Plant Management without
-- replacing the existing plants table or changing its established columns.
ALTER TABLE public.plants
  ADD COLUMN IF NOT EXISTS plant_code text,
  ADD COLUMN IF NOT EXISTS timezone text,
  ADD COLUMN IF NOT EXISTS contact_email text;

-- A company-scoped code is useful when current data permits it. Keep all
-- existing records and defer this index if legacy duplicates are present.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.plants
    WHERE company_id IS NOT NULL
      AND plant_code IS NOT NULL
    GROUP BY company_id, lower(plant_code)
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS plants_company_code_key
      ON public.plants (company_id, lower(plant_code))
      WHERE plant_code IS NOT NULL;
  ELSE
    RAISE NOTICE 'Skipping plants_company_code_key because existing company plant codes are duplicated';
  END IF;
END;
$$;
