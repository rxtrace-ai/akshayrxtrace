import { describe, expect, it, vi } from 'vitest';
import { insertUnitBatchWithFallback } from './unitInsert';
const rows = [{ serial: 'a' }, { serial: 'b' }, { serial: 'c' }];
function fixture(replies: unknown[]) {
  const select = vi.fn(); replies.forEach(r => select.mockResolvedValueOnce(r));
  return { admin: { from: () => ({ insert: () => ({ select }) }) } as any, results: { duplicates: 0, skipped: 0 }, select };
}
describe('ERP insertion accounting', () => {
  it('returns the actual successful bulk insertion count', async () => {
    const f=fixture([{data:rows.map((_,i)=>({id:i})),error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:3,acceptedSerials:['a','b','c'],duplicateSerials:[],canRefund:true,fatalError:null});
    expect(f.select).toHaveBeenCalledTimes(1);
  });
  it('counts only inserted rows when falling back around duplicates', async () => {
    const duplicate={error:{code:'23505',message:'duplicate'}};
    const f=fixture([duplicate,{data:[{id:1}],error:null},duplicate,{data:[{id:3}],error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:2,duplicates:1,acceptedSerials:['a','c'],duplicateSerials:['b'],canRefund:true});
    expect(f.results).toEqual({duplicates:1,skipped:1});
  });
  it('preserves the partial count on a confirmed failed insertion', async () => {
    const f=fixture([{error:{code:'23505'}},{data:[{id:1}]},{error:{code:'23514',message:'check rejected'}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:1,canRefund:true,fatalError:'check rejected'});
  });
  it('does not authorize refunds for ambiguous transport outcomes', async () => {
    const f=fixture([{error:{message:'fetch failed'}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:0,canRefund:false});
  });
  it('does not authorize refunds for SQL statement completion unknown', async () => {
    const f=fixture([{error:{code:'40003',message:'statement completion unknown'}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:0,canRefund:false});
  });
  it('does not treat a missing result as proof that nothing committed', async () => {
    const f=fixture([{data:null,error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({canRefund:false,fatalError:'INSERT_OUTCOME_UNKNOWN'});
  });
  it('does not refund when the returned representation may have been truncated', async () => {
    const f=fixture([{data:[{id:1}],error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:1,canRefund:false,fatalError:'INSERT_OUTCOME_UNKNOWN'});
  });
});
