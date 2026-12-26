export type CsvSerialRow = { skuCode: string; gtin: string | null; batch: string; mfd?: string | null; expiry: string; serial: string; payload: string };

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export function serializeUnitCodesCsv(rows: CsvSerialRow[]): string {
  const columns = ['SKU', 'GTIN', 'Batch', 'MFD', 'Expiry', 'Serial', 'Payload'];
  return [columns, ...rows.map((row) => [row.skuCode, row.gtin, row.batch, row.mfd, row.expiry, row.serial, row.payload])]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
}
