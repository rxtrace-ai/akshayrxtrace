import { describe, expect, it } from 'vitest';
import { buildPrintBatchRows } from './batchRows';

describe('generated batch history rows',()=>{
  it('keeps more than 20 batches visible with product snapshots and manifest status',()=>{
    const page=Array.from({length:25},(_,index)=>({id:`batch-${index}`,generation_family:'UNIT',sku_code_snapshot:'RX-1',gtin_snapshot:'01234567890128',product_batch_snapshot:`LOT-${index}`,created_at:'2026-12-27T00:00:00Z'}));
    const counts=new Map(page.map((row)=>[`${row.id}:unit`,1]));
    const names=new Map([['RX-1','Product']]);
    const masters=new Map([['RX-1|LOT-0',{expiry:'2028-12-31'}]]);
    const manifests=new Map([['batch-0:unit',{status:'queued'}]]);
    const rows=buildPrintBatchRows(page,counts,names,masters,manifests);
    expect(rows).toHaveLength(25);
    expect(rows[0]).toMatchObject({sku_name:'Product',sku_code:'RX-1',gtin:'01234567890128',batch:'LOT-0',expiry:'2028-12-31',level:'unit',available_quantity:1,print_status:'queued',manifest_status:'queued'});
  });
  it('keeps SSCC packaging levels distinct from unit labels',()=>{
    const page=[{id:'sscc-1',generation_family:'SSCC',sku_code_snapshot:'RX-2',gtin_snapshot:null,product_batch_snapshot:'LOT-A',created_at:'2026-12-27T00:00:00Z'}];
    const counts=new Map([['sscc-1:box',2],['sscc-1:carton',1],['sscc-1:pallet',1]]);
    const rows=buildPrintBatchRows(page,counts,new Map(),new Map(),new Map());
    expect(rows.map((row)=>row.level)).toEqual(['box','carton','pallet']);
  });
  it('identifies imported serial batches and retains their import session and operational scope',()=>{
    const page=[{id:'import-1',generation_family:'UNIT',source:'ERP',batch_kind:'imported' as const,import_session_id:'session-1',plant_id:'plant-1',production_line_id:'line-1',sku_code_snapshot:'RX-3',gtin_snapshot:'09506000134352',product_batch_snapshot:'TT-1',created_at:'2027-01-01T00:00:00Z'}];
    const rows=buildPrintBatchRows(page,new Map([['import-1:unit',5]]),new Map(),new Map(),new Map());
    expect(rows[0]).toMatchObject({batch_kind:'imported',import_session_id:'session-1',plant_id:'plant-1',production_line_id:'line-1',level:'unit',available_quantity:5});
  });
  it('does not infer imported status from ERP source or a matching product batch alone',()=>{
    const rows=buildPrintBatchRows([{id:'erp-unverified',generation_family:'UNIT',source:'ERP',sku_code_snapshot:'RX-3',gtin_snapshot:'09506000134352',product_batch_snapshot:'TT-1',created_at:'2027-01-01T00:00:00Z'}],new Map([['erp-unverified:unit',5]]),new Map(),new Map(),new Map());
    expect(rows[0]).toMatchObject({batch_kind:'generated',import_session_id:null});
  });
});
