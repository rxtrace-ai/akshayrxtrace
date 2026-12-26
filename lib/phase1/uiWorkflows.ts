export type ReceivedSerialRow = Record<string, unknown>;

export function validateReceivedSerialRows(
  rows: ReceivedSerialRow[],
  expected: { skuCode: string; batch: string; gtin?: string | null }
) {
  const seen = new Set<string>();
  const accepted: ReceivedSerialRow[] = [];
  const rejected: Array<{ row: ReceivedSerialRow; reason: string }> = [];
  rows.forEach((row) => {
    const serial = String(row.serial_number ?? row.serial ?? '').trim();
    const sku = String(row.sku_code ?? row.SKU_CODE ?? '').trim().toUpperCase();
    const batch = String(row.batch ?? row.BATCH ?? '').trim();
    const gtin = String(row.gtin ?? row.GTIN ?? '').trim();
    const key = serial.toUpperCase();
    let reason = '';
    if (!serial) reason = 'Serial number is required';
    else if (serial.length > 80 || !/^[A-Za-z0-9._-]+$/.test(serial)) reason = 'Invalid serial format';
    else if (seen.has(key)) reason = 'Duplicate serial in this file';
    else if (sku && sku !== expected.skuCode.toUpperCase()) reason = 'SKU does not match the selected product';
    else if (batch && batch !== expected.batch) reason = 'Batch does not match the selected batch';
    else if (expected.gtin && gtin && gtin !== expected.gtin) reason = 'GTIN does not match the selected product';
    if (reason) rejected.push({ row, reason });
    else { seen.add(key); accepted.push({ ...row, serial_number: serial, sku_code: sku || expected.skuCode, batch: batch || expected.batch, gtin: gtin || expected.gtin || '' }); }
  });
  return { accepted, rejected };
}

export function submissionCounts(payload: any) {
  const children = Array.isArray(payload?.children) ? payload.children : [];
  return {
    total: children.length,
    units: children.filter((item: any) => item?.level === 'unit').length,
    boxes: children.filter((item: any) => item?.level === 'box').length,
    cartons: children.filter((item: any) => item?.level === 'carton').length,
    pallets: children.filter((item: any) => item?.level === 'pallet').length,
  };
}

export function filterRegulatorySubmissions(items: any[], filters: { query: string; type: string; status: string }) {
  const query = filters.query.trim().toLowerCase();
  return items.filter((item) => {
    const matchesQuery = !query || [item.request_id, item.submission_type, item.status].some((value) => String(value ?? '').toLowerCase().includes(query));
    return matchesQuery && (!filters.type || item.submission_type === filters.type) && (!filters.status || item.status === filters.status);
  });
}
