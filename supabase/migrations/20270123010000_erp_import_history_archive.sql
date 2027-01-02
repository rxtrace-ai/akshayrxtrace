BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.erp_import_sessions
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid,
  ADD COLUMN IF NOT EXISTS restored_at timestamptz,
  ADD COLUMN IF NOT EXISTS restored_by uuid;

ALTER TABLE public.print_manifests
  ADD COLUMN IF NOT EXISTS import_session_id uuid;
ALTER TABLE public.print_manifests DROP CONSTRAINT IF EXISTS print_manifests_import_session_tenant;
ALTER TABLE public.print_manifests ADD CONSTRAINT print_manifests_import_session_tenant
  FOREIGN KEY (company_id, import_session_id)
  REFERENCES public.erp_import_sessions(company_id, id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS erp_import_sessions_company_active_history_idx
  ON public.erp_import_sessions(company_id, created_at DESC)
  WHERE import_type = 'unit' AND status = 'completed' AND archived_at IS NULL;

CREATE OR REPLACE FUNCTION public.phase_set_erp_import_archive_state(
  p_company_id uuid,
  p_session_id uuid,
  p_action text,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $function$
DECLARE
  v_session public.erp_import_sessions%ROWTYPE;
  v_accepted integer;
  v_assigned integer;
  v_previous_archived_at timestamptz;
  v_archived boolean;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('archive', 'restore') OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_IMPORT_ARCHIVE_ACTION';
  END IF;

  SELECT * INTO v_session
  FROM public.erp_import_sessions
  WHERE company_id = p_company_id AND id = p_session_id
  FOR UPDATE;
  IF NOT FOUND OR v_session.import_type <> 'unit' OR v_session.status <> 'completed' THEN
    RAISE EXCEPTION 'COMPLETED_UNIT_IMPORT_REQUIRED';
  END IF;

  IF p_action = 'restore' THEN
    IF v_session.archived_at IS NULL THEN RAISE EXCEPTION 'IMPORT_NOT_ARCHIVED'; END IF;
    v_previous_archived_at := v_session.archived_at;
    UPDATE public.erp_import_sessions
    SET archived_at = NULL, archived_by = NULL, restored_at = now(), restored_by = p_actor_id, updated_at = now()
    WHERE company_id = p_company_id AND id = p_session_id;
    INSERT INTO public.phase44_audit_events(
      company_id, actor, actor_user_id, actor_role, action, status, integration_system,
      resource_type, resource_id, previous_state, new_state, metadata, search_text
    ) VALUES (
      p_company_id, p_actor_id::text, p_actor_id, 'company_admin', 'ERP_IMPORT_RESTORED', 'success', 'ERP',
      'erp_import_session', p_session_id::text,
      jsonb_build_object('archived_at', v_previous_archived_at),
      jsonb_build_object('archived', false),
      jsonb_build_object('import_session_id', p_session_id, 'action', 'restore', 'actor_user_id', p_actor_id),
      'ERP_IMPORT_RESTORED erp_import_session ' || p_session_id::text
    );
    RETURN jsonb_build_object('session_id', p_session_id, 'archived', false);
  END IF;

  IF v_session.archived_at IS NOT NULL THEN RAISE EXCEPTION 'IMPORT_ALREADY_ARCHIVED'; END IF;
  SELECT count(*)::integer INTO v_accepted
  FROM public.erp_import_session_labels
  WHERE company_id = p_company_id AND import_session_id = p_session_id;
  IF v_accepted = 0 THEN RAISE EXCEPTION 'IMPORT_HAS_NO_ACCEPTED_LABELS'; END IF;

  SELECT count(*)::integer INTO v_assigned
  FROM public.erp_import_session_labels imported
  WHERE imported.company_id = p_company_id AND imported.import_session_id = p_session_id
    AND EXISTS (
      SELECT 1
      FROM public.shipments shipment
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(shipment.content_snapshot->'pallets') = 'array'
          THEN shipment.content_snapshot->'pallets' ELSE '[]'::jsonb END
      ) AS pallet(value)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(pallet.value->'cartons') = 'array'
          THEN pallet.value->'cartons' ELSE '[]'::jsonb END
      ) AS carton(value)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(carton.value->'boxes') = 'array'
          THEN carton.value->'boxes' ELSE '[]'::jsonb END
      ) AS box(value)
      WHERE shipment.company_id = p_company_id
        AND jsonb_typeof(box.value->'unitIds') = 'array'
        AND box.value->'unitIds' ? imported.label_unit_id::text
    );
  IF v_assigned <> v_accepted THEN RAISE EXCEPTION 'IMPORT_UNITS_NOT_ALL_ASSIGNED_TO_SHIPMENTS'; END IF;

  UPDATE public.erp_import_sessions
  SET archived_at = now(), archived_by = p_actor_id, restored_at = NULL, restored_by = NULL, updated_at = now()
  WHERE company_id = p_company_id AND id = p_session_id;
  INSERT INTO public.phase44_audit_events(
    company_id, actor, actor_user_id, actor_role, action, status, integration_system,
    resource_type, resource_id, previous_state, new_state, metadata, search_text
  ) VALUES (
    p_company_id, p_actor_id::text, p_actor_id, 'company_admin', 'ERP_IMPORT_ARCHIVED', 'success', 'ERP',
    'erp_import_session', p_session_id::text,
    jsonb_build_object('archived', false),
    jsonb_build_object('archived', true, 'accepted_count', v_accepted, 'assigned_count', v_assigned),
    jsonb_build_object('import_session_id', p_session_id, 'action', 'archive', 'accepted_count', v_accepted, 'assigned_count', v_assigned, 'actor_user_id', p_actor_id),
    'ERP_IMPORT_ARCHIVED erp_import_session ' || p_session_id::text
  );
  RETURN jsonb_build_object('session_id', p_session_id, 'archived', true, 'accepted_count', v_accepted, 'assigned_count', v_assigned);
END
$function$;

REVOKE ALL ON FUNCTION public.phase_set_erp_import_archive_state(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.phase_set_erp_import_archive_state(uuid, uuid, text, uuid) TO service_role;

COMMIT;
