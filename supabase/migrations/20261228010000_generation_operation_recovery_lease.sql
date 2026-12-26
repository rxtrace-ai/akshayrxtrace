BEGIN;
SET LOCAL lock_timeout = '5s';

-- Existing claims retain NULL so their original created_at remains the stale clock.
-- A recovery worker compares and sets this timestamp before any generation work.
ALTER TABLE public.generation_operations
  ADD COLUMN IF NOT EXISTS lease_at timestamptz;

ALTER TABLE public.generation_operations
  DROP CONSTRAINT generation_operations_state_check,
  ADD CONSTRAINT generation_operations_state_check
    CHECK (state IN ('processing', 'completed', 'failed'));

ALTER TABLE public.generation_operations
  DROP CONSTRAINT generation_operations_check,
  ADD CONSTRAINT generation_operations_check CHECK (
    (state IN ('processing', 'failed') AND response_status IS NULL AND response_json IS NULL AND completed_at IS NULL)
    OR (state = 'completed' AND response_status BETWEEN 200 AND 599 AND response_json IS NOT NULL AND completed_at IS NOT NULL)
  );

COMMENT ON COLUMN public.generation_operations.lease_at IS
  'Last successful generation claim or stale recovery. NULL on pre-recovery claims; created_at is their stale clock.';

COMMIT;
