BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.regulatory_adapter_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  profile_key text NOT NULL,
  adapter_version text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,country_code,profile_key,adapter_version)
);

CREATE TABLE IF NOT EXISTS public.regulatory_file_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  country_code text NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  provider_key text NOT NULL,
  profile_version text NOT NULL,
  column_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  response_mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,country_code,provider_key,profile_version)
);

CREATE TABLE IF NOT EXISTS public.regulatory_export_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  country_code text NOT NULL,
  provider_key text NOT NULL,
  file_type text NOT NULL CHECK(file_type IN ('trusttags_csv','epcis_2_jsonld','epcis_1_2_xml','reconciliation_csv')),
  adapter_version text NOT NULL,
  file_name text NOT NULL,
  checksum_sha256 text NOT NULL CHECK(checksum_sha256 ~ '^[a-f0-9]{64}$'),
  row_count integer NOT NULL CHECK(row_count >= 0),
  created_by uuid NOT NULL,
  status text NOT NULL DEFAULT 'ready_for_download' CHECK(status IN ('draft','validated','ready_for_download','downloaded','uploaded_externally','response_pending','reconciliation_imported','partially_accepted','accepted','rejected','failed')),
  request_id text NOT NULL,
  request_hash text NOT NULL,
  sku_id uuid,
  batch text,
  shipment_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  download_count integer NOT NULL DEFAULT 0 CHECK(download_count >= 0),
  last_downloaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id),
  UNIQUE(company_id,request_id,file_type),
  FOREIGN KEY(company_id,shipment_id) REFERENCES public.shipments(company_id,id) ON DELETE SET NULL(shipment_id)
);
CREATE INDEX IF NOT EXISTS regulatory_export_manifests_history_idx
  ON public.regulatory_export_manifests(company_id,created_at DESC);
CREATE INDEX IF NOT EXISTS regulatory_export_manifests_filter_idx
  ON public.regulatory_export_manifests(company_id,country_code,provider_key,status,file_type,created_at DESC);

