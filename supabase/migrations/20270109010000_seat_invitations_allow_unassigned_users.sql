-- Allow company seats to be invited before assigning a plant.
-- Keep entitlement, duplicate-seat, token creation, and company locking behavior
-- in the existing atomic invitation routine.
DO $$
DECLARE
  routine regprocedure := to_regprocedure('public.create_seat_invitation_atomic(uuid,text,uuid,uuid[],text)');
  source text;
  old_check text := 'IF p_plant_ids IS NULL OR coalesce(array_length(p_plant_ids, 1), 0) = 0 THEN' || chr(10) ||
    '    RAISE EXCEPTION ''PLANT_SELECTION_REQUIRED'';' || chr(10) || '  END IF;';
  old_usage text := 'AND s.status = ''active''' || chr(10) || '    AND coalesce(s.active, false) = true;';
  old_admin_check text := 'AND s.role = ''admin'';';
BEGIN
  IF routine IS NULL THEN
    RAISE EXCEPTION 'Expected seat invitation routine is missing';
  END IF;

  source := pg_get_functiondef(routine);
  IF position(old_check IN source) > 0 THEN
    source := replace(source, old_check,
      'IF p_plant_ids IS NULL THEN p_plant_ids := ''{}''::uuid[]; END IF;');
    source := replace(source, old_usage,
      'AND (s.status = ''pending'' OR (s.status = ''active'' AND coalesce(s.active, false) = true));');
    source := replace(source, old_admin_check,
      'AND s.role IN (''admin'', ''company_admin'');');
    EXECUTE source;
  END IF;
END $$;
