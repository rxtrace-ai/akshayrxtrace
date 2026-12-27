BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS sku_code_snapshot text,
  ADD COLUMN IF NOT EXISTS product_batch_snapshot text,
  ADD COLUMN IF NOT EXISTS packaging_level text,
  ADD COLUMN IF NOT EXISTS generation_batch_ids uuid[];

ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_packaging_level_check;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_packaging_level_check
  CHECK (packaging_level IS NULL OR packaging_level IN ('unit','box','carton','pallet'));

COMMIT;
