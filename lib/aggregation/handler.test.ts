import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({company:vi.fn(),rpc:vi.fn()}));
vi.mock('@/lib/company/resolve',()=>({resolveCompanyIdFromRequest:mocks.company}));
vi.mock('@/lib/supabase/admin',()=>({getSupabaseAdmin:()=>({rpc:mocks.rpc})}));
import { aggregationHandler } from './handler';
const request=(body: unknown)=>new Request('http://localhost/api/aggregation',{method:'POST',body:JSON.stringify(body)});
describe('tenant-scoped aggregation routes',()=>{
  beforeEach(()=>{vi.resetAllMocks();mocks.company.mockResolvedValue('verified-company');mocks.rpc.mockResolvedValue({data:1,error:null});});
  it('denies unauthenticated callers before database access',async()=>{
    mocks.company.mockResolvedValue(null);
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
    expect(mocks.rpc).toHaveBeenCalledWith('phase0_aggregate',expect.objectContaining({p_company_id:'verified-company',p_level:level}));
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
