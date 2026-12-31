BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.generation_operations
  ADD COLUMN IF NOT EXISTS request_body jsonb,
  ADD COLUMN IF NOT EXISTS reconciliation_checked_at timestamptz;

COMMENT ON COLUMN public.generation_operations.request_body IS
  'Validated original generation request body used for safe background evidence reconciliation; NULL for claims created before this column existed.';
COMMENT ON COLUMN public.generation_operations.reconciliation_checked_at IS
  'Last background evidence check for an unresolved processing operation.';

COMMIT;
