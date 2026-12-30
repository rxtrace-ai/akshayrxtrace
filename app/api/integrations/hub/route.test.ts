import { afterEach,describe,expect,it,vi } from 'vitest';

const state=vi.hoisted(()=>({
  role:'company_admin',
  tables:{company_integrations:[] as Array<Record<string,any>>,integration_credentials:[] as Array<Record<string,any>>,phase44_audit_events:[] as Array<Record<string,any>>},
}));

vi.mock('@/lib/phase1/auth',()=>({
  phase1Context:async()=>({context:{userId:'00000000-0000-4000-8000-000000000901',companyId:'00000000-0000-4000-8000-000000000902',isOwner:state.role==='company_admin',seatRole:state.role}}),
  hasPermission:()=>true,
  permissionError:(code:string,message:string,status:number)=>Response.json({error:{code,message}},{status}),
}));
vi.mock('@/lib/integrations/hubAccess',()=>({
  canViewIntegrationHub:(context:any)=>['company_admin','plant_manager','line_supervisor','auditor','viewer'].includes(context.seatRole),
  canManageIntegration:(context:any)=>['company_admin','plant_manager'].includes(context.seatRole),
  canManageIntegrationCredentials:(context:any)=>context.seatRole==='company_admin',
  canAccessIntegrationScope:async()=>true,
}));
vi.mock('@/lib/supabase/admin',()=>({getSupabaseAdmin:()=>({from:(table:string)=>new Query(table)})}));

class Query {
  private action='select'; private filters:Array<[string,string,unknown]>=[]; private columns='*'; private value:any; private limitValue:number|undefined;
  constructor(private table:string){}
  select(columns='*'){this.columns=columns;return this;}
  eq(column:string,value:unknown){this.filters.push([column,'eq',value]);return this;}
  in(column:string,value:unknown[]){this.filters.push([column,'in',value]);return this;}
  gte(column:string,value:unknown){this.filters.push([column,'gte',value]);return this;}
  is(column:string,value:unknown){this.filters.push([column,'is',value]);return this;}
  order(){return this;}
  limit(value:number){this.limitValue=value;return this;}
  insert(value:any){this.action='insert';this.value=value;return this;}
  update(value:any){this.action='update';this.value=value;return this;}
  upsert(value:any){this.action='upsert';this.value=value;return this;}
  maybeSingle(){return this.run(true);}
  single(){return this.run(true);}
  then(resolve:any,reject:any){return this.run(false).then(resolve,reject);}
  private async run(one:boolean){
    const rows=(state.tables as any)[this.table] || ((state.tables as any)[this.table]=[]);
    const matches=(row:any)=>this.filters.every(([key,op,value])=>op==='eq'?row[key]===value:op==='is'?row[key]===value:op==='gte'?String(row[key]||'')>=String(value):Array.isArray(value)&&value.includes(row[key]));
    if(this.action==='insert'){
      const values=Array.isArray(this.value)?this.value:[this.value];
      const created=values.map((row:any)=>({...row,...(this.table==='company_integrations'?{id:crypto.randomUUID(),created_at:new Date().toISOString(),updated_at:new Date().toISOString()}:{})}));
      rows.push(...created);
      const projected=this.project(created);
      return {data:one?projected[0]:projected,error:null};
    }
    if(this.action==='upsert'){
      const row=this.value; const index=rows.findIndex((item:any)=>item.company_id===row.company_id&&item.integration_id===row.integration_id);
      if(index>=0)rows[index]={...rows[index],...row};else rows.push(row);
      return {data:one?this.project([index>=0?rows[index]:row])[0]:null,error:null};
    }
    let found=rows.filter(matches);
    if(this.action==='update')found.forEach((row:any)=>Object.assign(row,this.value));
    if(this.limitValue!==undefined)found=found.slice(0,this.limitValue);
    const projected=this.project(found);
    return {data:one?(projected[0]||null):projected,error:null};
  }
  private project(rows:any[]){
    if(this.columns==='*')return rows;
    const fields=this.columns.split(',').map((value)=>value.trim());
    return rows.map((row)=>Object.fromEntries(fields.filter((field)=>field in row).map((field)=>[field,row[field]])));
  }
}

afterEach(()=>{
  state.role='company_admin';
  state.tables={company_integrations:[],integration_credentials:[],phase44_audit_events:[]};
});

describe('Integration Hub API',()=>{
  it('returns tenant integrations without returning encrypted credential contents',async()=>{
    state.tables.company_integrations.push({id:'integration-1',company_id:'00000000-0000-4000-8000-000000000902',provider_key:'sap_s4hana',category:'erp',display_name:'SAP',status:'configuration_required',updated_at:'2026-01-01'});
    state.tables.integration_credentials.push({company_id:'00000000-0000-4000-8000-000000000902',integration_id:'integration-1',encrypted_payload:'ciphertext-that-must-never-be-returned'});
    const {GET}=await import('./route');
    const response=await GET(new Request('http://localhost/api/integrations/hub'));
    const body=await response.json();
    expect(response.status).toBe(200);
    expect(body.integrations[0].credential_configured).toBe(true);
    expect(JSON.stringify(body)).not.toContain('ciphertext-that-must-never-be-returned');
  });

  it('resolves company and actor from session when creating a connector',async()=>{
    const {POST}=await import('./route');
    const response=await POST(new Request('http://localhost/api/integrations/hub',{method:'POST',headers:{'content-type':'application/json','idempotency-key':'request-create-1'},body:JSON.stringify({provider_key:'csv_file_exchange',category:'erp',display_name:'Warehouse CSV',environment:'sandbox',auth_strategy:'file_exchange'})}));
    const body=await response.json();
    expect(response.status).toBe(201);
    expect(body.integration.company_id).toBe('00000000-0000-4000-8000-000000000902');
    expect(state.tables.company_integrations[0].created_by).toBe('00000000-0000-4000-8000-000000000901');
    expect(body.integration.status).toBe('configured');
  });

  it('does not let operators create or view integrations',async()=>{
    state.role='operator';
    const {GET,POST}=await import('./route');
    const getResponse=await GET(new Request('http://localhost/api/integrations/hub'));
    const postResponse=await POST(new Request('http://localhost/api/integrations/hub',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider_key:'csv_file_exchange',category:'erp'})}));
    expect(getResponse.status).toBe(403);
    expect(postResponse.status).toBe(403);
  });

  it('keeps integration creation with Company Admins',async()=>{
    state.role='plant_manager';
    const {POST}=await import('./route');
    const response=await POST(new Request('http://localhost/api/integrations/hub',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({provider_key:'csv_file_exchange',category:'erp',display_name:'Plant CSV',auth_strategy:'file_exchange',plant_id:'plant-assigned'})}));
    expect(response.status).toBe(403);
  });
});
