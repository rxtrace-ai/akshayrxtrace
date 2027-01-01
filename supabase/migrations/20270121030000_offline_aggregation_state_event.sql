BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.offline_sync_events
  DROP CONSTRAINT IF EXISTS offline_sync_events_event_type_check;

ALTER TABLE public.offline_sync_events
  ADD CONSTRAINT offline_sync_events_event_type_check
  CHECK (event_type IN (
    'aggregation_session_start',
    'aggregation_scan',
    'aggregation_session_state',
    'aggregation_session_complete',
    'shipment_transition'
  ));

COMMIT;