CREATE TABLE IF NOT EXISTS public.regulatory_export_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  manifest_id uuid NOT NULL,
  content_type text NOT NULL,
  file_content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,manifest_id),
  FOREIGN KEY(company_id,manifest_id) REFERENCES public.regulatory_export_manifests(company_id,id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.regulatory_export_downloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  manifest_id uuid NOT NULL,
  downloaded_by uuid NOT NULL,
  downloaded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,manifest_id) REFERENCES public.regulatory_export_manifests(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS regulatory_export_downloads_history_idx
  ON public.regulatory_export_downloads(company_id,manifest_id,downloaded_at DESC);

CREATE TABLE IF NOT EXISTS public.regulatory_export_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  manifest_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  event_type text NOT NULL CHECK(event_type IN ('created','downloaded','uploaded_externally','response_pending','reconciliation_imported')),
  from_status text,
  to_status text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(company_id,manifest_id) REFERENCES public.regulatory_export_manifests(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS regulatory_export_events_history_idx
  ON public.regulatory_export_events(company_id,manifest_id,created_at DESC);

CREATE TABLE IF NOT EXISTS public.regulatory_import_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  source_export_id uuid NOT NULL,
  country_code text NOT NULL,
  provider_key text NOT NULL,
  request_id text NOT NULL,
  source_file_name text NOT NULL,
  source_checksum_sha256 text NOT NULL CHECK(source_checksum_sha256 ~ '^[a-f0-9]{64}$'),
  file_version text NOT NULL,
  status text NOT NULL DEFAULT 'previewed' CHECK(status IN ('previewed','committed','partially_accepted','accepted','rejected','failed')),
  row_count integer NOT NULL CHECK(row_count >= 0),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  accepted_count integer NOT NULL DEFAULT 0,
  rejected_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  unknown_count integer NOT NULL DEFAULT 0,
  created_by uuid NOT NULL,
  committed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,id),
  UNIQUE(company_id,request_id),
  UNIQUE(company_id,source_checksum_sha256),
  FOREIGN KEY(company_id,source_export_id) REFERENCES public.regulatory_export_manifests(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS regulatory_import_sessions_history_idx
  ON public.regulatory_import_sessions(company_id,created_at DESC);

CREATE TABLE IF NOT EXISTS public.regulatory_import_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  session_id uuid NOT NULL,
  row_number integer NOT NULL CHECK(row_number > 0),
  record_identifier text,
  sku text,
  batch text,
  packaging_level text,
  parent_sscc text,
  outcome text NOT NULL CHECK(outcome IN ('accepted','rejected','duplicate','unknown')),
  rejection_code text,
  rejection_message text,
  source_row jsonb NOT NULL DEFAULT '{}'::jsonb,
  imported_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(company_id,session_id,row_number),
  FOREIGN KEY(company_id,session_id) REFERENCES public.regulatory_import_sessions(company_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS regulatory_import_rows_session_idx
  ON public.regulatory_import_rows(company_id,session_id,row_number);

CREATE OR REPLACE FUNCTION public.create_regulatory_export_atomic(
  p_company_id uuid,p_actor_id uuid,p_country_code text,p_provider_key text,p_file_type text,
  p_adapter_version text,p_file_name text,p_checksum text,p_row_count integer,p_request_id text,
  p_request_hash text,p_sku_id uuid,p_batch text,p_shipment_id uuid,p_metadata jsonb,
  p_content_type text,p_file_content text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_manifest public.regulatory_export_manifests%ROWTYPE;
BEGIN
  SELECT * INTO v_manifest FROM public.regulatory_export_manifests
    WHERE company_id=p_company_id AND request_id=p_request_id AND file_type=p_file_type FOR UPDATE;
  IF FOUND THEN
    IF v_manifest.request_hash<>p_request_hash THEN RAISE EXCEPTION 'REQUEST_ID_REUSED'; END IF;
    RETURN jsonb_build_object('manifest',to_jsonb(v_manifest),'duplicate',true);
  END IF;
  INSERT INTO public.regulatory_export_manifests(company_id,country_code,provider_key,file_type,adapter_version,file_name,checksum_sha256,row_count,created_by,status,request_id,request_hash,sku_id,batch,shipment_id,metadata)
  VALUES(p_company_id,p_country_code,p_provider_key,p_file_type,p_adapter_version,p_file_name,p_checksum,p_row_count,p_actor_id,'ready_for_download',p_request_id,p_request_hash,p_sku_id,p_batch,p_shipment_id,coalesce(p_metadata,'{}'::jsonb))
  RETURNING * INTO v_manifest;
  INSERT INTO public.regulatory_export_files(company_id,manifest_id,content_type,file_content)
  VALUES(p_company_id,v_manifest.id,p_content_type,p_file_content);
  INSERT INTO public.regulatory_export_events(company_id,manifest_id,actor_id,event_type,to_status)
  VALUES(p_company_id,v_manifest.id,p_actor_id,'created',v_manifest.status);
  RETURN jsonb_build_object('manifest',to_jsonb(v_manifest),'duplicate',false);
EXCEPTION WHEN unique_violation THEN
  SELECT * INTO v_manifest FROM public.regulatory_export_manifests
    WHERE company_id=p_company_id AND request_id=p_request_id AND file_type=p_file_type;
  IF FOUND THEN
    IF v_manifest.request_hash<>p_request_hash THEN RAISE EXCEPTION 'REQUEST_ID_REUSED'; END IF;
    RETURN jsonb_build_object('manifest',to_jsonb(v_manifest),'duplicate',true);
  END IF;
  RAISE EXCEPTION 'REQUEST_ID_REUSED';
END;
$$;

CREATE OR REPLACE FUNCTION public.record_regulatory_export_download_atomic(p_company_id uuid,p_manifest_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_manifest public.regulatory_export_manifests%ROWTYPE; v_from_status text;
BEGIN
  SELECT * INTO v_manifest FROM public.regulatory_export_manifests
    WHERE company_id=p_company_id AND id=p_manifest_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXPORT_NOT_FOUND'; END IF;
  v_from_status := v_manifest.status;
  UPDATE public.regulatory_export_manifests SET
    download_count=download_count+1,
    last_downloaded_at=now(),
    status=CASE WHEN status='ready_for_download' THEN 'downloaded' ELSE status END,
    updated_at=now()
  WHERE company_id=p_company_id AND id=p_manifest_id RETURNING * INTO v_manifest;
  INSERT INTO public.regulatory_export_downloads(company_id,manifest_id,downloaded_by)
  VALUES(p_company_id,p_manifest_id,p_actor_id);
  INSERT INTO public.regulatory_export_events(company_id,manifest_id,actor_id,event_type,from_status,to_status)
  VALUES(p_company_id,p_manifest_id,p_actor_id,'downloaded',v_from_status,v_manifest.status);
  RETURN jsonb_build_object('manifest',to_jsonb(v_manifest));
END;
$$;

CREATE OR REPLACE FUNCTION public.transition_regulatory_export_status_atomic(p_company_id uuid,p_manifest_id uuid,p_actor_id uuid,p_next_status text,p_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_manifest public.regulatory_export_manifests%ROWTYPE; v_event text; v_from_status text;
BEGIN
  IF p_next_status NOT IN ('uploaded_externally','response_pending') THEN RAISE EXCEPTION 'INVALID_EXPORT_STATUS'; END IF;
  SELECT * INTO v_manifest FROM public.regulatory_export_manifests
    WHERE company_id=p_company_id AND id=p_manifest_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'EXPORT_NOT_FOUND'; END IF;
  IF v_manifest.status NOT IN ('downloaded','ready_for_download','uploaded_externally','response_pending') THEN RAISE EXCEPTION 'INVALID_EXPORT_TRANSITION'; END IF;
  v_from_status := v_manifest.status;
  v_event := p_next_status;
  UPDATE public.regulatory_export_manifests SET status=p_next_status,updated_at=now()
  WHERE company_id=p_company_id AND id=p_manifest_id RETURNING * INTO v_manifest;
  INSERT INTO public.regulatory_export_events(company_id,manifest_id,actor_id,event_type,from_status,to_status,metadata)
  VALUES(p_company_id,p_manifest_id,p_actor_id,v_event,v_from_status,p_next_status,coalesce(p_metadata,'{}'::jsonb));
  RETURN jsonb_build_object('manifest',to_jsonb(v_manifest));
END;
$$;

CREATE OR REPLACE FUNCTION public.create_regulatory_import_preview_atomic(
  p_company_id uuid,p_source_export_id uuid,p_actor_id uuid,p_country_code text,p_provider_key text,p_request_id text,
  p_source_file_name text,p_checksum text,p_file_version text,p_rows jsonb,p_metadata jsonb
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_session public.regulatory_import_sessions%ROWTYPE; v_row jsonb; v_num integer := 0;
BEGIN
  IF jsonb_typeof(p_rows)<>'array' THEN RAISE EXCEPTION 'INVALID_IMPORT_ROWS'; END IF;
  SELECT * INTO v_session FROM public.regulatory_import_sessions WHERE company_id=p_company_id AND request_id=p_request_id FOR UPDATE;
  IF FOUND THEN
    IF v_session.source_checksum_sha256<>p_checksum OR v_session.source_export_id<>p_source_export_id THEN RAISE EXCEPTION 'REQUEST_ID_REUSED'; END IF;
    RETURN jsonb_build_object('session',to_jsonb(v_session),'duplicate',true);
  END IF;
  IF EXISTS(SELECT 1 FROM public.regulatory_import_sessions WHERE company_id=p_company_id AND source_checksum_sha256=p_checksum) THEN RAISE EXCEPTION 'DUPLICATE_IMPORT'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.regulatory_export_manifests WHERE id=p_source_export_id AND company_id=p_company_id AND file_type='trusttags_csv') THEN RAISE EXCEPTION 'SOURCE_EXPORT_NOT_FOUND'; END IF;
  INSERT INTO public.regulatory_import_sessions(company_id,source_export_id,country_code,provider_key,request_id,source_file_name,source_checksum_sha256,file_version,status,row_count,metadata,created_by)
  VALUES(p_company_id,p_source_export_id,p_country_code,p_provider_key,p_request_id,p_source_file_name,p_checksum,p_file_version,'previewed',jsonb_array_length(p_rows),coalesce(p_metadata,'{}'::jsonb),p_actor_id)
  RETURNING * INTO v_session;
  FOR v_row IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    v_num := v_num+1;
    INSERT INTO public.regulatory_import_rows(company_id,session_id,row_number,record_identifier,sku,batch,packaging_level,parent_sscc,outcome,rejection_code,rejection_message,source_row)
    VALUES(p_company_id,v_session.id,coalesce((v_row->>'row')::integer,v_num+1),nullif(v_row->>'recordId',''),nullif(v_row->>'sku',''),nullif(v_row->>'batch',''),nullif(v_row->>'packagingLevel',''),nullif(v_row->>'parentSscc',''),v_row->>'status',nullif(v_row->>'rejectionCode',''),nullif(v_row->>'rejectionMessage',''),coalesce(v_row->'source','{}'::jsonb));
  END LOOP;
  RETURN jsonb_build_object('session',to_jsonb(v_session),'duplicate',false);
EXCEPTION WHEN unique_violation THEN
  SELECT * INTO v_session FROM public.regulatory_import_sessions WHERE company_id=p_company_id AND request_id=p_request_id;
  IF FOUND THEN
    IF v_session.source_checksum_sha256<>p_checksum OR v_session.source_export_id<>p_source_export_id THEN RAISE EXCEPTION 'REQUEST_ID_REUSED'; END IF;
    RETURN jsonb_build_object('session',to_jsonb(v_session),'duplicate',true);
  END IF;
  RAISE EXCEPTION 'DUPLICATE_IMPORT';
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_regulatory_import_atomic(p_company_id uuid,p_session_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE v_session public.regulatory_import_sessions%ROWTYPE; v_manifest public.regulatory_export_manifests%ROWTYPE; v_next_status text; v_from_status text;
BEGIN
  SELECT * INTO v_session FROM public.regulatory_import_sessions WHERE id=p_session_id AND company_id=p_company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'IMPORT_NOT_FOUND'; END IF;
  IF v_session.status<>'previewed' THEN RETURN jsonb_build_object('session',to_jsonb(v_session),'duplicate',true); END IF;
  UPDATE public.regulatory_import_rows SET imported_at=now() WHERE company_id=p_company_id AND session_id=p_session_id AND imported_at IS NULL;
  UPDATE public.regulatory_import_sessions SET
    accepted_count=(SELECT count(*) FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome='accepted'),
    rejected_count=(SELECT count(*) FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome='rejected'),
    duplicate_count=(SELECT count(*) FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome='duplicate'),
    unknown_count=(SELECT count(*) FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome='unknown'),
    status=CASE WHEN NOT EXISTS(SELECT 1 FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome<>'accepted') THEN 'accepted'
      WHEN EXISTS(SELECT 1 FROM public.regulatory_import_rows WHERE company_id=p_company_id AND session_id=p_session_id AND outcome='accepted') THEN 'partially_accepted' ELSE 'rejected' END,
    committed_at=now()
  WHERE id=p_session_id RETURNING * INTO v_session;
  v_next_status := v_session.status;
  SELECT * INTO v_manifest FROM public.regulatory_export_manifests WHERE id=v_session.source_export_id AND company_id=p_company_id FOR UPDATE;
  IF FOUND THEN
    v_from_status := v_manifest.status;
    UPDATE public.regulatory_export_manifests SET status=v_next_status,updated_at=now() WHERE id=v_manifest.id AND company_id=p_company_id;
    INSERT INTO public.regulatory_export_events(company_id,manifest_id,actor_id,event_type,from_status,to_status,metadata)
    VALUES(p_company_id,v_manifest.id,p_actor_id,'reconciliation_imported',v_from_status,v_next_status,jsonb_build_object('import_session_id',p_session_id));
  END IF;
  RETURN jsonb_build_object('session',to_jsonb(v_session),'duplicate',false);
END;
$$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['regulatory_adapter_profiles','regulatory_file_profiles','regulatory_export_manifests','regulatory_export_files','regulatory_export_downloads','regulatory_export_events','regulatory_import_sessions','regulatory_import_rows'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated',t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO service_role',t);
  END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.create_regulatory_export_atomic(uuid,uuid,text,text,text,text,text,text,integer,text,text,uuid,text,uuid,jsonb,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.record_regulatory_export_download_atomic(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.transition_regulatory_export_status_atomic(uuid,uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.create_regulatory_import_preview_atomic(uuid,uuid,uuid,text,text,text,text,text,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.commit_regulatory_import_atomic(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_regulatory_export_atomic(uuid,uuid,text,text,text,text,text,text,integer,text,text,uuid,text,uuid,jsonb,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_regulatory_export_download_atomic(uuid,uuid,uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.transition_regulatory_export_status_atomic(uuid,uuid,uuid,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_regulatory_import_preview_atomic(uuid,uuid,uuid,text,text,text,text,text,text,jsonb,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.commit_regulatory_import_atomic(uuid,uuid,uuid) TO service_role;

COMMIT;
