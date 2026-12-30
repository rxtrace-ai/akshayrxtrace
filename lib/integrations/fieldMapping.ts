export type MappingField = {
  externalField: string;
  required?: boolean;
  type?: 'string' | 'number' | 'date';
  dateFormat?: 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD/MM/YYYY';
  unitMultiplier?: number;
};
export type FieldMapping = Record<string, MappingField>;
export type MappingIssue = { row: number; field: string; message: string };

const ALLOWED_FIELDS = new Set(['sku_code','product_name','gtin','batch','manufacturing_date','expiry_date','quantity','shipment_number','warehouse_code','external_id']);

export function validateFieldMapping(value: unknown): { ok: true; mapping: FieldMapping } | { ok: false; errors: string[] } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, errors: ['Mapping must be an object.'] };
  const mapping = value as Record<string, unknown>;
  const errors: string[] = [];
  for (const [rxtraceField, item] of Object.entries(mapping)) {
    if (!ALLOWED_FIELDS.has(rxtraceField)) errors.push(`Unsupported RxTrace field: ${rxtraceField}`);
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(`Mapping for ${rxtraceField} is invalid.`); continue; }
    const field = item as Record<string, unknown>;
    if (typeof field.externalField !== 'string' || !field.externalField.trim() || field.externalField.length > 160) errors.push(`Choose an external column for ${rxtraceField}.`);
    if (field.type !== undefined && !['string','number','date'].includes(String(field.type))) errors.push(`Unsupported data type for ${rxtraceField}.`);
    if (field.dateFormat !== undefined && !['YYYY-MM-DD','MM/DD/YYYY','DD/MM/YYYY'].includes(String(field.dateFormat))) errors.push(`Unsupported date format for ${rxtraceField}.`);
    if (field.unitMultiplier !== undefined && (typeof field.unitMultiplier !== 'number' || !Number.isFinite(field.unitMultiplier) || field.unitMultiplier <= 0 || field.unitMultiplier > 1_000_000)) errors.push(`Unit conversion for ${rxtraceField} must be a positive multiplier.`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, mapping: mapping as FieldMapping };
}

export function previewMappedRecords(mapping: FieldMapping, records: Array<Record<string, unknown>>) {
  const issues: MappingIssue[] = [];
  const rows = records.map((record, index) => {
    const mapped: Record<string, unknown> = {};
    for (const [rxtraceField, config] of Object.entries(mapping)) {
      const raw = record[config.externalField];
      const value = typeof raw === 'string' ? raw.trim() : raw;
      if ((config.required || ['sku_code','batch'].includes(rxtraceField)) && (value === undefined || value === null || value === '')) {
        issues.push({ row: index + 1, field: rxtraceField, message: `Missing required value in ${config.externalField}.` });
        continue;
      }
      if (value === undefined || value === null || value === '') continue;
      if (config.type === 'number') {
        const number = Number(value);
        if (!Number.isFinite(number)) issues.push({ row: index + 1, field: rxtraceField, message: `${config.externalField} must contain a number.` });
        else mapped[rxtraceField] = number * (config.unitMultiplier ?? 1);
      } else if (config.type === 'date') {
        const normalized = normalizeDate(String(value),config.dateFormat);
        if (!normalized) issues.push({ row: index + 1, field: rxtraceField, message: `${config.externalField} must contain a valid date.` });
        else mapped[rxtraceField] = normalized;
      } else mapped[rxtraceField] = String(value);
    }
    return mapped;
  });
  return { rows, issues, validCount: rows.length - new Set(issues.map((issue) => issue.row)).size, failedCount: new Set(issues.map((issue) => issue.row)).size };
}

function normalizeDate(value:string,format:MappingField['dateFormat']):string|null{
  if(format){
    const parts=value.split(format==='YYYY-MM-DD'?'-':'/').map(Number);
    if(parts.length!==3||parts.some((part)=>!Number.isInteger(part)))return null;
    const [year,month,day]=format==='YYYY-MM-DD'?parts:format==='MM/DD/YYYY'?[parts[2],parts[0],parts[1]]:[parts[2],parts[1],parts[0]];
    const date=new Date(Date.UTC(year,month-1,day));
    if(date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return null;
    return `${String(year).padStart(4,'0')}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
  }
  const date=new Date(value);
  return Number.isNaN(date.valueOf())?null:date.toISOString().slice(0,10);
}
