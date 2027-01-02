import { describe, expect, it, vi } from 'vitest';
import { insertUnitBatchWithFallback } from './unitInsert';
const rows = [{ gtin: '09506000134352', serial: 'a', payload: 'p-a' }, { gtin: '09506000134352', serial: 'b', payload: 'p-b' }, { gtin: '09506000134352', serial: 'c', payload: 'p-c' }];
function fixture(replies: unknown[]) {
  const select = vi.fn(); replies.forEach(r => select.mockResolvedValueOnce(r));
  return { admin: { from: () => ({ insert: () => ({ select }) }) } as any, results: { duplicates: 0, skipped: 0 }, select };
}
describe('ERP insertion accounting', () => {
  it('returns the actual successful bulk insertion count', async () => {
    const f=fixture([{data:rows.map((row,i)=>({id:String(i),gtin:row.gtin,serial:row.serial,payload:row.payload})),error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:3,acceptedSerials:['a','b','c'],duplicateSerials:[],canRefund:true,fatalError:null});
    expect(f.select).toHaveBeenCalledTimes(1);
  });
  it('counts only inserted rows when falling back around duplicates', async () => {
    const duplicate={error:{code:'23505',message:'duplicate'}};
    const f=fixture([duplicate,{data:[{id:1,gtin:rows[0].gtin,serial:'a',payload:'p-a'}],error:null},duplicate,{data:[{id:3,gtin:rows[2].gtin,serial:'c',payload:'p-c'}],error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:2,duplicates:1,acceptedSerials:['a','c'],duplicateSerials:['b'],canRefund:true});
    expect(f.results).toEqual({duplicates:1,skipped:1});
  });
  it('preserves the partial count on a confirmed failed insertion', async () => {
    const f=fixture([{error:{code:'23505'}},{data:[{id:1,gtin:rows[0].gtin,serial:'a',payload:'p-a'}]},{error:{code:'23514',message:'check rejected'}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:1,canRefund:true,fatalError:'check rejected'});
  });
  it('does not authorize refunds for ambiguous transport outcomes', async () => {
    const f=fixture([{error:{message:'fetch failed'}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:0,canRefund:false});
  });
  it('confirms a PostgREST missing-column schema rejection as rollback-safe', async () => {
    const f=fixture([{error:{code:'PGRST204',message:"Could not find the 'sku_code' column of 'labels_units' in the schema cache"}}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:0,canRefund:true});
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
    const f=fixture([{data:[{id:1,serial:'a',payload:'p-a'}],error:null}]);
    expect(await insertUnitBatchWithFallback({...f,batch:rows})).toMatchObject({inserted:1,canRefund:false,fatalError:'INSERT_OUTCOME_UNKNOWN'});
  });
  it('keeps same serials from different GTINs attached to their exact returned labels', async () => {
    const labels = [
      { gtin: '09506000134352', serial: 'same-serial', payload: 'p-1' },
      { gtin: '09506000134369', serial: 'same-serial', payload: 'p-2' },
    ];
    const f = fixture([{ data: [
      { id: 'label-2', ...labels[1] }, { id: 'label-1', ...labels[0] },
    ], error: null }]);
    const result = await insertUnitBatchWithFallback({ ...f, batch: labels });
    expect(result.acceptedLabels).toEqual([
      { id: 'label-1', gtin: labels[0].gtin, serial: labels[0].serial, payload: labels[0].payload },
      { id: 'label-2', gtin: labels[1].gtin, serial: labels[1].serial, payload: labels[1].payload },
    ]);
  });
});
