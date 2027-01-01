ALTER TABLE public.aggregation_scan_events
  ADD COLUMN IF NOT EXISTS previous_scan_status text,
  ADD COLUMN IF NOT EXISTS correction_reason text,
  ADD COLUMN IF NOT EXISTS correction_request_id text,
  ADD COLUMN IF NOT EXISTS corrected_by uuid,
  ADD COLUMN IF NOT EXISTS corrected_at timestamptz;

ALTER TABLE public.aggregation_scan_events
  DROP CONSTRAINT IF EXISTS aggregation_scan_events_scan_status_check;
ALTER TABLE public.aggregation_scan_events
  ADD CONSTRAINT aggregation_scan_events_scan_status_check
  CHECK (scan_status IN ('accepted','duplicate','wrong_level','wrong_batch','incompatible','already_aggregated','invalid','corrected'));

CREATE UNIQUE INDEX IF NOT EXISTS aggregation_scan_events_correction_request_key
  ON public.aggregation_scan_events(company_id, session_id, correction_request_id)
  WHERE correction_request_id IS NOT NULL;
