BEGIN;

-- Keep the existing entitlement calculation intact while protecting its public RPC
-- boundary. Existing SECURITY DEFINER callers keep their bound implementation;
-- service routes retain explicit access to the private implementation.
DO $guard$
BEGIN
  IF to_regprocedure('public.get_company_entitlement_snapshot(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'Required entitlement snapshot function is missing';
  END IF;
  IF to_regprocedure('public.phase0_get_company_entitlement_snapshot_unchecked(uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Phase 0 entitlement snapshot wrapper already exists';
  END IF;
END
$guard$;

ALTER FUNCTION public.get_company_entitlement_snapshot(uuid,timestamptz)
  RENAME TO phase0_get_company_entitlement_snapshot_unchecked;

CREATE FUNCTION public.get_company_entitlement_snapshot(p_company_id uuid,p_at timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public,auth,extensions,pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public.companies c
    WHERE c.id=p_company_id
      AND (
        c.user_id=auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.seats s
          WHERE s.company_id=c.id
            AND s.user_id=auth.uid()
            AND s.status='active'
            AND coalesce(s.active,false)=true
        )
      )
  ) THEN
    RAISE EXCEPTION 'COMPANY_ACCESS_DENIED' USING ERRCODE='42501';
  END IF;
  RETURN public.phase0_get_company_entitlement_snapshot_unchecked(p_company_id,p_at);
END;
$function$;

ALTER FUNCTION public.phase0_get_company_entitlement_snapshot_unchecked(uuid,timestamptz)
  SET search_path=pg_catalog,public,extensions,pg_temp;
REVOKE ALL ON FUNCTION public.phase0_get_company_entitlement_snapshot_unchecked(uuid,timestamptz)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.phase0_get_company_entitlement_snapshot_unchecked(uuid,timestamptz)
  TO service_role;
REVOKE ALL ON FUNCTION public.get_company_entitlement_snapshot(uuid,timestamptz)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_company_entitlement_snapshot(uuid,timestamptz)
  TO authenticated,service_role;

COMMIT;
