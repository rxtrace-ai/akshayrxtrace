BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_shipped_packaging_mutation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $function$
DECLARE
  old_company_id uuid;
  new_company_id uuid;
  old_pallet_id uuid;
  new_pallet_id uuid;
  hierarchy_changed boolean := true;
BEGIN
  -- Keep the high-volume unparented insert path lock-free. Each branch only
  -- reads columns that exist on the table invoking this trigger.
  IF TG_OP = 'INSERT' THEN
    IF TG_TABLE_NAME = 'pallets' THEN
      RETURN NEW;
    ELSIF TG_TABLE_NAME = 'cartons' THEN
      IF NEW.pallet_id IS NULL THEN RETURN NEW; END IF;
    ELSIF TG_TABLE_NAME = 'boxes' THEN
      IF NEW.carton_id IS NULL AND NEW.pallet_id IS NULL THEN RETURN NEW; END IF;
    ELSIF TG_TABLE_NAME = 'labels_units' THEN
      IF NEW.box_id IS NULL THEN RETURN NEW; END IF;
    END IF;
  END IF;

  IF TG_OP <> 'INSERT' THEN old_company_id := OLD.company_id; END IF;
  IF TG_OP <> 'DELETE' THEN new_company_id := NEW.company_id; END IF;

  -- Ordinary packaging data edits do not change hierarchy membership.
  IF TG_OP = 'UPDATE' THEN
    IF TG_TABLE_NAME = 'pallets' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id;
    ELSIF TG_TABLE_NAME = 'cartons' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.pallet_id IS DISTINCT FROM OLD.pallet_id;
    ELSIF TG_TABLE_NAME = 'boxes' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.carton_id IS DISTINCT FROM OLD.carton_id OR NEW.pallet_id IS DISTINCT FROM OLD.pallet_id;
    ELSIF TG_TABLE_NAME = 'labels_units' THEN
      hierarchy_changed := NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.box_id IS DISTINCT FROM OLD.box_id;
    END IF;
  END IF;

  -- Serialize hierarchy mutations with shipment creation/snapshotting.
  PERFORM c.id
  FROM public.companies AS c
  WHERE c.id = ANY (ARRAY[old_company_id, new_company_id])
  ORDER BY c.id
  FOR UPDATE;

  IF NOT hierarchy_changed THEN RETURN NEW; END IF;

  IF TG_TABLE_NAME = 'pallets' THEN
    IF TG_OP <> 'INSERT' THEN old_pallet_id := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN new_pallet_id := NEW.id; END IF;
  ELSIF TG_TABLE_NAME = 'cartons' THEN
    IF TG_OP <> 'INSERT' THEN old_pallet_id := OLD.pallet_id; END IF;
    IF TG_OP <> 'DELETE' THEN new_pallet_id := NEW.pallet_id; END IF;
  ELSIF TG_TABLE_NAME = 'boxes' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT coalesce(c.pallet_id, OLD.pallet_id) INTO old_pallet_id
      FROM (SELECT 1) AS one_row
      LEFT JOIN public.cartons AS c ON c.company_id = OLD.company_id AND c.id = OLD.carton_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, NEW.pallet_id) INTO new_pallet_id
      FROM (SELECT 1) AS one_row
      LEFT JOIN public.cartons AS c ON c.company_id = NEW.company_id AND c.id = NEW.carton_id;
    END IF;
  ELSIF TG_TABLE_NAME = 'labels_units' THEN
    IF TG_OP <> 'INSERT' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO old_pallet_id
      FROM public.boxes AS b
      LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = OLD.company_id AND b.id = OLD.box_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      SELECT coalesce(c.pallet_id, b.pallet_id) INTO new_pallet_id
      FROM public.boxes AS b
      LEFT JOIN public.cartons AS c ON c.company_id = b.company_id AND c.id = b.carton_id
      WHERE b.company_id = NEW.company_id AND b.id = NEW.box_id;
    END IF;
  END IF;

  IF (old_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp
        WHERE sp.company_id = old_company_id AND sp.pallet_id = old_pallet_id AND sp.released_at IS NULL
      )) OR (new_pallet_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.shipment_pallets AS sp
        WHERE sp.company_id = new_company_id AND sp.pallet_id = new_pallet_id AND sp.released_at IS NULL
      )) THEN
    RAISE EXCEPTION 'SHIPMENT_CONTENT_LOCKED' USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.prevent_shipped_packaging_mutation() FROM PUBLIC, anon, authenticated;

COMMIT;
