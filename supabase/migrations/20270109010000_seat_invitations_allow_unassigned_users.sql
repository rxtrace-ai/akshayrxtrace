-- Allow company seats to be invited before assigning a plant.
-- Keep entitlement, duplicate-seat, token creation, and company locking behavior
-- in the existing atomic invitation routine.
DO $$
DECLARE
  routine regprocedure := to_regprocedure('public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text)');
  source text;
  original_source text;
BEGIN
  IF routine IS NULL THEN
    RAISE EXCEPTION 'Expected seat invitation routine is missing';
  END IF;

  source := pg_get_functiondef(routine);
  original_source := source;
  IF position('PLANT_SELECTION_REQUIRED' IN source) > 0 THEN
    source := regexp_replace(source,
      'IF p_plant_ids IS NULL OR coalesce\(array_length\(p_plant_ids, 1\), 0\) = 0 THEN[[:space:]]+RAISE EXCEPTION ''PLANT_SELECTION_REQUIRED'';[[:space:]]+END IF;',
      'IF p_plant_ids IS NULL THEN p_plant_ids := ''{}''::uuid[]; END IF;', 'g');
    IF position('PLANT_SELECTION_REQUIRED' IN source) > 0 THEN
      RAISE EXCEPTION 'Could not safely remove the plant requirement from create_seat_invitation_atomic';
    END IF;
  ELSIF position('p_plant_ids IS NULL THEN p_plant_ids := ''{}''::uuid[];' IN source) = 0 THEN
    RAISE EXCEPTION 'Unexpected create_seat_invitation_atomic definition; refusing to leave plant assignment required';
  END IF;

  source := regexp_replace(source,
    'AND s.status = ''active''[[:space:]]+AND coalesce\(s.active, false\) = true;',
    'AND (s.status = ''pending'' OR (s.status = ''active'' AND coalesce(s.active, false) = true));', 'g');
  source := replace(source, 'AND s.role = ''admin'';', 'AND s.role IN (''admin'', ''company_admin'');');
  source := replace(source,
    'IF v_role NOT IN (''admin'', ''operator'', ''viewer'') THEN',
    'IF v_role NOT IN (''admin'', ''company_admin'', ''plant_manager'', ''line_supervisor'', ''operator'', ''viewer'', ''auditor'') THEN');

  IF source IS DISTINCT FROM original_source THEN
    EXECUTE source;
  END IF;
END $$;
