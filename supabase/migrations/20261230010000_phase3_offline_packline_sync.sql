BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.aggregation_sessions
  ADD COLUMN IF NOT EXISTS offline_session_id text,
  ADD COLUMN IF NOT EXISTS expected_sku_code text;

CREATE UNIQUE INDEX IF NOT EXISTS aggregation_sessions_company_offline_session_key
  ON public.aggregation_sessions(company_id, offline_session_id)
  WHERE offline_session_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.offline_sync_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  event_id text NOT NULL,
  local_session_id text,
  server_session_id uuid,
  event_type text NOT NULL CHECK (event_type IN ('aggregation_session_start','aggregation_scan','aggregation_session_complete','shipment_transition')),
  entity_id text,
  request_hash text NOT NULL,
  request_payload jsonb NOT NULL,
  response_payload jsonb,
  sync_status text NOT NULL DEFAULT 'processing' CHECK (sync_status IN ('processing','synced','failed','conflict')),
  attempt_count integer NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  last_error text,
  actor_id uuid,
  handset_id uuid,
  device_id text,
  occurred_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (company_id, event_id),
  FOREIGN KEY (company_id, server_session_id)
    REFERENCES public.aggregation_sessions(company_id, id) ON DELETE SET NULL (server_session_id)
);

CREATE INDEX IF NOT EXISTS offline_sync_events_company_status_time_idx
  ON public.offline_sync_events(company_id, sync_status, occurred_at);
CREATE INDEX IF NOT EXISTS offline_sync_events_company_session_time_idx
  ON public.offline_sync_events(company_id, local_session_id, occurred_at)
  WHERE local_session_id IS NOT NULL;

ALTER TABLE public.offline_sync_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.offline_sync_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.offline_sync_events TO service_role;

COMMENT ON TABLE public.offline_sync_events IS
  'Tenant-scoped idempotency and audit records for browser and handset offline pack-line event synchronization.';
COMMENT ON COLUMN public.offline_sync_events.event_id IS
  'Stable client-generated idempotency key. Replays with the same key and payload return the original server outcome.';

DO $$
BEGIN
  IF to_regprocedure('public.transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamptz)') IS NOT NULL THEN
    EXECUTE 'ALTER FUNCTION public.transition_shipment_with_event(uuid, uuid, text, text, jsonb, uuid, timestamptz) SET search_path = pg_catalog, public, extensions, pg_temp';
  END IF;
END $$;

COMMIT;
