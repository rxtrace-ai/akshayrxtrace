BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.phase44_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_audit_log_id uuid UNIQUE,
  company_id uuid REFERENCES public.companies(id) ON DELETE RESTRICT,
  actor text NOT NULL,
  actor_user_id uuid,
  actor_role text,
  action text NOT NULL,
  status text NOT NULL CHECK(status IN ('success','failed')),
  integration_system text,
  plant_id uuid,
  production_line_id uuid,
  resource_type text,
  resource_id text,
  request_id text,
  previous_state jsonb,
  new_state jsonb,
  error_reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  device_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  search_text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS phase44_audit_company_time_idx
  ON public.phase44_audit_events(company_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS phase44_audit_company_plant_time_idx
  ON public.phase44_audit_events(company_id, plant_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS phase44_audit_company_line_time_idx
  ON public.phase44_audit_events(company_id, production_line_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS phase44_audit_company_actor_time_idx
  ON public.phase44_audit_events(company_id, actor_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS phase44_audit_company_action_time_idx
  ON public.phase44_audit_events(company_id, action, created_at DESC);
CREATE INDEX IF NOT EXISTS phase44_audit_company_request_idx
  ON public.phase44_audit_events(company_id, request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS phase44_audit_company_resource_idx
  ON public.phase44_audit_events(company_id, resource_type, resource_id);
CREATE INDEX IF NOT EXISTS phase44_audit_company_result_time_idx
  ON public.phase44_audit_events(company_id, status, created_at DESC);

CREATE OR REPLACE FUNCTION public.phase44_normalize_audit_insert()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.request_id := coalesce(NEW.request_id, NEW.metadata->>'request_id', gen_random_uuid()::text);
  NEW.resource_type := coalesce(NEW.resource_type, NEW.metadata->>'resource_type');
  NEW.resource_id := coalesce(NEW.resource_id, NEW.metadata->>'resource_id');
  NEW.previous_state := coalesce(NEW.previous_state, NEW.metadata->'previous_state', NEW.metadata->'before_state');
  NEW.new_state := coalesce(NEW.new_state, NEW.metadata->'new_state', NEW.metadata->'after_state');
  IF NEW.actor_user_id IS NULL AND NEW.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    NEW.actor_user_id := NEW.actor::uuid;
  END IF;
  IF NEW.actor_role IS NULL AND NEW.actor_user_id IS NOT NULL THEN
    SELECT CASE WHEN c.user_id=NEW.actor_user_id THEN 'company_admin' ELSE s.role END
      INTO NEW.actor_role
    FROM public.companies c
    LEFT JOIN public.seats s ON s.company_id=c.id AND s.user_id=NEW.actor_user_id AND s.status='active' AND coalesce(s.active,true)=true
    WHERE c.id=NEW.company_id;
  END IF;
  IF NEW.plant_id IS NULL AND coalesce(NEW.metadata->>'plant_id', NEW.metadata->>'plantId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    NEW.plant_id := coalesce(NEW.metadata->>'plant_id', NEW.metadata->>'plantId')::uuid;
  END IF;
  IF NEW.production_line_id IS NULL AND coalesce(NEW.metadata->>'production_line_id', NEW.metadata->>'productionLineId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    NEW.production_line_id := coalesce(NEW.metadata->>'production_line_id', NEW.metadata->>'productionLineId')::uuid;
  END IF;
  NEW.device_metadata := coalesce(NEW.device_metadata, '{}'::jsonb);
  NEW.search_text := coalesce(nullif(NEW.search_text, ''), left(concat_ws(' ', NEW.action, NEW.resource_type, NEW.resource_id, NEW.request_id), 1024));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS phase44_normalize_audit_insert ON public.phase44_audit_events;
CREATE TRIGGER phase44_normalize_audit_insert BEFORE INSERT ON public.phase44_audit_events
FOR EACH ROW EXECUTE FUNCTION public.phase44_normalize_audit_insert();

CREATE OR REPLACE FUNCTION public.phase44_prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'AUDIT_LOGS_ARE_APPEND_ONLY' USING ERRCODE = '55000';
END;
$$;
DROP TRIGGER IF EXISTS phase44_audit_append_only ON public.phase44_audit_events;
CREATE TRIGGER phase44_audit_append_only BEFORE UPDATE OR DELETE ON public.phase44_audit_events
FOR EACH ROW EXECUTE FUNCTION public.phase44_prevent_audit_mutation();

-- Legacy rows are copied once into the Phase 4.4 ledger. The source table is never changed.
INSERT INTO public.phase44_audit_events (
  id, source_audit_log_id, company_id, actor, actor_user_id, actor_role, action, status,
  integration_system, resource_type, resource_id, request_id, previous_state, new_state,
  metadata, device_metadata, search_text, created_at
)
SELECT
  a.id, a.id, a.company_id, a.actor,
  CASE WHEN a.actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN a.actor::uuid ELSE a.performed_by END,
  a.metadata->>'actor_role', a.action, a.status, a.integration_system,
  a.entity_type, a.entity_id, a.correlation_id,
  coalesce(a.before_state_json, a.old_value), coalesce(a.after_state_json, a.new_value),
  coalesce(a.metadata, '{}'::jsonb), '{}'::jsonb,
  left(concat_ws(' ', a.action, a.actor, a.entity_type, a.entity_id, a.integration_system), 1024),
  a.created_at
FROM public.audit_logs a
WHERE NOT EXISTS (
  SELECT 1 FROM public.phase44_audit_events e WHERE e.source_audit_log_id = a.id
)
ON CONFLICT (source_audit_log_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.phase44_safe_audit_state(p_row jsonb)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'status', coalesce(p_row->'status', p_row->'scan_status', p_row->'sync_status', p_row->'outcome'),
    'role', p_row->'role',
    'full_name', p_row->'full_name',
    'active', p_row->'active',
    'plant_id', p_row->'plant_id',
    'production_line_id', p_row->'production_line_id',
    'resource_id', coalesce(p_row->'id', p_row->'shipment_number', p_row->'batch_no', p_row->'event_id'),
    'generation_family', p_row->'generation_family',
    'requested_qty', p_row->'requested_qty',
    'generated_qty', p_row->'generated_qty',
    'failed_qty', p_row->'failed_qty',
    'box_count', p_row->'meta'->'box_count',
    'carton_count', p_row->'meta'->'carton_count',
    'pallet_count', p_row->'meta'->'pallet_count',
    'sku_code', coalesce(p_row->'sku_code_snapshot', p_row->'sku'),
    'batch', coalesce(p_row->'product_batch_snapshot', p_row->'batch'),
    'packaging_level', p_row->'packaging_level',
    'scan_status', p_row->'scan_status',
    'disposition', p_row->'disposition',
    'shipment_number', p_row->'shipment_number',
    'destination_name', p_row->'destination_name',
    'country_code', p_row->'country_code',
    'provider_key', p_row->'provider_key',
    'enabled', p_row->'enabled',
    'connection_status', coalesce(p_row->'connection_status', p_row->'last_connection_status'),
    'is_active', p_row->'is_active',
    'file_type', p_row->'file_type',
    'row_count', p_row->'row_count',
    'accepted_count', p_row->'accepted_count',
    'rejected_count', p_row->'rejected_count',
    'duplicate_count', p_row->'duplicate_count',
    'unknown_count', p_row->'unknown_count',
    'event_type', p_row->'event_type',
    'sync_status', p_row->'sync_status',
    'total_rows', p_row->'total_rows',
    'validated_rows', p_row->'validated_rows',
    'imported_rows', p_row->'imported_rows',
    'duplicate_rows', p_row->'duplicate_rows',
    'skipped_rows', p_row->'skipped_rows',
    'invalid_rows', p_row->'invalid_rows',
    'request_id', p_row->'request_id',
    'reason_code', p_row->'meta'->'reason_code'
  ));
$$;

CREATE OR REPLACE FUNCTION public.phase44_audit_operational_change()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row jsonb;
  v_old jsonb;
  v_new jsonb;
  v_company_id uuid;
  v_plant_id uuid;
  v_line_id uuid;
  v_plant_text text;
  v_line_text text;
  v_resource_id text;
  v_actor_text text;
  v_actor_label text;
  v_actor_id uuid;
  v_actor_role text;
  v_request_id text;
  v_resource_type text := TG_TABLE_NAME;
  v_action text;
  v_result text := 'success';
  v_error_reason text;
  v_state jsonb;
  v_previous jsonb;
  v_metadata jsonb;
  v_search text;
  v_event_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_row := to_jsonb(OLD);
    v_old := public.phase44_safe_audit_state(v_row);
    v_new := NULL;
  ELSE
    v_row := to_jsonb(NEW);
    v_old := CASE WHEN TG_OP = 'UPDATE' THEN public.phase44_safe_audit_state(to_jsonb(OLD)) ELSE NULL END;
    v_new := public.phase44_safe_audit_state(v_row);
  END IF;

  IF TG_OP = 'UPDATE' AND to_jsonb(OLD) = to_jsonb(NEW) THEN RETURN NEW; END IF;
  v_company_id := nullif(v_row->>'company_id', '')::uuid;
  IF v_company_id IS NULL AND TG_TABLE_NAME = 'companies' THEN
    v_company_id := nullif(v_row->>'id', '')::uuid;
  END IF;
  IF v_company_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  v_plant_text := nullif(coalesce(v_row->>'plant_id', v_row#>>'{metadata,plant_id}', v_row#>>'{metadata,plantId}', v_row#>>'{payload,rxtrace:plantId}'), '');
  v_line_text := nullif(coalesce(v_row->>'production_line_id', v_row#>>'{metadata,production_line_id}', v_row#>>'{metadata,productionLineId}'), '');
  IF v_plant_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_plant_id := v_plant_text::uuid; END IF;
  IF v_line_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_line_id := v_line_text::uuid; END IF;
  IF TG_TABLE_NAME = 'traceability_events' AND TG_OP = 'INSERT'
     AND v_row->>'event_type' = 'aggregation' AND v_line_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME IN ('aggregation_scan_events','aggregation_session_events') AND nullif(v_row->>'session_id','') IS NOT NULL THEN
    SELECT a.plant_id, a.production_line_id INTO v_plant_id, v_line_id
    FROM public.aggregation_sessions a
    WHERE a.company_id = v_company_id AND a.id = (v_row->>'session_id')::uuid;
  ELSIF TG_TABLE_NAME = 'offline_sync_events' AND nullif(v_row->>'server_session_id','') IS NOT NULL THEN
    SELECT a.plant_id, a.production_line_id INTO v_plant_id, v_line_id
    FROM public.aggregation_sessions a
    WHERE a.company_id = v_company_id AND a.id = (v_row->>'server_session_id')::uuid;
  ELSIF TG_TABLE_NAME = 'offline_sync_events' AND nullif(v_row->>'handset_id','') IS NOT NULL THEN
    SELECT h.plant_id, h.production_line_id INTO v_plant_id, v_line_id
    FROM public.handsets h
    WHERE h.company_id = v_company_id AND h.id = (v_row->>'handset_id')::uuid;
  ELSIF TG_TABLE_NAME = 'shipment_pallets' AND nullif(v_row->>'shipment_id','') IS NOT NULL THEN
    SELECT s.plant_id, s.production_line_id INTO v_plant_id, v_line_id
    FROM public.shipments s
    WHERE s.company_id = v_company_id AND s.id = (v_row->>'shipment_id')::uuid;
  ELSIF TG_TABLE_NAME = 'print_manifests' AND nullif(v_row->>'generation_batch_id','') IS NOT NULL THEN
    SELECT coalesce(v_plant_id, b.plant_id), b.production_line_id INTO v_plant_id, v_line_id
    FROM public.code_generation_batches b
    WHERE b.company_id = v_company_id AND b.id = (v_row->>'generation_batch_id')::uuid;
  ELSIF TG_TABLE_NAME = 'regulatory_export_manifests' AND nullif(v_row->>'shipment_id','') IS NOT NULL THEN
    SELECT s.plant_id, s.production_line_id INTO v_plant_id, v_line_id
    FROM public.shipments s
    WHERE s.company_id = v_company_id AND s.id = (v_row->>'shipment_id')::uuid;
  ELSIF TG_TABLE_NAME = 'regulatory_import_sessions' AND nullif(v_row->>'source_export_id','') IS NOT NULL THEN
    SELECT s.plant_id, s.production_line_id INTO v_plant_id, v_line_id
    FROM public.regulatory_export_manifests m
    LEFT JOIN public.shipments s ON s.company_id=m.company_id AND s.id=m.shipment_id
    WHERE m.company_id = v_company_id AND m.id = (v_row->>'source_export_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('print_manifest_events') AND nullif(v_row->>'manifest_id','') IS NOT NULL THEN
    SELECT p.plant_id INTO v_plant_id
    FROM public.print_manifests p
    WHERE p.company_id = v_company_id AND p.id = (v_row->>'manifest_id')::uuid;
  ELSIF TG_TABLE_NAME IN ('regulatory_export_events','regulatory_export_downloads') AND nullif(v_row->>'manifest_id','') IS NOT NULL THEN
    SELECT s.plant_id, s.production_line_id INTO v_plant_id, v_line_id
    FROM public.regulatory_export_manifests m
    LEFT JOIN public.shipments s ON s.company_id=m.company_id AND s.id=m.shipment_id
    WHERE m.company_id = v_company_id AND m.id = (v_row->>'manifest_id')::uuid;
  END IF;

  v_resource_id := coalesce(v_row->>'id', v_row->>'shipment_number', v_row->>'batch_no', v_row->>'event_id', v_row->>'session_id');
  v_actor_text := coalesce(v_row->>'actor_id', v_row->>'actor', v_row->>'created_by', v_row->>'updated_by', v_row->>'requested_by', v_row->>'submitted_by', v_row->>'downloaded_by', v_row->>'received_by', v_row->>'dispatched_by');
  IF v_actor_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_actor_id := v_actor_text::uuid;
    SELECT CASE WHEN c.user_id = v_actor_id THEN 'company_admin' ELSE s.role END,
      nullif(s.full_name, '')
      INTO v_actor_role, v_actor_label
    FROM public.companies c
    LEFT JOIN public.seats s ON s.company_id=c.id AND s.user_id=v_actor_id AND s.status='active' AND coalesce(s.active,true)=true
    WHERE c.id=v_company_id;
  END IF;
  v_request_id := coalesce(v_row->>'request_id', v_row->>'correlation_id', v_row->>'event_id', v_row->>'idempotency_key', gen_random_uuid()::text);
  v_event_status := lower(coalesce(v_row->>'status', v_row->>'scan_status', v_row->>'sync_status', v_row->>'connection_status', v_row->>'last_connection_status', v_row->>'outcome', ''));

  v_action := CASE
    WHEN TG_TABLE_NAME = 'seats' AND TG_OP='UPDATE' AND (to_jsonb(OLD)->>'role') IS DISTINCT FROM (to_jsonb(NEW)->>'role') THEN 'user.role.changed'
    WHEN TG_TABLE_NAME = 'seats' THEN 'user.seat.' || lower(coalesce(v_row->>'status', lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'seat_invitations' THEN 'user.invitation.' || lower(coalesce(v_row->>'status', lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'seat_plant_assignments' THEN 'user.plant_assignment.' || lower(coalesce(v_row->>'status', lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'seat_line_assignments' THEN 'user.line_assignment.' || lower(coalesce(v_row->>'status', lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'plants' THEN 'plant.' || CASE WHEN TG_OP='INSERT' THEN 'created' ELSE lower(coalesce(v_row->>'status', lower(TG_OP))) END
    WHEN TG_TABLE_NAME = 'plant_production_lines' THEN 'production_line.' || CASE WHEN TG_OP='INSERT' THEN 'created' WHEN lower(coalesce(v_row->>'is_active','true'))='false' THEN 'deactivated' ELSE 'updated' END
    WHEN TG_TABLE_NAME IN ('skus','unit_sku_master') THEN 'sku.' || lower(TG_OP)
    WHEN TG_TABLE_NAME = 'code_generation_batches' THEN 'generation.' || lower(coalesce(v_row->>'generation_family','unknown')) || '.' || CASE
      WHEN v_event_status IN ('failed','partial_failed') THEN v_event_status
      WHEN v_event_status IN ('success') THEN 'completed'
      ELSE lower(TG_OP) END
    WHEN TG_TABLE_NAME = 'aggregation_scan_events' THEN 'aggregation.scan.' || lower(coalesce(v_row->>'scan_status','unknown'))
    WHEN TG_TABLE_NAME = 'aggregation_session_events' THEN 'aggregation.session.' || lower(coalesce(v_row->>'action','transitioned'))
    WHEN TG_TABLE_NAME = 'aggregation_sessions' THEN 'aggregation.session.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'traceability_events' AND v_row->>'event_type'='aggregation' AND upper(coalesce(v_row#>>'{payload,action}',''))='DELETE' THEN 'aggregation.deaggregated'
    WHEN TG_TABLE_NAME = 'traceability_events' AND v_row->>'event_type'='aggregation' THEN 'aggregation.completed'
    WHEN TG_TABLE_NAME = 'traceability_events' THEN 'epcis.business_event.' || lower(coalesce(v_row->>'event_type','event'))
    WHEN TG_TABLE_NAME = 'label_dispositions' THEN 'printing.' || lower(coalesce(v_row->>'disposition','label_disposition'))
    WHEN TG_TABLE_NAME = 'print_manifest_events' THEN 'printing.' || lower(coalesce(v_row->>'status','event'))
    WHEN TG_TABLE_NAME = 'print_manifests' THEN 'printing.job.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'shipments' AND TG_OP='INSERT' THEN 'shipment.created'
    WHEN TG_TABLE_NAME = 'shipments' AND v_event_status='dispatched' THEN 'shipment.dispatched'
    WHEN TG_TABLE_NAME = 'shipments' AND v_event_status='received' THEN 'shipment.received'
    WHEN TG_TABLE_NAME = 'shipments' THEN 'shipment.' || lower(TG_OP)
    WHEN TG_TABLE_NAME = 'shipment_pallets' THEN 'shipment.pallet.' || CASE WHEN nullif(v_row->>'released_at','') IS NULL THEN 'added' ELSE 'released' END
    WHEN TG_TABLE_NAME = 'regulatory_export_manifests' THEN 'regulatory.export.' || lower(coalesce(v_row->>'file_type','file')) || '.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'regulatory_export_events' THEN 'regulatory.export.' || lower(coalesce(v_row->>'event_type','event'))
    WHEN TG_TABLE_NAME = 'regulatory_export_downloads' THEN 'regulatory.export.downloaded'
    WHEN TG_TABLE_NAME = 'regulatory_import_sessions' THEN 'regulatory.import.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'regulatory_transactions' THEN 'regulatory.transaction.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'offline_sync_events' THEN 'offline.sync.' || lower(coalesce(v_row->>'sync_status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'erp_import_sessions' THEN 'erp.import.' || lower(coalesce(v_row->>'import_type','unknown')) || '.' || lower(coalesce(v_row->>'status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'regulatory_integrations' THEN 'regulatory.integration.' || lower(coalesce(v_row->>'connection_status',lower(TG_OP)))
    WHEN TG_TABLE_NAME = 'print_printer_profiles' THEN 'printing.printer.' || lower(coalesce(v_row->>'last_connection_status',lower(TG_OP)))
    WHEN TG_TABLE_NAME IN ('regulatory_adapter_profiles','regulatory_file_profiles') THEN 'regulatory.profile.' || lower(TG_OP)
    ELSE lower(TG_TABLE_NAME) || '.' || lower(TG_OP)
  END;

  IF v_event_status IN ('failed','error','rejected','partial_failed','conflict','duplicate','wrong_level','wrong_batch','invalid') THEN
    v_result := 'failed';
    v_error_reason := CASE
      WHEN nullif(v_row->>'rejection_code','') IS NOT NULL THEN left(v_row->>'rejection_code', 120)
      WHEN v_event_status='duplicate' THEN 'Duplicate operation was detected.'
      WHEN v_event_status IN ('wrong_level','wrong_batch','invalid') THEN 'Validation rejected the operation.'
      ELSE 'The operation did not complete successfully.'
    END;
  END IF;

  v_state := v_new;
  v_previous := v_old;
  v_metadata := jsonb_strip_nulls(jsonb_build_object(
    'generation_family', v_row->>'generation_family',
    'sku_code', coalesce(v_row->>'sku_code_snapshot', v_row->>'sku'),
    'batch', coalesce(v_row->>'product_batch_snapshot', v_row->>'batch'),
    'generated_qty', v_row->>'generated_qty', 'failed_qty', v_row->>'failed_qty',
    'box_count', v_row#>>'{meta,box_count}', 'carton_count', v_row#>>'{meta,carton_count}', 'pallet_count', v_row#>>'{meta,pallet_count}',
    'packaging_level', v_row->>'packaging_level', 'scan_status', v_row->>'scan_status',
    'shipment_number', v_row->>'shipment_number', 'file_type', v_row->>'file_type',
    'country_code', v_row->>'country_code', 'provider_key', v_row->>'provider_key',
    'connection_status', coalesce(v_row->>'connection_status', v_row->>'last_connection_status'),
    'row_count', v_row->>'row_count', 'accepted_count', v_row->>'accepted_count',
    'rejected_count', v_row->>'rejected_count', 'duplicate_count', v_row->>'duplicate_count',
    'unknown_count', v_row->>'unknown_count', 'event_type', v_row->>'event_type',
    'sync_status', v_row->>'sync_status', 'status', v_event_status,
    'total_rows', v_row->>'total_rows', 'validated_rows', v_row->>'validated_rows',
    'imported_rows', v_row->>'imported_rows', 'duplicate_rows', v_row->>'duplicate_rows',
    'skipped_rows', v_row->>'skipped_rows', 'invalid_rows', v_row->>'invalid_rows'
  ));
  v_search := left(concat_ws(' ', v_action, v_resource_id, v_row->>'shipment_number', v_row->>'sku_code_snapshot', v_row->>'product_batch_snapshot', v_row->>'batch', v_row->>'serial', v_row->>'sscc', v_row->>'code', v_row->>'event_id'), 1024);

  INSERT INTO public.phase44_audit_events(
    company_id, actor, actor_user_id, actor_role, action, status, integration_system,
    plant_id, production_line_id, resource_type, resource_id, request_id,
    previous_state, new_state, error_reason, metadata, device_metadata, search_text, created_at
  ) VALUES (
    v_company_id, coalesce(v_actor_label, v_actor_text, 'system'), v_actor_id, v_actor_role, v_action, v_result,
    CASE WHEN TG_TABLE_NAME LIKE 'regulatory_%' THEN coalesce(v_row->>'provider_key', v_row->>'country_code') ELSE NULL END,
    v_plant_id, v_line_id, v_resource_type, v_resource_id, v_request_id,
    v_previous, v_state, v_error_reason, v_metadata,
    jsonb_strip_nulls(jsonb_build_object('device_id', v_row->>'device_id', 'handset_id', v_row->>'handset_id')),
    v_search, coalesce(
      nullif(v_row->>'event_time','')::timestamptz,
      CASE WHEN TG_OP='INSERT' THEN nullif(v_row->>'created_at','')::timestamptz ELSE nullif(v_row->>'updated_at','')::timestamptz END,
      now()
    )
  );
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'plants','plant_production_lines','seats','seat_invitations','seat_plant_assignments','seat_line_assignments',
    'skus','unit_sku_master','code_generation_batches','aggregation_sessions','aggregation_scan_events','aggregation_session_events','traceability_events',
    'label_dispositions','print_manifests','print_manifest_events','shipments','regulatory_export_manifests',
    'regulatory_export_events','regulatory_export_downloads','regulatory_import_sessions','regulatory_transactions',
    'offline_sync_events','erp_import_sessions','shipment_pallets','regulatory_adapter_profiles','regulatory_file_profiles',
    'regulatory_integrations','print_printer_profiles'
  ] LOOP
    IF to_regclass('public.' || table_name) IS NOT NULL THEN
      EXECUTE format('DROP TRIGGER IF EXISTS phase44_audit_change ON public.%I', table_name);
      EXECUTE format('CREATE TRIGGER phase44_audit_change AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.phase44_audit_operational_change()', table_name);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.phase44_operational_summary(
  p_company_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_plant_ids uuid[] DEFAULT '{}'::uuid[],
  p_line_ids uuid[] DEFAULT '{}'::uuid[],
  p_include_company_scope boolean DEFAULT false,
  p_filter_plant_id uuid DEFAULT NULL,
  p_filter_line_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE result jsonb;
BEGIN
  IF p_company_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_from > p_to OR p_to - p_from > interval '90 days' THEN
    RAISE EXCEPTION 'INVALID_REPORT_SCOPE' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id=p_company_id) THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  WITH scoped AS (
    SELECT * FROM public.phase44_audit_events a
    WHERE a.company_id=p_company_id AND a.created_at >= p_from AND a.created_at <= p_to
      AND (p_include_company_scope OR a.plant_id = ANY(coalesce(p_plant_ids,'{}'::uuid[])) OR a.production_line_id = ANY(coalesce(p_line_ids,'{}'::uuid[])))
      AND (p_filter_plant_id IS NULL OR a.plant_id=p_filter_plant_id)
      AND (p_filter_line_id IS NULL OR a.production_line_id=p_filter_line_id)
  ), counts AS (
    SELECT
      coalesce(sum(CASE WHEN action LIKE 'generation.unit.%' AND action='generation.unit.completed' AND (new_state->>'generated_qty') ~ '^[0-9]+$' THEN (new_state->>'generated_qty')::bigint ELSE 0 END),0) AS units,
      coalesce(sum(CASE WHEN action LIKE 'generation.sscc.%' AND action='generation.sscc.completed' AND (new_state->>'generated_qty') ~ '^[0-9]+$' THEN (new_state->>'generated_qty')::bigint ELSE 0 END),0) AS sscc,
      coalesce(sum(CASE WHEN action='generation.sscc.completed' AND (new_state->>'box_count') ~ '^[0-9]+$' THEN (new_state->>'box_count')::bigint ELSE 0 END),0) AS boxes,
      coalesce(sum(CASE WHEN action='generation.sscc.completed' AND (new_state->>'carton_count') ~ '^[0-9]+$' THEN (new_state->>'carton_count')::bigint ELSE 0 END),0) AS cartons,
      coalesce(sum(CASE WHEN action='generation.sscc.completed' AND (new_state->>'pallet_count') ~ '^[0-9]+$' THEN (new_state->>'pallet_count')::bigint ELSE 0 END),0) AS pallets,
      count(*) FILTER (WHERE status='failed') AS failed,
      count(*) FILTER (WHERE action='aggregation.scan.duplicate') AS duplicates,
      count(*) FILTER (WHERE new_state->>'reason_code'='duplicate_serial') AS duplicate_serials,
      count(*) FILTER (WHERE action IN ('printing.reprint_requested','printing.job.reprinted')) AS reprints,
      count(*) FILTER (WHERE action LIKE 'aggregation.scan.%' AND status='success') AS accepted_scans,
      count(*) FILTER (WHERE action LIKE 'aggregation.scan.%' AND status='failed') AS rejected_scans,
      count(*) FILTER (WHERE action LIKE 'aggregation.session.%') AS aggregation_sessions,
      count(*) FILTER (WHERE action LIKE 'printing.job.%') AS print_jobs,
      count(*) FILTER (WHERE action='printing.printed') AS successful_prints,
      count(*) FILTER (WHERE action LIKE 'printing.job.%' AND status='failed') AS failed_prints,
      count(*) FILTER (WHERE action='printing.printer.connected') AS printer_connected,
      count(*) FILTER (WHERE action='printing.printer.failed') AS printer_failed,
      count(*) FILTER (WHERE action='printing.printer.offline') AS printer_offline,
      count(*) FILTER (WHERE action='printing.damaged') AS damaged_labels,
      count(*) FILTER (WHERE action='printing.rejected') AS rejected_labels,
      count(*) FILTER (WHERE action='shipment.created') AS shipments_created,
      count(*) FILTER (WHERE action='shipment.dispatched') AS shipments_dispatched,
      count(*) FILTER (WHERE action='shipment.received') AS shipments_received,
      count(*) FILTER (WHERE action LIKE 'regulatory.export.%') AS regulatory_exports,
      count(*) FILTER (WHERE action='regulatory.export.downloaded') AS files_downloaded,
      count(*) FILTER (WHERE action LIKE 'regulatory.import.%') AS imports,
      count(*) FILTER (WHERE action IN ('ERP_UNIT_INGEST','ERP_SSCC_INGEST') AND status='failed' OR action IN ('erp.import.unit.failed','erp.import.sscc.failed')) AS failed_erp,
      count(*) FILTER (WHERE action LIKE 'regulatory.export.%' AND status='failed' OR action LIKE 'regulatory.import.%' AND status='failed') AS reconciliation_failures,
      count(*) FILTER (WHERE action='offline.sync.failed' OR action='offline.sync.conflict') AS offline_failures,
      count(*) FILTER (WHERE action='permission.denied') AS permission_denials,
      count(*) FILTER (WHERE action LIKE 'regulatory.export.epcis_1_2_xml.%') AS epcis_12_exports,
      count(*) FILTER (WHERE action LIKE 'regulatory.export.epcis_2_jsonld.%') AS epcis_20_exports,
      count(*) FILTER (WHERE action LIKE 'regulatory.export.trusttags_csv.%') AS trusttags_exports,
      count(*) FILTER (WHERE new_state->>'reason_code'='invalid_gtin') AS invalid_gtins,
      count(*) FILTER (WHERE new_state->>'reason_code'='missing_batch') AS missing_batches,
      coalesce(sum(CASE WHEN action LIKE 'regulatory.import.%' AND (new_state->>'accepted_count') ~ '^[0-9]+$' THEN (new_state->>'accepted_count')::bigint ELSE 0 END),0) AS accepted_records,
      coalesce(sum(CASE WHEN action LIKE 'regulatory.import.%' AND (new_state->>'rejected_count') ~ '^[0-9]+$' THEN (new_state->>'rejected_count')::bigint ELSE 0 END),0) AS rejected_records,
      coalesce(sum(CASE WHEN action LIKE 'regulatory.import.%' AND (new_state->>'duplicate_count') ~ '^[0-9]+$' THEN (new_state->>'duplicate_count')::bigint ELSE 0 END),0) AS duplicate_records,
      count(*) FILTER (WHERE status='failed' OR action='permission.denied' OR action='aggregation.scan.duplicate') AS exceptions
    FROM scoped
  )
  SELECT jsonb_build_object(
    'production', jsonb_build_object('units_generated',units,'boxes_generated',boxes,'cartons_generated',cartons,'pallets_generated',pallets,'sscc_generated',sscc,'failed_requests',failed,'duplicate_attempts',duplicates+duplicate_serials,'reprints',reprints),
    'aggregation', jsonb_build_object('accepted_scans',accepted_scans,'rejected_scans',rejected_scans,'sessions',aggregation_sessions,'duplicate_attempts',duplicates),
    'printing', jsonb_build_object('print_jobs',print_jobs,'successful_prints',successful_prints,'failed_prints',failed_prints,'damaged_labels',damaged_labels,'reprints',reprints,'printer_availability',concat(printer_connected,' connected; ',printer_failed,' failed; ',printer_offline,' offline events'),'local_agent_status','not_reported'),
    'shipments', jsonb_build_object('created',shipments_created,'dispatched',shipments_dispatched,'received',shipments_received,'pending',greatest(shipments_created-shipments_dispatched,0),'incomplete_pallets','not_reported','reconciliation_failures',reconciliation_failures),
    'regulatory', jsonb_build_object('trusttags_files',trusttags_exports,'epcis_12_exports',epcis_12_exports,'epcis_20_exports',epcis_20_exports,'files_downloaded',files_downloaded,'response_imports',imports,'accepted_records',accepted_records,'rejected_records',rejected_records,'pending_reconciliation','not_reported'),
    'exceptions', jsonb_build_object('failed_operations',failed,'permission_denials',permission_denials,'duplicate_attempts',duplicates+duplicate_serials,'rejected_scans',rejected_scans,'failed_offline_syncs',offline_failures,'failed_erp_imports',failed_erp,'invalid_gtins',invalid_gtins,'missing_batches',missing_batches,'incomplete_hierarchies','not_reported','total',exceptions+duplicate_serials)
  ) INTO result FROM counts;
  RETURN result;
END;
$$;

REVOKE ALL ON FUNCTION public.phase44_operational_summary(uuid,timestamptz,timestamptz,uuid[],uuid[],boolean,uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase44_operational_summary(uuid,timestamptz,timestamptz,uuid[],uuid[],boolean,uuid,uuid) TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE ON public.phase44_audit_events FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.phase44_audit_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.phase44_audit_events TO service_role;
ALTER TABLE public.phase44_audit_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS phase44_service_role_audit_events ON public.phase44_audit_events;
CREATE POLICY phase44_service_role_audit_events
  ON public.phase44_audit_events
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

COMMENT ON TABLE public.phase44_audit_events IS 'Phase 4.4 append-only tenant activity ledger. Legacy audit rows are copied with source ids; new events are INSERT-only.';

COMMIT;
