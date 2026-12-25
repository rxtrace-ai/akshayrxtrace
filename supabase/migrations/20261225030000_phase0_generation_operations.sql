BEGIN;
SET LOCAL lock_timeout = '5s';

-- A claim is never automatically expired: a timed-out worker may have committed.
-- request_id is also used by code_generation_batches and entitlement request IDs.
-- This ledger does not replace the pending atomic quota/compensation contract.
CREATE TABLE public.generation_operations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id),
  actor_id uuid NOT NULL,
  endpoint text NOT NULL CHECK (endpoint IN ('unit_create', 'sscc_generate')),
  request_id text NOT NULL CHECK (length(request_id) BETWEEN 1 AND 128),
  request_hash text NOT NULL,
  state text NOT NULL DEFAULT 'processing' CHECK (state IN ('processing', 'completed')),
  response_status integer,
  response_json jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (company_id, request_id),
  CHECK ((state = 'processing' AND response_status IS NULL AND response_json IS NULL AND completed_at IS NULL)
    OR (state = 'completed' AND response_status IS NOT NULL AND response_status BETWEEN 200 AND 599 AND response_json IS NOT NULL AND completed_at IS NOT NULL))
);
ALTER TABLE public.generation_operations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.generation_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.generation_operations TO service_role;
COMMIT;
