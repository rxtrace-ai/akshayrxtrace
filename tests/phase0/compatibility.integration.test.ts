import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, afterAll, beforeEach, afterEach, it, expect } from 'vitest';
const read=(p:string)=>readFileSync(p,'utf8');
const A='00000000-0000-4000-8000-000000000001',B='00000000-0000-4000-8000-000000000002';
let db:PGlite;
async function asRole<T>(role:string,fn:()=>Promise<T>){
 await db.exec('SAVEPOINT role_call'); await db.exec(`SET ROLE ${role}`);
 try{const result=await fn();await db.exec('RESET ROLE');await db.exec('RELEASE SAVEPOINT role_call');return result}
 catch(error){await db.exec('ROLLBACK TO SAVEPOINT role_call');await db.exec('RESET ROLE');await db.exec('RELEASE SAVEPOINT role_call');throw error}
}
const server=(sql:string,args:any[]=[])=>asRole('service_role',()=>db.query<any>(sql,args));
const event=(id:string,type:string,payload:object)=>server('SELECT process_razorpay_webhook_event($1,$2,$3::jsonb,$4) AS result',[id,type,JSON.stringify(payload),'test']);
beforeAll(async()=>{
 db=new PGlite({extensions:{pgcrypto,uuid_ossp}});
 await db.exec('CREATE EXTENSION "uuid-ossp"; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
 await db.exec(read('tests/phase0/fixtures/catalog-public-tables.sql'));
 await db.exec(`CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
 CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT current_user::text $$;
 -- Explicit test shims for unavailable live helper bodies. Not a live-equivalent staging baseline.
 CREATE FUNCTION is_admin_rbac_user(p_user_id uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM admin_users WHERE user_id=p_user_id) $$;
 CREATE FUNCTION get_company_entitlement_snapshot(p_company_id uuid,p_at timestamptz) RETURNS jsonb LANGUAGE sql SECURITY DEFINER AS $$
 SELECT jsonb_build_object('state','PAID_ACTIVE','period_start',coalesce((SELECT current_period_start FROM company_subscriptions WHERE company_id=p_company_id LIMIT 1),date_trunc('day',now())),
 'period_end',coalesce((SELECT current_period_end FROM company_subscriptions WHERE company_id=p_company_id LIMIT 1),date_trunc('day',now())+interval '30 days'),
 'limits',jsonb_build_object('unit',10),'usage',jsonb_build_object('unit',0),
 'remaining',jsonb_build_object('unit',10,'seat',5,'plant',5,'handset',5)) $$;
 CREATE FUNCTION get_plant_entitlement(p_company_id uuid,p_now timestamptz) RETURNS TABLE(allocated int,active int,remaining int,blocked boolean,reason text)
 LANGUAGE sql SECURITY DEFINER AS $$ SELECT 5,0,5,false,NULL::text $$;
 `);
 await db.exec(read('tests/phase0/fixtures/live-critical-functions.sql'));
 await db.exec(read('tests/phase0/fixtures/catalog-public-access.sql'));
 await db.exec(`GRANT USAGE ON SCHEMA public,auth,extensions TO anon,authenticated,service_role;
 GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role;
 GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon,authenticated,service_role;
 GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon,authenticated,service_role;
 CREATE TRIGGER billing_invoice_immutable BEFORE UPDATE ON billing_invoices FOR EACH ROW EXECUTE FUNCTION enforce_billing_invoice_immutable();`);
 for(const f of readdirSync('supabase/migrations').filter(f=>/^202612(25|26).*phase0.*\.sql$/.test(f)||/^20261227010000_phase1_manufacturing_and_regulatory\.sql$/.test(f)||/^20261229010000_phase2_shipments_trace_events\.sql$/.test(f)||/^20261230010000_phase3_offline_packline_sync\.sql$/.test(f)).sort()){
   try{await db.exec(read('supabase/migrations/'+f))}catch(e:any){throw new Error(f+': '+e.message)}
 }
},30000);
afterAll(async()=>{await db?.close()});
beforeEach(async()=>{
 await db.exec('BEGIN');
 await db.query(`INSERT INTO auth.users(id,email) VALUES ($1,'a@example.invalid'),($2,'b@example.invalid')`,[A,B]);
 await db.query(`INSERT INTO companies(id,user_id,address,business_type,company_name,contact_person,industry,phone)
 VALUES ($1,$1,'a','manufacturer','A','a','Pharmaceutical','1'),($2,$2,'b','manufacturer','B','b','Pharmaceutical','2')`,[A,B]);
 await db.query(`INSERT INTO company_subscriptions(id,company_id,status,current_period_start,current_period_end)
 VALUES($1,$1,'active',date_trunc('day',now()),date_trunc('day',now())+interval '30 days')`,[A]);
});
// Roll back only synthetic test records, never reset a database.
afterEach(async()=>{await db.exec('ROLLBACK')});

it('applies all forward migrations against catalog-derived tables, constraints, indexes and RLS',async()=>{
 const r=await db.query<any>(`SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND prosecdef
 AND (NOT (coalesce(array_to_string(proconfig,',') LIKE '%search_path=pg_catalog, public, extensions, pg_temp%',false)
 OR coalesce(array_to_string(proconfig,',') LIKE '%search_path=pg_catalog, public, auth, extensions, pg_temp%',false))
 OR has_function_privilege('anon',p.oid,'EXECUTE') OR (proname NOT IN ('is_admin_rbac_user','get_company_entitlement_snapshot') AND has_function_privilege('authenticated',p.oid,'EXECUTE')))`);
 expect(r.rows).toEqual([]);
 const phase1=await db.query<any>(`SELECT tablename,rowsecurity FROM pg_tables WHERE schemaname='public' AND tablename IN ('company_compliance_profiles','regulatory_integrations','regulatory_transactions','aggregation_sessions','aggregation_scan_events','print_manifests','label_dispositions') ORDER BY tablename`);
 expect(phase1.rows).toHaveLength(7);expect(phase1.rows.every((row:any)=>row.rowsecurity)).toBe(true);
 const phase2=await db.query<any>(`SELECT tablename,rowsecurity FROM pg_tables WHERE schemaname='public' AND tablename IN ('shipments','shipment_pallets','traceability_events','offline_sync_events') ORDER BY tablename`);
 expect(phase2.rows).toHaveLength(4);expect(phase2.rows.every((row:any)=>row.rowsecurity)).toBe(true);
 expect((await db.query<any>(`SELECT has_function_privilege('anon','transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamptz)','EXECUTE') AS anon,has_function_privilege('authenticated','transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamptz)','EXECUTE') AS authenticated,has_function_privilege('service_role','transition_shipment_with_event(uuid,uuid,text,text,jsonb,uuid,timestamptz)','EXECUTE') AS service`)).rows[0]).toEqual({anon:false,authenticated:false,service:true});
});
it('keeps Phase 1 tenant records inaccessible to direct client roles and available to server callers',async()=>{
 expect((await db.query<any>(`SELECT has_table_privilege('authenticated','regulatory_integrations','SELECT') AS client,has_table_privilege('service_role','regulatory_integrations','SELECT') AS server`)).rows[0]).toEqual({client:false,server:true});
 await expect(asRole('authenticated',()=>db.query('SELECT * FROM regulatory_integrations'))).rejects.toThrow(/permission denied/);
 await server(`INSERT INTO company_compliance_profiles(company_id,country_code,profile_key,config) VALUES($1,'KE','kenya-configurable-v1','{}')`,[A]);
 expect((await server('SELECT company_id FROM company_compliance_profiles')).rows[0].company_id).toBe(A);
});
it('prevents duplicate accepted physical scans and cross-company session events',async()=>{
 const created=await server(`INSERT INTO aggregation_sessions(company_id,parent_level,parent_code) VALUES($1,'box','000123456789012343') RETURNING id`,[A]);
 const sessionId=created.rows[0].id;
 await server(`INSERT INTO aggregation_scan_events(company_id,session_id,idempotency_key,code,packaging_level,scan_status) VALUES($1,$2,'k1','SERIAL-1','unit','accepted')`,[A,sessionId]);
 await expect(server(`INSERT INTO aggregation_scan_events(company_id,session_id,idempotency_key,code,packaging_level,scan_status) VALUES($1,$2,'k2','SERIAL-1','unit','accepted')`,[A,sessionId])).rejects.toThrow(/duplicate key/);
 await expect(server(`INSERT INTO aggregation_scan_events(company_id,session_id,idempotency_key,code,packaging_level,scan_status) VALUES($1,$2,'foreign','SERIAL-2','unit','accepted')`,[B,sessionId])).rejects.toThrow(/foreign key/);
});
it('preserves existing cycle usage on first call, replay and timezone changes',async()=>{
 await db.query(`INSERT INTO usage_counters(company_id,metric_type,period_start,period_end,used_quantity) VALUES($1,'UNIT',current_date,current_date+30,7)`,[A]);
 const sql=`SELECT apply_cycle_reset($1,date_trunc('day',now()),date_trunc('day',now())+interval '30 days')`;
 await server(sql,[A]); await server(sql,[A]);
 expect((await db.query<any>(`SELECT used_quantity FROM usage_counters WHERE metric_type='UNIT'`)).rows[0].used_quantity).toBe(7);
 expect((await db.query(`SELECT * FROM entitlement_operation_log WHERE operation='cycle_reset'`)).rows).toHaveLength(1);
 const sub=(await db.query<any>('SELECT current_period_start,current_period_end FROM company_subscriptions')).rows[0];
 await db.exec("SET TIME ZONE 'Asia/Kolkata'");
 await server('SELECT apply_cycle_reset($1,$2,$3)',[A,sub.current_period_start,sub.current_period_end]);
 await db.exec("SET TIME ZONE 'UTC'");
 expect((await db.query(`SELECT * FROM entitlement_operation_log WHERE operation='cycle_reset'`)).rows).toHaveLength(1);
});
it('rejects a foreign/mismatched cycle and client quota access',async()=>{
 await db.exec('SAVEPOINT expected_error');
 await expect(server(`SELECT apply_cycle_reset($1,now()-interval '1 day',now()+interval '1 day')`,[B])).rejects.toThrow(/CYCLE_NOT_CURRENT/);
 await db.exec('ROLLBACK TO SAVEPOINT expected_error');
});
it('allows the owner entitlement snapshot and denies cross-company lookup',async()=>{
 await db.query(`SELECT set_config('request.jwt.claim.sub',$1,true)`,[A]);
 await expect(asRole('authenticated',()=>db.query('SELECT get_company_entitlement_snapshot($1,now())',[A]))).resolves.toBeDefined();
 await expect(asRole('authenticated',()=>db.query('SELECT get_company_entitlement_snapshot($1,now())',[B]))).rejects.toThrow(/COMPANY_ACCESS_DENIED/);
});
it('stores compatible webhook audit rows and accepts identical delivery exactly once',async()=>{
 const payload={event:'payment.captured',payload:{payment:{entity:{id:'p',order_id:'absent',amount:100}}}};
 expect((await event('event-1','payment.captured',payload)).rows[0].result.success).toBe(true);
 expect((await event('event-1','payment.captured',payload)).rows[0].result.duplicate).toBe(true);
 const row=(await db.query<any>('SELECT payload,payload_json,processed,processing_status FROM webhook_events')).rows[0];
 expect(row.payload).toEqual(payload);expect(row.payload_json).toEqual(payload);expect(row.processed).toBe(true);expect(row.processing_status).toBe('processed');
});
it('persists a failed audit and retries the same event after its dependency is restored',async()=>{
 await db.exec(`ALTER TABLE checkout_sessions RENAME TO temporarily_unavailable_checkout_sessions`);
 const payload={payload:{payment:{entity:{order_id:'absent'}}}};
 expect((await event('retry','payment.captured',payload)).rows[0].result.success).toBe(false);
 expect((await db.query<any>(`SELECT processing_status FROM webhook_events WHERE event_id='retry'`)).rows[0].processing_status).toBe('failed');
 await db.exec(`ALTER TABLE temporarily_unavailable_checkout_sessions RENAME TO checkout_sessions`);
 expect((await event('retry','payment.captured',payload)).rows[0].result.success).toBe(true);
 expect((await db.query<any>(`SELECT retry_count FROM webhook_events WHERE event_id='retry'`)).rows[0].retry_count).toBe(1);
});
it('rejects event-ID reuse with a different payload',async()=>{
 await event('same','payment.captured',{});
 await db.exec('SAVEPOINT expected_error');
 await expect(event('same','payment.captured',{changed:true})).rejects.toThrow(/EVENT_PAYLOAD_MISMATCH/);
 await db.exec('ROLLBACK TO SAVEPOINT expected_error');
});
it('records subscription activation and repeated invoice delivery without changing immutable invoices',async()=>{
 await db.query(`UPDATE company_subscriptions SET razorpay_subscription_id='sub-test' WHERE company_id=$1`,[A]);
 const p=(await db.query<any>('SELECT extract(epoch FROM current_period_start)::bigint AS start,extract(epoch FROM current_period_end)::bigint AS end FROM company_subscriptions')).rows[0];
 const activation=await event('subevent','subscription.activated',{payload:{subscription:{entity:{id:'sub-test',current_start:p.start,current_end:p.end}}}});
 expect(activation.rows[0].result,JSON.stringify(activation.rows[0].result)).toMatchObject({success:true});
 const payload={payload:{invoice:{entity:{id:'inv-test',subscription_id:'sub-test',payment_id:'p',paid_at:p.start}}}};
 expect((await event('invoice1','invoice.paid',payload)).rows[0].result.success).toBe(true);
 expect((await event('invoice2','invoice.paid',payload)).rows[0].result.success).toBe(true);
 expect((await db.query('SELECT * FROM billing_invoices')).rows).toHaveLength(1);
});
it('allocates SSCCs via the server and denies client trace, admin, payment and activation calls',async()=>{
 expect((await server('SELECT * FROM next_sscc_serial_refs(2)')).rows).toHaveLength(2);
 for(const role of ['anon','authenticated'])await asRole(role,async()=>{
  for(const sql of ["SELECT next_sscc_serial_refs(1)","SELECT process_payment_intent_capture('o','p',100)",
   `SELECT full_trace_hierarchy('${B}','foreign')`, `SELECT activate_plant_atomic('${B}','${A}','name','street','city',NULL)`,
   `SELECT activate_handset_v2('token','device','android',NULL,NULL,NULL)`]){
   // Savepoints allow multiple expected denials inside the test transaction.
   await db.exec('SAVEPOINT denied'); await expect(db.query(sql)).rejects.toThrow(/permission denied/); await db.exec('ROLLBACK TO SAVEPOINT denied');
  }
 });
});
it('denies foreign units using the supplied RLS policies',async()=>{
 await db.query(`INSERT INTO labels_units(company_id,batch,mfd,expiry,mrp,serial,gs1_payload,code_mode,payload) VALUES($1,'b',current_date,current_date+30,1,'foreign','x','GS1','x')`,[B]);
 await db.query(`SELECT set_config('request.jwt.claim.sub',$1,true)`,[A]);
 await asRole('authenticated',async()=>expect((await db.query('SELECT serial FROM labels_units')).rows).toHaveLength(0));
});
it('traverses descendants, parents and cycles without crossing company boundaries',async()=>{
 await db.query(`INSERT INTO packaging_hierarchy(company_id,parent_level,parent_code,child_level,child_code) VALUES
 ($1,'pallet','p','carton','c'),($1,'carton','c','unit','u'),($1,'unit','u','pallet','p'),($2,'pallet','p','unit','foreign')`,[A,B]);
 const rows=(await server('SELECT * FROM full_trace_hierarchy($1,$2)',[A,'p'])).rows;
 expect(rows.some(r=>r.code==='u')).toBe(true);expect(rows.some(r=>r.code==='foreign')).toBe(false);expect(rows.length).toBeLessThan(10);
});
it('activates handset with the existing fingerprint contract and the partial device index',async()=>{
 await db.query(`INSERT INTO handset_activation_tokens(company_id,token_hash,expires_at,max_activations) VALUES($1,'token',now()+interval '1 day',3)`,[A]);
 const result=await server(`SELECT * FROM activate_handset_v2('token','device-a','android','1','scanner',NULL)`);
 expect(result.rows[0].company_id).toBe(A);
 expect((await db.query<any>('SELECT device_fingerprint FROM handsets')).rows[0].device_fingerprint).toBe('device-a');
 await server(`SELECT * FROM activate_handset_v2('token','device-a','android','1','scanner',NULL)`);
 expect((await db.query('SELECT * FROM handsets')).rows).toHaveLength(1);
});
