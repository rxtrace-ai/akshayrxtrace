'use client';

import Link from 'next/link';
import { ChangeEvent, useEffect, useMemo, useState } from 'react';
import { Activity, ArrowRight, CheckCircle2, CircleAlert, Clock3, FileUp, Loader2, Network, Pause, Play, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react';

type Provider = { provider_key:string; category:string; display_name:string; auth_strategies:string[]; capabilities:string[]; adapter_version:string; connection_mode:string; notes:string };
type Integration = { id:string; provider_key:string; category:string; display_name:string; environment:string; auth_strategy:string; endpoint_url:string|null; plant_id:string|null; production_line_id:string|null; warehouse_code:string|null; status:string; last_connection_status:string; last_connection_checked_at:string|null; last_successful_sync_at:string|null; last_failed_sync_at:string|null; credential_configured:boolean; adapter_version:string; webhook_enabled:boolean; polling_interval_seconds:number|null };
type HubData = { integrations:Integration[]; summary:{active:number;failed:number;pending_configuration:number;waiting_for_retry:number;webhook_enabled:number;api_calls_this_minute:number;webhook_limit_per_minute:number;last_successful_sync_at:string|null}; permissions:{can_manage:boolean;can_create:boolean;can_manage_credentials:boolean;can_export:boolean} };
type Mapping = Record<string,{externalField:string;required?:boolean;type?:'string'|'number'|'date'}>;
const API = '/api/integrations/hub';
const FIELD_OPTIONS = [
  ['sku_code','SKU code','string'],['product_name','Product name','string'],['gtin','GTIN','string'],['batch','Batch','string'],
  ['manufacturing_date','Manufacturing date','date'],['expiry_date','Expiry date','date'],['quantity','Quantity','number'],
  ['shipment_number','Shipment number','string'],['warehouse_code','Warehouse','string'],['external_id','External record ID','string'],
] as const;

function friendlyStatus(status:string) {
  return ({active:'Active',configured:'Configured',configuration_required:'Configuration required',paused:'Paused',error:'Needs attention',disabled:'Disabled',not_tested:'Not tested',connected:'Connected'} as Record<string,string>)[status] || status.replaceAll('_',' ');
}
function statusClass(status:string) {
  return status === 'active' || status === 'configured' || status === 'connected' ? 'bg-emerald-50 text-emerald-700' : status === 'error' || status === 'failed' ? 'bg-rose-50 text-rose-700' : status === 'paused' || status === 'disabled' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800';
}
function niceTime(value:string|null) { return value ? new Date(value).toLocaleString() : 'No successful sync yet'; }

export default function IntegrationHubPage() {
  const [data,setData] = useState<HubData|null>(null);
  const [providers,setProviders] = useState<Provider[]>([]);
  const [plants,setPlants] = useState<Array<{id:string;name:string}>>([]);
  const [lines,setLines] = useState<Array<{id:string;plant_id:string;name:string}>>([]);
  const [selected,setSelected] = useState<Integration|null>(null);
  const [details,setDetails] = useState<any>(null);
  const [loading,setLoading] = useState(true);
  const [pageError,setPageError] = useState('');
  const [actionMessage,setActionMessage] = useState('');
  const [busy,setBusy] = useState('');
  const [showWizard,setShowWizard] = useState(false);
  const [category,setCategory] = useState('erp');
  const [providerKey,setProviderKey] = useState('sap_s4hana');
  const [integrationName,setIntegrationName] = useState('');
  const [environment,setEnvironment] = useState('sandbox');
  const [endpoint,setEndpoint] = useState('');
  const [authStrategy,setAuthStrategy] = useState('oauth2');
  const [credential,setCredential] = useState('');
  const [countryCode,setCountryCode] = useState('KE');
  const [apiVersion,setApiVersion] = useState('');
  const [warehouseCode,setWarehouseCode] = useState('');
  const [syncDirection,setSyncDirection] = useState('bidirectional');
  const [syncModes,setSyncModes] = useState<string[]>(['manual']);
  const [pollingInterval,setPollingInterval] = useState('300');
  const [plantId,setPlantId] = useState('');
  const [lineId,setLineId] = useState('');
  const [fieldNames,setFieldNames] = useState<Record<string,string>>({});
  const [mappingOptions,setMappingOptions] = useState<Record<string,{dateFormat:string;unitMultiplier:string}>>({});
  const [csvFile,setCsvFile] = useState<File|null>(null);
  const [preview,setPreview] = useState<any>(null);
  const [rotateCredential,setRotateCredential] = useState(false);
  const [credentialValue,setCredentialValue] = useState('');

  const chosenProvider = providers.find((item)=>item.provider_key===providerKey);
  const providerOptions = useMemo(()=>providers.filter((item)=>item.category===category || ['generic_rest','generic_soap','csv_file_exchange'].includes(item.provider_key)),[providers,category]);
  const selectedLines = useMemo(()=>lines.filter((line)=>line.plant_id===plantId),[lines,plantId]);

  async function loadHub() {
    setLoading(true); setPageError('');
    try {
      const [hubResponse,providerResponse,scopeResponse] = await Promise.all([
        fetch(API,{cache:'no-store'}),fetch('/api/integrations/providers',{cache:'no-store'}),fetch('/api/user/permissions/context',{cache:'no-store'}),
      ]);
      const [hub,providerBody,scope] = await Promise.all([hubResponse.json(),providerResponse.json(),scopeResponse.json()]);
      if (hubResponse.status===401) throw new Error('Sign in to view your integrations.');
      if (hubResponse.status===403 || providerResponse.status===403) throw new Error('Your role does not have access to the Integration Hub.');
      if (!hubResponse.ok) throw new Error(hub?.error?.message || 'Unable to load your integrations.');
      setData(hub); setProviders(providerBody.providers || []); setPlants(scope.plants || []); setLines(scope.lines || []);
    } catch (error) { setPageError(error instanceof Error?error.message:'Unable to load the Integration Hub.'); }
    finally { setLoading(false); }
  }
  useEffect(()=>{ void loadHub(); },[]);

  useEffect(()=>{
    if (!selected) { setDetails(null); return; }
    let active=true;
    setDetails(null);
    fetch(`${API}/${selected.id}`,{cache:'no-store'}).then(async(response)=>({response,body:await response.json()})).then(({response,body})=>{
      if (!active) return;
      if (!response.ok) throw new Error(body?.error?.message || 'Unable to load integration details.');
      setDetails(body);
      const latest=body.mappings?.[0]?.mapping || {};
      setFieldNames(Object.fromEntries(Object.entries(latest).map(([key,value]:any)=>[key,value.externalField])));
      setMappingOptions(Object.fromEntries(Object.entries(latest).map(([key,value]:any)=>[key,{dateFormat:value.dateFormat||'YYYY-MM-DD',unitMultiplier:value.unitMultiplier===undefined?'':String(value.unitMultiplier)}])));
    }).catch((error)=>{if(active)setActionMessage(error instanceof Error?error.message:'Unable to load integration details.');});
    return ()=>{active=false;};
  },[selected]);

  async function runAction(label:string,url:string,method='POST',body?:unknown,headers?:Record<string,string>) {
    setBusy(label); setActionMessage('');
    try {
      const response=await fetch(url,{method,headers:{'content-type':'application/json',...(headers||{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      const payload=await response.json().catch(()=>({}));
      if (!response.ok) throw new Error(payload?.error?.message || 'That action could not be completed.');
      setActionMessage(payload.message || `${label} completed.`);
      await loadHub();
      if (selected) {
        const refreshed=await fetch(`${API}/${selected.id}`,{cache:'no-store'});
        if (refreshed.ok) {const current=await refreshed.json();setDetails(current);setSelected(current.integration);}
      }
      return payload;
    } catch(error) { setActionMessage(error instanceof Error?error.message:'That action could not be completed.'); return null; }
    finally { setBusy(''); }
  }

  async function addIntegration(event:React.FormEvent) {
    event.preventDefault();
    const requestBody={provider_key:providerKey,category,display_name:integrationName || chosenProvider?.display_name,environment,endpoint_url:endpoint || null,auth_strategy:authStrategy,credential:credential || undefined,plant_id:plantId || null,production_line_id:lineId || null,country_code:category==='regulatory'?countryCode.toUpperCase():null,api_version:apiVersion||null,warehouse_code:warehouseCode||null,sync_direction:syncDirection,sync_modes:syncModes,polling_interval_seconds:syncModes.includes('polling')?Number(pollingInterval):null};
    const result=await runAction('Saving integration',API,'POST',requestBody,{'idempotency-key':crypto.randomUUID()});
    if(result?.integration){setShowWizard(false);setIntegrationName('');setEndpoint('');setCredential('');setSelected(result.integration);}
  }

  async function saveMapping() {
    if (!selected) return;
    const mapping:Mapping={};
    for(const [field,label,type] of FIELD_OPTIONS){const externalField=(fieldNames[field]||'').trim();if(externalField){const options=mappingOptions[field];mapping[field]={externalField,required:['sku_code','batch'].includes(field),type,...(type==='date'?{dateFormat:(options?.dateFormat||'YYYY-MM-DD') as any}:{}),...(type==='number'&&options?.unitMultiplier?{unitMultiplier:Number(options.unitMultiplier)}:{})};}}
    const saved=await runAction('Saving field mapping',`${API}/${selected.id}/mapping`,'POST',{mapping},{'idempotency-key':crypto.randomUUID()});
    if(saved?.mapping) setPreview(saved.preview);
  }

  async function previewCsv(event:ChangeEvent<HTMLInputElement>) {
    const file=event.target.files?.[0];
    if(!file || !selected) return;
    setCsvFile(file);setPreview(null);
    if(file.size>2_000_000){setActionMessage('Choose a CSV file smaller than 2 MB.');return;}
    const content=await file.text();
    const payload=await runAction('Checking CSV',`${API}/${selected.id}/csv-preview`,'POST',{csv_content:content});
    if(payload?.preview)setPreview(payload.preview);
  }

  if(loading) return <main className="mx-auto max-w-6xl p-6"><div className="flex items-center gap-3 rounded-xl border bg-white p-8 text-slate-600"><Loader2 className="h-5 w-5 animate-spin"/>Loading your Integration Hub…</div></main>;
  if(pageError) return <main className="mx-auto max-w-6xl p-6"><div className="rounded-xl border border-rose-200 bg-rose-50 p-6 text-rose-800"><h1 className="text-xl font-semibold">Integration Hub unavailable</h1><p className="mt-2">{pageError}</p><button onClick={()=>void loadHub()} className="mt-4 rounded-md bg-rose-700 px-4 py-2 text-white">Try again</button></div></main>;
  if(!data) return null;
  const integrationCount=data.integrations.length;

  return <main className="mx-auto max-w-7xl space-y-6 p-4 md:p-8">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><div className="flex items-center gap-2 text-teal-800"><Network className="h-5 w-5"/><span className="text-sm font-semibold uppercase tracking-wide">Phase 5.1</span></div><h1 className="mt-2 text-3xl font-bold text-slate-900">Integration Hub</h1><p className="mt-2 max-w-2xl text-slate-600">Set up ERP, warehouse, production, sales, logistics, and regulatory file exchange connections for your company.</p></div>
      {data.permissions.can_create&&<button onClick={()=>setShowWizard(true)} className="inline-flex items-center gap-2 rounded-lg bg-teal-800 px-4 py-2.5 font-semibold text-white hover:bg-teal-900"><Plus className="h-4 w-4"/>Add Integration</button>}
    </header>

    {actionMessage&&<div role="status" className="flex items-start justify-between gap-4 rounded-lg border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900"><span>{actionMessage}</span><button aria-label="Dismiss message" onClick={()=>setActionMessage('')}><X className="h-4 w-4"/></button></div>}

    <section aria-label="Integration summary" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {[[Activity,'Active integrations',data.summary.active], [CircleAlert,'Needs attention',data.summary.failed], [Clock3,'Pending setup',data.summary.pending_configuration], [RefreshCw,'Records waiting for retry',data.summary.waiting_for_retry], [ShieldCheck,'Webhook health',`${data.summary.webhook_enabled} enabled`], [Network,'Webhook calls / limit per minute',`${data.summary.api_calls_this_minute} / ${data.summary.webhook_limit_per_minute}`], [CheckCircle2,'Last successful sync',niceTime(data.summary.last_successful_sync_at)]] .map(([Icon,title,value]:any)=><div key={title} className="rounded-xl border bg-white p-4 shadow-sm"><div className="flex items-center gap-2 text-sm text-slate-500"><Icon className="h-4 w-4"/>{title}</div><div className="mt-2 text-xl font-semibold text-slate-900">{value}</div></div>)}
    </section>

    <div className="grid gap-6 xl:grid-cols-[minmax(0,1.25fr)_minmax(320px,0.75fr)]">
      <section className="rounded-xl border bg-white shadow-sm">
        <div className="flex items-center justify-between border-b p-5"><div><h2 className="text-lg font-semibold">Your integrations</h2><p className="mt-1 text-sm text-slate-500">Connection status and recent sync activity.</p></div><button onClick={()=>void loadHub()} aria-label="Refresh integrations" className="rounded-md p-2 text-slate-500 hover:bg-slate-100"><RefreshCw className="h-4 w-4"/></button></div>
        {integrationCount===0?<div className="p-8 text-center"><Network className="mx-auto h-9 w-9 text-slate-300"/><h3 className="mt-3 font-semibold text-slate-800">No integrations set up yet</h3><p className="mt-1 text-sm text-slate-500">Add a connector to start configuring mappings and scope.</p>{data.permissions.can_create&&<button onClick={()=>setShowWizard(true)} className="mt-4 rounded-md bg-teal-800 px-4 py-2 text-sm font-semibold text-white">Add your first integration</button>}</div>:<div className="divide-y">{data.integrations.map((item)=><button key={item.id} onClick={()=>{setSelected(item);setActionMessage('');}} className={`block w-full p-5 text-left transition hover:bg-slate-50 ${selected?.id===item.id?'bg-teal-50/60':''}`}><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-semibold text-slate-900">{item.display_name}</div><div className="mt-1 text-sm text-slate-500">{providers.find((provider)=>provider.provider_key===item.provider_key)?.display_name || item.provider_key} · {item.environment==='production'?'Production':'Sandbox / test'}</div></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${statusClass(item.status)}`}>{friendlyStatus(item.status)}</span></div><div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-500"><span>Adapter {item.adapter_version}</span><span>{item.credential_configured?'Authentication saved':'No credential saved'}</span><span>Last success: {niceTime(item.last_successful_sync_at)}</span></div></button>)}</div>}
      </section>

      <section className="rounded-xl border bg-white p-5 shadow-sm"><div className="flex items-center gap-2"><ShieldCheck className="h-5 w-5 text-teal-700"/><h2 className="text-lg font-semibold">Connection readiness</h2></div><p className="mt-2 text-sm leading-6 text-slate-600">Provider setup can be saved and checked here. Live ERP, WMS, MES, POS, and 3PL traffic remains disabled until its API contract and sandbox are verified. Credentials are encrypted on the server and are never returned to this page.</p><div className="mt-4 space-y-3 text-sm"><div className="rounded-lg bg-slate-50 p-3"><strong>TrustTags</strong><p className="mt-1 text-slate-600">The approved file-exchange workflow remains available.</p></div><div className="rounded-lg bg-slate-50 p-3"><strong>CSV import</strong><p className="mt-1 text-slate-600">Use the current RxTrace ERP import to ingest approved CSV files.</p><Link href="/dashboard/settings/erp-integration" className="mt-2 inline-flex items-center gap-1 font-medium text-teal-800">Open ERP CSV import <ArrowRight className="h-3 w-3"/></Link></div></div></section>
    </div>

    {selected&&<section className="rounded-xl border bg-white shadow-sm" aria-label="Integration details"><div className="flex flex-wrap items-start justify-between gap-3 border-b p-5"><div><div className="flex items-center gap-2"><h2 className="text-xl font-semibold">{selected.display_name}</h2><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${statusClass(selected.status)}`}>{friendlyStatus(selected.status)}</span></div><p className="mt-1 text-sm text-slate-500">{providers.find((provider)=>provider.provider_key===selected.provider_key)?.display_name} · {selected.environment} · Adapter {selected.adapter_version}</p></div><button onClick={()=>{setSelected(null);setDetails(null);}} className="rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-100">Close details</button></div>
      {!details?<div className="p-5 text-sm text-slate-500">Loading integration details…</div>:<div className="grid gap-6 p-5 lg:grid-cols-2">
        <div className="space-y-5"><div className="grid gap-3 sm:grid-cols-2"><div className="rounded-lg bg-slate-50 p-3"><div className="text-xs text-slate-500">Connection setup</div><div className="mt-1 font-medium">{friendlyStatus(selected.last_connection_status)}</div></div><div className="rounded-lg bg-slate-50 p-3"><div className="text-xs text-slate-500">Last connection check</div><div className="mt-1 font-medium">{selected.last_connection_checked_at?niceTime(selected.last_connection_checked_at):'Not checked yet'}</div></div><div className="rounded-lg bg-slate-50 p-3"><div className="text-xs text-slate-500">Credential</div><div className="mt-1 font-medium">{selected.credential_configured?'Saved securely':'Not configured'}</div></div><div className="rounded-lg bg-slate-50 p-3"><div className="text-xs text-slate-500">Last failed sync</div><div className="mt-1 font-medium">{niceTime(selected.last_failed_sync_at)}</div></div></div>
          {data.permissions.can_manage&&(selected.status!=='disabled'||data.permissions.can_manage_credentials)&&<div className="flex flex-wrap gap-2"><button disabled={Boolean(busy)} onClick={()=>void runAction('Testing connection',`${API}/${selected.id}/test`)} className="rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50">{busy==='Testing connection'?'Checking…':'Test setup'}</button><button disabled={Boolean(busy)} onClick={()=>void runAction('Starting sync',`${API}/${selected.id}/sync`,'POST',{}, {'idempotency-key':crypto.randomUUID()})} className="rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Sync now</button><button disabled={Boolean(busy)} onClick={()=>void runAction('Starting reconciliation',`${API}/${selected.id}/reconcile`,'POST',{}, {'idempotency-key':crypto.randomUUID()})} className="rounded-md border px-3 py-2 text-sm">Reconcile</button>{selected.status==='paused'||selected.status==='disabled'?<button onClick={()=>void runAction('Resuming integration',`${API}/${selected.id}`,'PATCH',{status:'configured'})} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 text-sm"><Play className="h-3.5 w-3.5"/>Resume</button>:<button onClick={()=>void runAction('Pausing integration',`${API}/${selected.id}`,'PATCH',{status:'paused'})} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 text-sm"><Pause className="h-3.5 w-3.5"/>Pause</button>}{data.permissions.can_manage_credentials&&selected.status!=='disabled'&&<button onClick={()=>void runAction('Disabling integration',`${API}/${selected.id}`,'PATCH',{status:'disabled'})} className="rounded-md border border-rose-200 px-3 py-2 text-sm text-rose-700">Disable</button>}</div>}
          {data.permissions.can_manage_credentials&&<div className="rounded-lg border p-3"><div className="flex items-center justify-between"><div><h3 className="text-sm font-semibold">Credential</h3><p className="mt-1 text-xs text-slate-500">{selected.credential_configured?'Saved encrypted; value hidden':'No credential saved'}</p></div><button onClick={()=>setRotateCredential((value)=>!value)} className="rounded-md border px-3 py-2 text-xs font-medium">{rotateCredential?'Cancel':'Rotate credential'}</button></div>{rotateCredential&&<div className="mt-3 flex flex-wrap gap-2"><input type="password" autoComplete="new-password" value={credentialValue} onChange={(event)=>setCredentialValue(event.target.value)} placeholder="New credential or token" className="min-w-[220px] flex-1 rounded-md border px-3 py-2 text-sm"/><button disabled={!credentialValue.trim()||Boolean(busy)} onClick={async()=>{const result=await runAction('Rotating credential',`${API}/${selected.id}`,'PATCH',{credential:credentialValue});if(result){setCredentialValue('');setRotateCredential(false);}}} className="rounded-md bg-teal-800 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Save credential</button></div>}</div>}
          <div><h3 className="font-semibold">Field mapping</h3><p className="mt-1 text-sm text-slate-500">Connect external columns to RxTrace fields. Required fields are marked.</p><div className="mt-3 grid gap-2 sm:grid-cols-2">{FIELD_OPTIONS.map(([field,label,type])=><div key={field} className="text-sm"><label className="mb-1 block font-medium text-slate-700" htmlFor={`mapping-${field}`}>{label}{['sku_code','batch'].includes(field)?' *':''}</label><input id={`mapping-${field}`} value={fieldNames[field]||''} onChange={(event)=>setFieldNames(current=>({...current,[field]:event.target.value}))} placeholder={`Example: ${field==='sku_code'?'ItemCode':field==='batch'?'BatchNumber':label.replaceAll(' ','')}`} className="w-full rounded-md border px-3 py-2"/><span className="sr-only">Expected data type: {type}</span>{type==='date'&&<select aria-label={`${label} date format`} value={mappingOptions[field]?.dateFormat||'YYYY-MM-DD'} onChange={(event)=>setMappingOptions(current=>({...current,[field]:{dateFormat:event.target.value,unitMultiplier:current[field]?.unitMultiplier||''}}))} className="mt-1 w-full rounded-md border bg-white px-2 py-1 text-xs"><option value="YYYY-MM-DD">Date: YYYY-MM-DD</option><option value="MM/DD/YYYY">Date: MM/DD/YYYY</option><option value="DD/MM/YYYY">Date: DD/MM/YYYY</option></select>}{type==='number'&&<input type="number" min="0.000001" step="any" aria-label={`${label} unit multiplier`} value={mappingOptions[field]?.unitMultiplier||''} onChange={(event)=>setMappingOptions(current=>({...current,[field]:{dateFormat:current[field]?.dateFormat||'YYYY-MM-DD',unitMultiplier:event.target.value}}))} placeholder="Unit multiplier (optional)" className="mt-1 w-full rounded-md border px-2 py-1 text-xs"/>}</div>)}</div>{data.permissions.can_manage&&<button onClick={()=>void saveMapping()} disabled={Boolean(busy)} className="mt-3 rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-50">Save mapping version</button>}</div>
          <div><h3 className="font-semibold">CSV validation preview</h3><p className="mt-1 text-sm text-slate-500">Check a CSV against the saved mapping. Preview does not import records.</p><label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium"><FileUp className="h-4 w-4"/>Choose CSV<input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event)=>void previewCsv(event)}/></label>{csvFile&&<span className="ml-2 text-xs text-slate-500">{csvFile.name}</span>}{preview&&<div className="mt-3 rounded-lg bg-slate-50 p-3 text-sm"><div>{preview.validCount} rows valid · {preview.failedCount} rows need changes</div>{preview.issues?.slice(0,5).map((issue:any,index:number)=><div key={index} className="mt-1 text-rose-700">Row {issue.row}: {issue.message}</div>)}</div>}</div>
        </div>
        <div className="space-y-5"><div><div className="flex items-center justify-between gap-3"><h3 className="font-semibold">Sync history</h3>{data.permissions.can_export&&<a href={`${API}/${selected.id}/export`} download className="text-xs font-medium text-teal-800 hover:underline">Download logs CSV</a>}</div>{details.jobs?.length?<div className="mt-3 overflow-x-auto"><table className="w-full min-w-[520px] text-left text-sm"><thead className="text-xs uppercase text-slate-500"><tr><th className="pb-2">Time</th><th className="pb-2">Direction</th><th className="pb-2">Records</th><th className="pb-2">Status</th></tr></thead><tbody className="divide-y">{details.jobs.slice(0,10).map((job:any)=><tr key={job.id}><td className="py-2">{niceTime(job.created_at)}</td><td className="py-2 capitalize">{job.direction}</td><td className="py-2">{job.records_processed}</td><td className="py-2"><span className={`rounded-full px-2 py-1 text-xs ${statusClass(job.status)}`}>{friendlyStatus(job.status)}</span></td></tr>)}</tbody></table></div>:<p className="mt-2 rounded-lg bg-slate-50 p-4 text-sm text-slate-500">No sync attempts yet.</p>}</div>
          <div><h3 className="font-semibold">Failed records</h3>{details.failures?.length?<div className="mt-3 space-y-2">{details.failures.slice(0,10).map((failure:any)=><div key={failure.id} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm"><div className="font-medium">{failure.friendly_message}</div>{failure.rxtrace_identifier&&<div className="mt-1 text-xs text-slate-600">RxTrace record: {failure.rxtrace_identifier}</div>}<details className="mt-2 text-xs text-slate-600"><summary className="cursor-pointer">Technical details</summary><p className="mt-1">{failure.technical_details || failure.error_code}</p></details>{failure.retryable&&<button onClick={()=>void runAction('Retrying records',`${API}/${selected.id}/jobs/${failure.job_id}/retry`)} className="mt-2 rounded border bg-white px-2 py-1 text-xs">Retry safe records</button>}</div>)}</div>:<p className="mt-2 rounded-lg bg-slate-50 p-4 text-sm text-slate-500">There are no failed records.</p>}</div>
          <div><h3 className="font-semibold">Mapping versions</h3>{details.mappings?.length?<ul className="mt-2 space-y-1 text-sm text-slate-600">{details.mappings.map((mapping:any)=><li key={mapping.version}>Version {mapping.version} · {niceTime(mapping.created_at)}</li>)}</ul>:<p className="mt-2 text-sm text-slate-500">No mappings saved.</p>}</div>
          <div><h3 className="font-semibold">Integration activity</h3>{details.events?.length?<div className="mt-2 space-y-2">{details.events.slice(0,10).map((event:any)=><div key={`${event.source}-${event.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-sm"><div><span className="font-medium">{String(event.action).replaceAll('.',' ').replaceAll('_',' ')}</span><div className="mt-0.5 text-xs text-slate-500">{niceTime(event.created_at)}{event.actor_role?` · ${event.actor_role}`:''}</div></div><span className={`rounded-full px-2 py-1 text-xs ${statusClass(event.result||'success')}`}>{friendlyStatus(event.result||'success')}</span><details className="w-full text-xs text-slate-500"><summary className="cursor-pointer">Technical reference</summary><div className="mt-1">Request: {event.request_id||'Not available'}</div></details></div>)}</div>:<p className="mt-2 text-sm text-slate-500">No activity has been recorded yet.</p>}</div>
        </div>
      </div>}
    </section>}

    {showWizard&&<div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><form onSubmit={addIntegration} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white shadow-xl"><div className="flex items-center justify-between border-b p-5"><div><h2 className="text-xl font-semibold">Add an integration</h2><p className="mt-1 text-sm text-slate-500">Your company and user are taken from your signed-in account.</p></div><button type="button" onClick={()=>setShowWizard(false)} aria-label="Close integration setup" className="rounded-md p-2 hover:bg-slate-100"><X className="h-4 w-4"/></button></div><div className="grid gap-4 p-5 sm:grid-cols-2">
      <label className="text-sm font-medium">Category<select value={category} onChange={(event)=>{setCategory(event.target.value);const next=providers.find((item)=>item.category===event.target.value)||providers.find((item)=>item.provider_key==='generic_rest');if(next){setProviderKey(next.provider_key);setAuthStrategy(next.auth_strategies[0]||'file_exchange');}}} className="mt-1 w-full rounded-md border bg-white px-3 py-2">{[['erp','ERP'],['wms','WMS'],['mes','MES'],['pos','POS'],['3pl','3PL'],['regulatory','Regulatory portal']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
      <label className="text-sm font-medium">Provider<select value={providerKey} onChange={(event)=>{setProviderKey(event.target.value);const next=providers.find((item)=>item.provider_key===event.target.value);setAuthStrategy(next?.auth_strategies[0]||'file_exchange');}} className="mt-1 w-full rounded-md border bg-white px-3 py-2">{providerOptions.map((item)=><option key={item.provider_key} value={item.provider_key}>{item.display_name}</option>)}</select></label>
      <label className="text-sm font-medium">Display name<input value={integrationName} onChange={(event)=>setIntegrationName(event.target.value)} placeholder={chosenProvider?.display_name||'e.g. Main warehouse'} className="mt-1 w-full rounded-md border px-3 py-2"/></label>
      <label className="text-sm font-medium">Environment<select value={environment} onChange={(event)=>setEnvironment(event.target.value)} className="mt-1 w-full rounded-md border bg-white px-3 py-2"><option value="sandbox">Sandbox / test</option><option value="production">Production</option></select></label>
      <label className="text-sm font-medium">Authentication<select value={authStrategy} onChange={(event)=>setAuthStrategy(event.target.value)} className="mt-1 w-full rounded-md border bg-white px-3 py-2">{(chosenProvider?.auth_strategies||['file_exchange']).map((item)=><option key={item} value={item}>{item.replaceAll('_',' ')}</option>)}</select></label>
      <label className="text-sm font-medium">API endpoint <span className="font-normal text-slate-500">(HTTPS only)</span><input type="url" value={endpoint} onChange={(event)=>setEndpoint(event.target.value)} placeholder="https://api.example.com" className="mt-1 w-full rounded-md border px-3 py-2"/></label>
      {category==='regulatory'&&<label className="text-sm font-medium">Country / regulatory scope<input required maxLength={2} pattern="[A-Za-z]{2}" value={countryCode} onChange={(event)=>setCountryCode(event.target.value.toUpperCase())} placeholder="KE" className="mt-1 w-full rounded-md border px-3 py-2"/><span className="mt-1 block text-xs font-normal text-slate-500">Enter the two-letter country code for this regulatory profile.</span></label>}
      <label className="text-sm font-medium">API version <span className="font-normal text-slate-500">(optional)</span><input value={apiVersion} onChange={(event)=>setApiVersion(event.target.value)} placeholder="e.g. v2" className="mt-1 w-full rounded-md border px-3 py-2"/></label>
      <label className="text-sm font-medium">Warehouse code <span className="font-normal text-slate-500">(optional)</span><input value={warehouseCode} onChange={(event)=>setWarehouseCode(event.target.value)} placeholder="e.g. WH-NORTH" className="mt-1 w-full rounded-md border px-3 py-2"/></label>
      {data.permissions.can_manage_credentials&&authStrategy!=='file_exchange'&&<label className="text-sm font-medium sm:col-span-2">Credential or token<input type="password" autoComplete="new-password" value={credential} onChange={(event)=>setCredential(event.target.value)} placeholder="Stored encrypted on the server" className="mt-1 w-full rounded-md border px-3 py-2"/><span className="mt-1 block text-xs font-normal text-slate-500">The value is encrypted before it is saved and is never shown again.</span></label>}
      <label className="text-sm font-medium">Plant <span className="font-normal text-slate-500">(optional)</span><select value={plantId} onChange={(event)=>{setPlantId(event.target.value);setLineId('');}} className="mt-1 w-full rounded-md border bg-white px-3 py-2"><option value="">Company-wide / not selected</option>{plants.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="text-sm font-medium">Production line <span className="font-normal text-slate-500">(optional)</span><select value={lineId} onChange={(event)=>setLineId(event.target.value)} disabled={!plantId} className="mt-1 w-full rounded-md border bg-white px-3 py-2 disabled:bg-slate-50"><option value="">All permitted lines</option>{selectedLines.map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label className="text-sm font-medium">Data flow<select value={syncDirection} onChange={(event)=>setSyncDirection(event.target.value)} className="mt-1 w-full rounded-md border bg-white px-3 py-2"><option value="inbound">Into RxTrace</option><option value="outbound">Out of RxTrace</option><option value="bidirectional">Both directions</option></select></label>
      <fieldset className="text-sm sm:col-span-2"><legend className="font-medium">Sync methods</legend><div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">{[['manual','Manual'],['scheduled','Scheduled'],['polling','Polling'],['webhook','Webhook'],['file_exchange','File exchange']].map(([value,label])=><label key={value} className="inline-flex items-center gap-2"><input type="checkbox" checked={syncModes.includes(value)} onChange={(event)=>setSyncModes((current)=>event.target.checked?[...new Set([...current,value])]:current.filter((item)=>item!==value))}/>{label}</label>)}</div>{syncModes.includes('polling')&&<label className="mt-2 block max-w-xs text-xs text-slate-600">Polling interval in seconds<input type="number" min="60" max="86400" step="60" value={pollingInterval} onChange={(event)=>setPollingInterval(event.target.value)} className="mt-1 w-full rounded-md border px-3 py-2 text-sm"/></label>}</fieldset>
      <div className="rounded-lg bg-slate-50 p-3 text-sm text-slate-600 sm:col-span-2">{chosenProvider?.notes || 'Select a provider to view setup requirements.'}</div>
    </div><div className="flex justify-end gap-2 border-t p-5"><button type="button" onClick={()=>setShowWizard(false)} className="rounded-md border px-4 py-2 text-sm">Cancel</button><button disabled={Boolean(busy)} className="rounded-md bg-teal-800 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy==='Saving integration'?'Saving…':'Save integration'}</button></div></form></div>}
  </main>;
}
