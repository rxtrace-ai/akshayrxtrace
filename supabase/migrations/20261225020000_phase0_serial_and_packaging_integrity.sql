-- Requires the reviewed live baseline, not a replay of historical migrations.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  -- Keep the deployed company/serial identity for GS1, PIC, import and scanners.
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indrelid = 'public.labels_units'::regclass
      AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
      AND i.indnkeyatts = 2
      AND pg_get_indexdef(i.indexrelid, 1, true) = 'company_id'
      AND pg_get_indexdef(i.indexrelid, 2, true) = 'serial'
  ) THEN
    RAISE EXCEPTION 'Phase 0 requires verified company/serial uniqueness before removing GTIN restriction';
  END IF;
  IF to_regclass('public.idx_labels_units_company_gtin_unique') IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_index i
      WHERE i.indexrelid = 'public.idx_labels_units_company_gtin_unique'::regclass
        AND i.indrelid = 'public.labels_units'::regclass
        AND i.indisunique AND i.indnkeyatts = 2 AND i.indpred IS NULL
        AND pg_get_indexdef(i.indexrelid, 1, true) = 'company_id'
        AND pg_get_indexdef(i.indexrelid, 2, true) = 'gtin'
    ) THEN
      RAISE EXCEPTION 'Unexpected GTIN index definition; manual reconciliation required';
    END IF;
    DROP INDEX public.idx_labels_units_company_gtin_unique;
  END IF;
END
$guard$;

-- Duplicates cause a transactional failure, never automatic deletion.
CREATE UNIQUE INDEX phase0_boxes_company_sscc ON public.boxes(company_id, sscc);
CREATE UNIQUE INDEX phase0_cartons_company_sscc ON public.cartons(company_id, sscc);
ALTER TABLE public.boxes ADD CONSTRAINT phase0_boxes_tenant_id UNIQUE(company_id,id);
ALTER TABLE public.cartons ADD CONSTRAINT phase0_cartons_tenant_id UNIQUE(company_id,id);
ALTER TABLE public.pallets ADD CONSTRAINT phase0_pallets_tenant_id UNIQUE(company_id,id);

-- NOT VALID preserves historical rows for separately approved reconciliation,
-- while enforcing all new/changed relationships and referenced-parent changes.
ALTER TABLE public.labels_units ADD CONSTRAINT phase0_units_box_tenant
  FOREIGN KEY(company_id,box_id) REFERENCES public.boxes(company_id,id)
  ON DELETE SET NULL (box_id) NOT VALID;
ALTER TABLE public.boxes ADD CONSTRAINT phase0_boxes_carton_tenant
  FOREIGN KEY(company_id,carton_id) REFERENCES public.cartons(company_id,id)
  ON DELETE SET NULL (carton_id) NOT VALID;
ALTER TABLE public.boxes ADD CONSTRAINT phase0_boxes_pallet_tenant
  FOREIGN KEY(company_id,pallet_id) REFERENCES public.pallets(company_id,id)
  ON DELETE SET NULL (pallet_id) NOT VALID;
ALTER TABLE public.cartons ADD CONSTRAINT phase0_cartons_pallet_tenant
  FOREIGN KEY(company_id,pallet_id) REFERENCES public.pallets(company_id,id)
  ON DELETE SET NULL (pallet_id) NOT VALID;

CREATE FUNCTION public.phase0_aggregate(
  p_company_id uuid, p_level text, p_parent_code text, p_child_codes text[]
) RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  parent_table text; child_table text; child_code_column text; parent_column text;
  parent_id uuid; matched integer; conflicting integer; affected integer;
BEGIN
  IF p_parent_code IS NULL OR btrim(p_parent_code) = ''
    OR p_child_codes IS NULL OR cardinality(p_child_codes) NOT BETWEEN 1 AND 1000
    OR EXISTS (SELECT 1 FROM unnest(p_child_codes) c WHERE c IS NULL OR btrim(c) = '')
    OR cardinality(p_child_codes) <> (SELECT count(DISTINCT c) FROM unnest(p_child_codes) c)
  THEN RAISE EXCEPTION 'INVALID_AGGREGATION_INPUT'; END IF;

  CASE p_level
    WHEN 'unit' THEN parent_table := 'boxes'; child_table := 'labels_units'; child_code_column := 'serial'; parent_column := 'box_id';
    WHEN 'box' THEN parent_table := 'cartons'; child_table := 'boxes'; child_code_column := 'sscc'; parent_column := 'carton_id';
    WHEN 'carton' THEN parent_table := 'pallets'; child_table := 'cartons'; child_code_column := 'sscc'; parent_column := 'pallet_id';
    ELSE RAISE EXCEPTION 'INVALID_AGGREGATION_INPUT';
  END CASE;

  -- Serialize changes for this tenant and hold selected parent/child locks until
  -- completion. The HTTP layer supplies a company resolved from authenticated identity.
  PERFORM 1 FROM public.companies WHERE id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND'; END IF;
  BEGIN
    EXECUTE format('SELECT id FROM public.%I WHERE company_id=$1 AND sscc=$2 FOR UPDATE', parent_table)
      INTO STRICT parent_id USING p_company_id, p_parent_code;
  EXCEPTION WHEN no_data_found THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND';
  END;
  EXECUTE format('SELECT count(*) FROM (SELECT id FROM public.%I WHERE company_id=$1 AND %I=ANY($2) ORDER BY id FOR UPDATE) locked', child_table, child_code_column)
    INTO matched USING p_company_id, p_child_codes;
  IF matched <> cardinality(p_child_codes) THEN RAISE EXCEPTION 'AGGREGATION_NOT_FOUND'; END IF;
  EXECUTE format('SELECT count(*) FROM public.%I WHERE company_id=$1 AND %I=ANY($2) AND %I IS NOT NULL AND %I<>$3', child_table, child_code_column, parent_column, parent_column)
    INTO conflicting USING p_company_id, p_child_codes, parent_id;
  IF conflicting > 0 THEN RAISE EXCEPTION 'ALREADY_AGGREGATED'; END IF;
  EXECUTE format('UPDATE public.%I SET %I=$3 WHERE company_id=$1 AND %I=ANY($2)', child_table, parent_column, child_code_column)
    USING p_company_id, p_child_codes, parent_id;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected <> cardinality(p_child_codes) THEN RAISE EXCEPTION 'AGGREGATION_COUNT_MISMATCH'; END IF;
  RETURN affected;
END
$function$;
REVOKE ALL ON FUNCTION public.phase0_aggregate(uuid,text,text,text[]) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase0_aggregate(uuid,text,text,text[]) TO service_role;
COMMIT;
