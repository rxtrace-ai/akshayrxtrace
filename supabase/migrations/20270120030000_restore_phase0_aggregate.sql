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
