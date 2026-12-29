BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.regulatory_integrations
  DROP CONSTRAINT IF EXISTS regulatory_integrations_mode_check;
ALTER TABLE public.regulatory_integrations
  ADD CONSTRAINT regulatory_integrations_mode_check
  CHECK (mode IN ('sandbox','production','file_exchange'));

ALTER TABLE public.regulatory_integrations
  DROP CONSTRAINT IF EXISTS regulatory_integrations_connection_status_check;
ALTER TABLE public.regulatory_integrations
  ADD CONSTRAINT regulatory_integrations_connection_status_check
  CHECK (connection_status IN ('not_connected','not_configured','configured','verified','error'));
ALTER TABLE public.regulatory_integrations
  ALTER COLUMN connection_status SET DEFAULT 'not_configured';

CREATE OR REPLACE FUNCTION public.bootstrap_kenya_trusttags_company(
  p_company_id uuid,
  p_actor_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_integration public.regulatory_integrations%ROWTYPE;
  v_adapter public.regulatory_adapter_profiles%ROWTYPE;
  v_file public.regulatory_file_profiles%ROWTYPE;
BEGIN
  IF p_company_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.companies WHERE id = p_company_id
  ) THEN
    RAISE EXCEPTION 'COMPANY_NOT_FOUND';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('kenya-trusttags-bootstrap:' || p_company_id::text)::bigint);

  INSERT INTO public.regulatory_integrations (
    company_id, provider_key, country_code, mode, enabled, endpoint_url,
    credential_ciphertext, protocol_confirmed, connection_status, created_by, updated_by
  ) VALUES (
    p_company_id, 'trusttags', 'KE', 'file_exchange', true, NULL,
    NULL, false, 'not_configured', p_actor_id, p_actor_id
  )
  ON CONFLICT (company_id, provider_key) DO NOTHING;

  IF NOT EXISTS (
    SELECT 1 FROM public.regulatory_adapter_profiles
    WHERE company_id = p_company_id AND country_code = 'KE'
  ) THEN
    INSERT INTO public.regulatory_adapter_profiles (
      company_id, country_code, profile_key, adapter_version, enabled,
      configuration, created_by, updated_by
    ) VALUES (
      p_company_id, 'KE', 'kenya-configurable-v1', 'ke-1.0.0', true,
      '{
        "profile_name":"Kenya PPB",
        "country":"KE",
        "profileId":"kenya-configurable-v1",
        "active":true,
        "fields":{"productRegistration":true,"manufacturingSiteGln":false,"batch":true,"mfd":true,"expiry":true},
        "identifiers":{}
      }'::jsonb,
      p_actor_id, p_actor_id
    )
    ON CONFLICT (company_id, country_code, profile_key, adapter_version) DO NOTHING;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.regulatory_file_profiles
    WHERE company_id = p_company_id AND country_code = 'KE' AND provider_key = 'trusttags-file'
  ) THEN
    INSERT INTO public.regulatory_file_profiles (
      company_id, country_code, provider_key, profile_version,
      column_mapping, response_mapping, created_by, updated_by
    ) VALUES (
      p_company_id, 'KE', 'trusttags-file', 'trusttags-csv-v1',
      '{
        "product":"product",
        "gtin":"gtin",
        "batch":"batch",
        "expiry":"expiry",
        "serial":"serial",
        "sscc":"sscc",
        "packagingLevel":"packaging_level",
        "productRegistration":"product_registration_id",
        "parentSscc":"parent_sscc",
        "shipmentReference":"shipment_reference",
        "exportVersion":"export_version"
      }'::jsonb,
      '{"versionHeader":"file_version","statusHeader":"status"}'::jsonb,
      p_actor_id, p_actor_id
    )
    ON CONFLICT (company_id, country_code, provider_key, profile_version) DO NOTHING;
  END IF;

  SELECT * INTO v_integration
  FROM public.regulatory_integrations
  WHERE company_id = p_company_id AND provider_key = 'trusttags';
  SELECT * INTO v_adapter
  FROM public.regulatory_adapter_profiles
  WHERE company_id = p_company_id AND country_code = 'KE'
  ORDER BY created_at DESC LIMIT 1;
  SELECT * INTO v_file
  FROM public.regulatory_file_profiles
  WHERE company_id = p_company_id AND country_code = 'KE' AND provider_key = 'trusttags-file'
  ORDER BY created_at DESC LIMIT 1;

  RETURN jsonb_build_object(
    'status', 'file_exchange_ready',
    'message', CASE
      WHEN v_integration.endpoint_url IS NULL AND v_integration.credential_ciphertext IS NULL
        THEN 'TrustTags file exchange ready; live API not configured'
      ELSE 'TrustTags file exchange ready; existing live API settings preserved'
    END,
    'country_code', 'KE',
    'provider_key', 'trusttags',
    'mode', v_integration.mode,
    'enabled', v_integration.enabled,
    'protocol_confirmed', v_integration.protocol_confirmed,
    'connection_status', v_integration.connection_status,
    'live_api_configured', v_integration.endpoint_url IS NOT NULL AND v_integration.credential_ciphertext IS NOT NULL,
    'adapter_profile', to_jsonb(v_adapter),
    'file_profile', to_jsonb(v_file)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bootstrap_kenya_trusttags_company(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_kenya_trusttags_company(uuid,uuid) TO service_role;

COMMIT;
