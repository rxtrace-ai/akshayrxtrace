import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({context:vi.fn(),rpc:vi.fn(),from:vi.fn()}));
vi.mock('@/lib/phase1/auth',()=>({phase1ScanContext:mocks.context,hasPermission:()=>true,canUseLine:async()=>true}));
vi.mock('@/lib/supabase/admin',()=>({getSupabaseAdmin:()=>({rpc:mocks.rpc,from:mocks.from})}));
import { aggregationHandler } from './handler';
const request=(body: unknown)=>new Request('http://localhost/api/aggregation',{method:'POST',headers:{'idempotency-key':'request-1'},body:JSON.stringify({plant_id:'plant-a',production_line_id:'line-a',...(body as object)})});
describe('tenant-scoped aggregation routes',()=>{
  beforeEach(()=>{vi.resetAllMocks();mocks.context.mockResolvedValue({context:{companyId:'verified-company',userId:'actor',isOwner:true,seatRole:null}});mocks.rpc.mockResolvedValue({data:{child_count:1,duplicate:false},error:null});mocks.from.mockImplementation(()=>{const q:any={update:()=>q,eq:()=>q,then:(resolve:any,reject:any)=>Promise.resolve({data:[],error:null}).then(resolve,reject)};return q;});});
  it('denies unauthenticated callers before database access',async()=>{
    mocks.context.mockResolvedValue({response:new Response('unauthorized',{status:401})});
    expect((await aggregationHandler('unit')(request({box_sscc:'B',unit_serials:['S']}))).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it.each([
    ['unit','box_sscc','unit_serials','aggregated_units'],
    ['box','carton_sscc','box_sscc_list','aggregated_boxes'],
    ['carton','pallet_sscc','carton_sscc_list','aggregated_cartons'],
  ] as const)('uses authenticated company for %s, preserving response contract',async(level,parent,children,count)=>{
    const response=await aggregationHandler(level)(request({[parent]:'P',[children]:['C'],company_id:'attacker-choice'}));
    expect(await response.json()).toMatchObject({success:true,[count]:1,[parent]:'P'});
    expect(mocks.rpc).toHaveBeenCalledWith('phase1_aggregate_with_event',expect.objectContaining({p_company_id:'verified-company',p_level:level,p_action:'ADD',p_request_id:'request-1'}));
  });
  it('rejects duplicate input before mutation',async()=>{
    expect((await aggregationHandler('unit')(request({box_sscc:'B',unit_serials:['S','S']}))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it('does not report submitted counts when the database reports missing children',async()=>{
    mocks.rpc.mockResolvedValue({error:{message:'AGGREGATION_NOT_FOUND'}});
    expect((await aggregationHandler('unit')(request({box_sscc:'B',unit_serials:['S']}))).status).toBe(404);
  });
});
