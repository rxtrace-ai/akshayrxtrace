import { describe, expect, it, vi } from 'vitest';
import { readWebhookEvents } from './webhookEvents';
const options={from:0,to:49,status:'',type:'',search:''};
function fixture(results: unknown[]) {
  const range=vi.fn(); results.forEach(r=>range.mockResolvedValueOnce(r));
  const q:any={range}; for(const method of ['select','order','eq','ilike','or']) q[method]=vi.fn(()=>q);
  return {db:{from:()=>q} as any,q};
}
describe('webhook audit schema compatibility',()=>{
  it('preserves the richer schema when available',async()=>{
    const f=fixture([{data:[{event_id:'e',processing_status:'processed'}],count:1,error:null}]);
    expect(await readWebhookEvents(f.db,options)).toMatchObject({legacy:false,count:1});
  });
  it('reads the verified legacy schema without payload disclosure or fabricated fields',async()=>{
    const f=fixture([{error:{code:'42703',message:'column processing_status does not exist'}},{data:[{id:'1',event_id:'e',event_type:'payment.captured',processed:true,created_at:'date'}],count:1,error:null}]);
    const result=await readWebhookEvents(f.db,options);
    expect(result).toMatchObject({legacy:true,data:[{processing_status:'processed',received_at:'date',retry_count:null}]});
    expect(f.q.select).toHaveBeenLastCalledWith('id, event_id, event_type, processed, created_at',{count:'exact'});
  });
  it('does not hide permission failures behind a schema fallback',async()=>{
    const f=fixture([{error:{code:'42501',message:'permission denied'}}]);
    expect((await readWebhookEvents(f.db,options)).error?.code).toBe('42501');
    expect(f.q.range).toHaveBeenCalledTimes(1);
  });
  it('rejects filters the legacy schema cannot truthfully answer',async()=>{
    const f=fixture([{error:{code:'42703',message:'column processing_status does not exist'}}]);
    expect((await readWebhookEvents(f.db,{...options,status:'failed'})).unsupportedFilter).toBe(true);
    expect(f.q.range).toHaveBeenCalledTimes(1);
  });
});
