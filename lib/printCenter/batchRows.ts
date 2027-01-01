import type { PrintLevel } from './selection';

type Generation = { id:string; generation_family:string; source?:string|null; batch_kind?:'generated'|'imported'|null; import_session_id?:string|null; plant_id?:string|null; production_line_id?:string|null; sku_code_snapshot:string; gtin_snapshot?:string|null; product_batch_snapshot:string; created_at:string };
type Master = { gtin?:string|null; expiry?:string|null };
type Manifest = { status:string };

export function buildPrintBatchRows(
  page:Generation[], counts:Map<string,number>, skuNames:Map<string,string>,
  masters:Map<string,Master>, manifests:Map<string,Manifest>
) {
  return page.flatMap((generation)=>{
    const levels:PrintLevel[] = generation.generation_family==='UNIT' ? ['unit'] : ['box','carton','pallet'];
    const skuKey=generation.sku_code_snapshot.toUpperCase();
    const master=masters.get(`${skuKey}|${generation.product_batch_snapshot.toUpperCase()}`);
    return levels.map((level)=>({
      id:`${generation.id}:${level}`, generation_batch_id:generation.id,
      batch_kind:generation.batch_kind === 'imported' ? 'imported' : 'generated',
      import_session_id:generation.import_session_id || null,
      plant_id:generation.plant_id || null, production_line_id:generation.production_line_id || null,
      sku_name:skuNames.get(skuKey) || generation.sku_code_snapshot,
      sku_code:generation.sku_code_snapshot, gtin:generation.gtin_snapshot || master?.gtin || null,
      batch:generation.product_batch_snapshot, expiry:master?.expiry || null, level,
      available_quantity:counts.get(`${generation.id}:${level}`) || 0,
      generated_at:generation.created_at, print_status:manifests.get(`${generation.id}:${level}`)?.status || 'Ready',
      manifest_status:manifests.get(`${generation.id}:${level}`)?.status || '—',
    })).filter((row)=>row.available_quantity>0);
  });
}
