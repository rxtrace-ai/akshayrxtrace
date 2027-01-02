import { insertUnitBatchWithFallback, toLabelsUnitInsertRow } from '@/lib/erp/unitInsert';
import { apiJson } from '@/lib/api/response';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { canUseLine, hasPermission, phase1Context, permissionError } from '@/lib/phase1/auth';
import { writeAuditLog } from '@/lib/audit';
import { buildProfileAwareUnitGs1, unitCodeProfileForKey, validateUnitCodeProfile } from '@/lib/gs1/unitProfile';
import { getSerialPayloadAdapter } from '@/lib/integrations/serialPayloadAdapters';
import { validateGTIN } from '@/lib/gs1/gtin';
import { enforceEntitlement, refundEntitlement } from '@/lib/entitlement/enforce';
import { UsageType } from '@/lib/entitlement/usageTypes';
import { resolveExactUnitSkuMasterId, resolveLegacySkuIdForCode } from '@/lib/unitSkuMasterLink';
import { normalizeBatch, normalizeDateInput, normalizeOptionalMrp, normalizeSkuCode } from '@/lib/unitSkuMaster';
import {
  beginErpImportSession,
  completeErpImportSession,
  computeErpImportRequestHash,
  ErpImportIdempotencyError,
} from '@/lib/erp/importSessions';
import { createCodeGenerationBatch, updateCodeGenerationBatch } from '@/lib/codeGeneration/batches';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ImportResults = {
  total: number;
  imported: number;
  skipped: number;
  duplicates: number;
  invalid: number;
  errors: Array<{ row: number; error: string }>;
};

type UnitInsertRow = {
  company_id: string;
  sku_id: string | null;
  unit_sku_master_id: string;
  generation_batch_id?: string;
  import_session_id?: string;
  plant_id?: string;
  production_line_id?: string;
  sku_code: string;
  gtin: string;
  batch: string;
  mfd: string;
  expiry: string;
  mrp: string;
  serial: string;
  gs1_payload: string;
  code_mode: 'GS1';
  payload: string;
};

function labelIdentifierKey(gtin: string, serial: string) {
  return `${gtin}\u0000${serial}`;
}

async function resolveAuthCompany(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return { error: response! };
  if (!hasPermission(context, 'regulatory.manage')) return { error: permissionError('FORBIDDEN', 'Only a Company Admin can import ERP production data.', 403, req) };
  const admin = getSupabaseAdmin();
  const { data: company, error: companyError } = await admin.from('companies').select('company_name').eq('id', context.companyId).maybeSingle();

  if (companyError || !company) {
    return { error: apiJson({ error: 'Company profile not found.' }, { status: 404 }) };
  }

  return { companyId: context.companyId, companyName: company.company_name || '', userId: context.userId, context };
}

function isUniqueViolation(error: any) {
  return error?.code === '23505' || String(error?.message || '').toLowerCase().includes('unique');
}

function firstNonBlank(row: Record<string, any>, keys: string[]) {
  for (const key of keys) {
    const value = row?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return String(value).trim();
  }
  return '';
}

function valuesFor(row: Record<string, any>, keys: string[]) {
  return keys.map((key) => row?.[key]).filter((value) => value !== undefined && value !== null && String(value).trim() !== '').map((value) => String(value).trim());
}

function metadataConflict(row: Record<string, any>, master: { sku_code: string; gtin: string; batch: string; expiry: string; mfd: string; mrp: string }) {
  const checks: Array<[string, string[], (value: string) => string]> = [
    ['SKU', ['sku_code', 'SKU_CODE', 'sku', 'SKU'], (value) => value.trim().toUpperCase()],
    ['GTIN', ['gtin', 'GTIN'], (value) => validateGTIN(value.trim()).normalized || value.trim()],
    ['batch', ['batch', 'BATCH', 'batch_number', 'BATCH_NUMBER'], (value) => value.trim()],
    ['expiry date', ['expiry_date', 'EXPIRY_DATE', 'expiry', 'EXPIRY', 'exp'], (value) => normalizeDateInput(value) || value.trim()],
    ['manufacturing date', ['mfd', 'MFD', 'mfg_date', 'manufacturing_date', 'MANUFACTURING_DATE'], (value) => normalizeDateInput(value) || value.trim()],
    ['MRP', ['mrp', 'MRP'], (value) => normalizeOptionalMrp(value) || value.trim()],
  ];
  const expected: Record<string, string> = {
    SKU: master.sku_code,
    GTIN: master.gtin,
    batch: master.batch,
    'expiry date': master.expiry,
    'manufacturing date': master.mfd,
    MRP: master.mrp,
  };
  for (const [label, keys, normalize] of checks) {
    const supplied = valuesFor(row, keys).map(normalize);
    if (supplied.some((value) => value !== expected[label])) return `${label} does not match the selected SKU Master record`;
  }
  return null;
}

function normalizedError(code: string, message: string) {
  return { success: false, error: { code: code.toUpperCase(), message } };
}

export async function POST(req: Request) {
  let sessionId: string | null = null;
  let companyIdForSession: string | null = null;
  let userIdForSession: string | null = null;
  let results: ImportResults = {
    total: 0,
    imported: 0,
    skipped: 0,
    duplicates: 0,
    invalid: 0,
    errors: [],
  };

  try {
    const auth = await resolveAuthCompany(req);
    if ('error' in auth) return auth.error;

    const { companyId, userId, context } = auth;
    companyIdForSession = companyId;
    userIdForSession = userId;
    const admin = getSupabaseAdmin();

    const { data: company } = await admin
      .from('companies')
      .select('erp_ingestion_mode')
      .eq('id', companyId)
      .maybeSingle();

    const ingestionMode = company?.erp_ingestion_mode;
    if (ingestionMode !== 'unit' && ingestionMode !== 'both') {
      return apiJson(
        {
          error: 'Unit-level ERP ingestion is not enabled for your company. Please enable it in ERP Integration settings.',
          code: 'ingestion_mode_disabled',
        },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rows = Array.isArray(body.rows) ? body.rows : [];
    const plantId = typeof body.plant_id === 'string' ? body.plant_id.trim() : '';
    const productionLineId = typeof body.production_line_id === 'string' ? body.production_line_id.trim() : '';
    const profileKey = typeof body.compliance_profile === 'string' ? body.compliance_profile.trim() : 'universal-gs1';
    const countryCode = typeof body.country_code === 'string' ? body.country_code.trim().toUpperCase() : '';
    const providerKey = typeof body.provider_key === 'string' ? body.provider_key.trim().toLowerCase() : 'csv';
    results.total = rows.length;

    if (!['universal-gs1', 'kenya-configurable-v1'].includes(profileKey)) {
      return apiJson(normalizedError('unsupported_code_profile', `Unit code profile ${profileKey} is not supported by an installed adapter.`), { status: 400 });
    }
    if (!['csv', 'trusttags'].includes(providerKey)) {
      return apiJson(normalizedError('unsupported_provider', `Provider ${providerKey} has no configured serial payload adapter.`), { status: 400 });
    }
    if (profileKey === 'kenya-configurable-v1' && countryCode && countryCode !== 'KE') {
      return apiJson(normalizedError('unsupported_country_profile', 'Kenya configurable profile must use country code KE.'), { status: 400 });
    }

    let codeProfile: ReturnType<typeof unitCodeProfileForKey>;
    if (profileKey === 'kenya-configurable-v1') {
      const { data: storedProfile, error: profileError } = await admin.from('company_compliance_profiles')
        .select('config,enabled').eq('company_id', companyId).eq('country_code', 'KE').eq('profile_key', 'kenya-configurable-v1').maybeSingle();
      if (profileError) return apiJson(normalizedError('profile_unavailable', 'Unable to load the configured Kenya country profile.'), { status: 503 });
      if (!storedProfile || storedProfile.enabled === false) {
        return apiJson(normalizedError('profile_not_configured', 'The Kenya country profile is not configured and enabled for this company.'), { status: 400 });
      }
      codeProfile = unitCodeProfileForKey(profileKey, { ...(storedProfile.config || {}), active: storedProfile.enabled !== false });
    } else {
      codeProfile = unitCodeProfileForKey(profileKey);
    }

    if (rows.length === 0) {
      return apiJson(
        { error: 'No rows provided. CSV must contain unit code data.' },
        { status: 400 }
      );
    }

    if (rows.length > 10000) {
      return apiJson(
        { error: 'Too many rows. Maximum 10,000 rows per import.' },
        { status: 400 }
      );
    }

    if (!plantId || !productionLineId) {
      return apiJson(normalizedError('operational_scope_required', 'Select an authorized plant and production line before importing serials.'), { status: 400 });
    }
    if (!await canUseLine(context, plantId, productionLineId)) {
      return apiJson(normalizedError('operational_scope_forbidden', 'You do not have access to the selected plant and production line.'), { status: 403 });
    }

    const requestId =
      req.headers.get('Idempotency-Key') ||
      req.headers.get('Idempotency-key') ||
      req.headers.get('idempotency-key') ||
      crypto.randomUUID();

    const session = await beginErpImportSession({
      supabase: admin,
      companyId,
      actor: userId,
      importType: 'unit',
      idempotencyKey: requestId,
      requestHash: computeErpImportRequestHash([rows, plantId, productionLineId, profileKey, countryCode, providerKey]),
      totalRows: rows.length,
    });

    if (session.mode === 'replay') {
      return apiJson(session.result, { status: session.responseStatus });
    }

    if (session.mode === 'in_progress') {
      return apiJson(normalizedError('import_in_progress', 'An ERP unit import with this idempotency key is already processing.'), { status: 409 });
    }

    const activeSessionId = session.sessionId;
    sessionId = activeSessionId;

    // Selected SKU Master IDs are resolved inside the authenticated company. The
    // request may carry CSV metadata for consistency checks, but never as the
    // source of truth for a selected master record. Resolve after the idempotency
    // replay check so a retry returns its original terminal response.
    const requestedMasterIds: string[] = rows.flatMap((row: any) => valuesFor(row, ['unit_sku_master_id', 'unitSkuMasterId'])).filter((id: string) => Boolean(id));
    const masterIds = [...new Set<string>(requestedMasterIds)];
    const mastersById = new Map<string, { id: string; sku_code: string; gtin: string; batch: string; expiry: string; mfd: string; mrp: string }>();
    const failSelectedMaster = async (code: string, message: string) => {
      const payload = normalizedError(code, message);
      await completeErpImportSession({ supabase: admin, sessionId: activeSessionId, status: 'failed', responseStatus: 400, result: payload, errorMessage: message, summary: { validated: 0, imported: 0, duplicates: 0, skipped: 0, invalid: rows.length } });
      return apiJson(payload, { status: 400 });
    };
    if (masterIds.length) {
      const { data: masterRows, error: masterError } = await admin
        .from('unit_sku_master')
        .select('id, sku_code, gtin, batch, expiry, mfd, mrp')
        .eq('company_id', companyId)
        .in('id', masterIds)
        .is('deleted_at', null);

      if (masterError) return apiJson(normalizedError('sku_master_unavailable', 'Unable to verify the selected SKU Master record.'), { status: 503 });
      for (const source of masterRows || []) {
        let skuCode = '';
        let batch: string | null = null;
        let expiry: string | null = null;
        let mfd: string | null = null;
        let mrp: string | null = null;
        try {
          skuCode = normalizeSkuCode(source.sku_code).toUpperCase();
          batch = normalizeBatch(source.batch);
          expiry = normalizeDateInput(source.expiry);
          mfd = normalizeDateInput(source.mfd);
          mrp = normalizeOptionalMrp(source.mrp == null ? null : String(source.mrp));
        } catch {
          return failSelectedMaster('incomplete_sku_master', `Selected SKU Master record ${source.sku_code || source.id} has invalid required SKU, batch, manufacturing date, expiry, or MRP metadata. Correct the SKU Master record before importing.`);
        }
        const gtinValidation = source.gtin ? validateGTIN(String(source.gtin).trim()) : null;
        if (!skuCode || !batch || !expiry || !mfd || !mrp || !gtinValidation?.valid || !gtinValidation.normalized) {
          return failSelectedMaster('incomplete_sku_master', `Selected SKU Master record ${source.sku_code || source.id} is missing or has invalid required SKU, GTIN, batch, manufacturing date, expiry, or MRP metadata. Correct the SKU Master record before importing.`);
        }
        mastersById.set(String(source.id), {
          id: String(source.id), sku_code: skuCode, gtin: gtinValidation.normalized,
          batch, expiry, mfd, mrp,
        });
      }
      if (masterIds.some((id) => !mastersById.has(id))) {
        return failSelectedMaster('sku_master_not_found', 'Selected SKU Master record was not found in this company or is inactive. Refresh products and try again.');
      }
    }

    const auditIssues: Array<Record<string, any>> = [];
    const seenSerialKeys = new Set<string>();
    const validRows: UnitInsertRow[] = [];
    const providerValidationStatuses = new Set<string>();
    const duplicateSerials: string[] = [];
    const acceptedLabelReferences: Array<{ id: string; serial: string; gtin: string; generation_batch_id: string; unit_sku_master_id: string; row: number }> = [];
    const validRowNumbers = new Map<string, number>();

    for (let idx = 0; idx < rows.length; idx++) {
      const row = rows[idx];
      const rowNum = idx + 1;

      try {
        const requestedMasterValues = valuesFor(row, ['unit_sku_master_id', 'unitSkuMasterId']);
        if (new Set(requestedMasterValues).size > 1) throw new Error('Conflicting selected SKU Master identifiers were supplied for this row.');
        const requestedMasterId = requestedMasterValues[0] || '';
        const master = requestedMasterId ? mastersById.get(requestedMasterId) : undefined;
        if (requestedMasterId && !master) throw new Error('Selected SKU Master record was not found in this company or is inactive. Refresh products and try again.');
        const conflict = master ? metadataConflict(row, master) : null;
        if (conflict) throw new Error(conflict);

        const skuCode = master?.sku_code || firstNonBlank(row, ['sku_code', 'SKU_CODE']).toUpperCase();
        const batch = master?.batch || firstNonBlank(row, ['batch', 'BATCH', 'batch_number']);
        const expiryDate = master?.expiry || firstNonBlank(row, ['expiry_date', 'EXPIRY_DATE', 'expiry', 'EXPIRY', 'exp']);
        const serialNumber = String(row.serial_number || row.SERIAL_NUMBER || row.serial || '').trim();
        const gtin = master?.gtin || firstNonBlank(row, ['gtin', 'GTIN']) || null;
        const rawMrp = master?.mrp || firstNonBlank(row, ['mrp', 'MRP']);
        const mrp = rawMrp ? normalizeOptionalMrp(rawMrp) : null;
        const rawMfd = master?.mfd || firstNonBlank(row, ['mfd', 'MFD', 'mfg_date', 'manufacturing_date', 'MANUFACTURING_DATE']);
        const mfd = rawMfd ? normalizeDateInput(rawMfd) : null;

        if (!skuCode) {
          results.errors.push({ row: rowNum, error: 'SKU Code is required' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'SKU Code is required' });
          results.invalid++;
          continue;
        }

        if (!batch) {
          results.errors.push({ row: rowNum, error: 'Batch Number is required' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'Batch Number is required', sku_code: skuCode });
          results.invalid++;
          continue;
        }

        if (!expiryDate) {
          results.errors.push({ row: rowNum, error: 'Expiry Date is required' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'Expiry Date is required', sku_code: skuCode, batch });
          results.invalid++;
          continue;
        }

        if (!mrp) {
          results.errors.push({ row: rowNum, error: 'MRP is required. Provide it or select a complete SKU Master record.' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'MRP is required', sku_code: skuCode, batch });
          results.invalid++;
          continue;
        }

        if (!mfd) {
          results.errors.push({ row: rowNum, error: 'Manufacturing date is required. Provide it or select a complete SKU Master record.' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'Manufacturing date is required', sku_code: skuCode, batch });
          results.invalid++;
          continue;
        }

        if (!serialNumber) {
          results.errors.push({ row: rowNum, error: 'Serial Number is required' });
          auditIssues.push({ row: rowNum, category: 'invalid', reason: 'Serial Number is required', sku_code: skuCode, batch, gtin });
          results.invalid++;
          continue;
        }

        const skuId = await resolveLegacySkuIdForCode(admin, companyId, skuCode);

        if (!gtin) {
          results.errors.push({
            row: rowNum,
            error: 'GTIN is required. ERP unit ingestion only accepts valid GS1/GTIN-based codes.',
          });
          auditIssues.push({
            row: rowNum,
            category: 'invalid',
            reason: 'GTIN is required. ERP unit ingestion only accepts valid GS1/GTIN-based codes.',
            sku_code: skuCode,
            batch,
            serial_number: serialNumber,
          });
          results.invalid++;
          continue;
        }

        const { validateGTIN } = await import('@/lib/gs1/gtin');
        const validation = validateGTIN(gtin);
        if (!validation.valid) {
          results.errors.push({ row: rowNum, error: validation.error || 'Invalid GTIN format' });
          auditIssues.push({
            row: rowNum,
            category: 'invalid',
            reason: validation.error || 'Invalid GTIN format',
            sku_code: skuCode,
            batch,
            serial_number: serialNumber,
            gtin,
          });
          results.invalid++;
          continue;
        }
        const finalGtin = validation.normalized!;

        const serialKey = `${companyId}::${finalGtin}::${serialNumber}`;
        if (seenSerialKeys.has(serialKey)) {
          results.duplicates++;
          results.skipped++;
          auditIssues.push({
            row: rowNum,
            category: 'duplicate',
            reason: 'Duplicate GTIN + serial in uploaded file',
            sku_code: skuCode,
            batch,
            serial_number: serialNumber,
            gtin: finalGtin,
          });
          continue;
        }
        seenSerialKeys.add(serialKey);

        const { data: existing } = await admin
          .from('labels_units')
          .select('id')
          .eq('company_id', companyId)
          .eq('gtin', finalGtin)
          .eq('serial', serialNumber)
          .maybeSingle();

        if (existing?.id) {
          results.duplicates++;
          results.skipped++;
          auditIssues.push({
            row: rowNum,
            category: 'duplicate',
            reason: 'GTIN + serial already exists for this company',
            sku_code: skuCode,
            batch,
            serial_number: serialNumber,
            gtin: finalGtin,
          });
          continue;
        }

        let normalizedExpiry = expiryDate;
        if (/^\d{6}$/.test(expiryDate)) {
          const yy = expiryDate.slice(0, 2);
          const mm = expiryDate.slice(2, 4);
          const dd = expiryDate.slice(4, 6);
          normalizedExpiry = `20${yy}-${mm}-${dd}`;
        }

        const normalizedMfd = mfd;

        let payload: string;
        const payloadFields = {
          gtin: finalGtin, expiry: normalizedExpiry, batch, serial: serialNumber,
          mfd: normalizedMfd,
          productRegistration: typeof body.product_registration === 'string' ? body.product_registration.trim() : null,
        };
        try {
          const profileErrors = validateUnitCodeProfile(codeProfile, payloadFields);
          if (profileErrors.length) throw new Error(profileErrors.join('; '));
          const suppliedPayload = firstNonBlank(row, ['payload', 'gs1_payload', 'GS1_PAYLOAD']);
          if (suppliedPayload) {
            const adapter = getSerialPayloadAdapter(providerKey);
            if (!adapter) throw new Error(`Provider ${providerKey} has no configured payload validator.`);
            const validation = adapter.validate(suppliedPayload, payloadFields);
            if (!validation.valid) throw new Error(validation.message || 'Supplied complete payload failed adapter validation.');
            providerValidationStatuses.add(validation.provider_status);
            payload = suppliedPayload;
          } else {
            payload = buildProfileAwareUnitGs1(codeProfile, payloadFields);
          }
        } catch (e: any) {
          results.errors.push({ row: rowNum, error: `Payload generation failed: ${e.message}` });
          auditIssues.push({
            row: rowNum,
            category: 'invalid',
            reason: `Payload generation failed: ${e.message}`,
            sku_code: skuCode,
            batch,
            serial_number: serialNumber,
            gtin: finalGtin,
          });
          results.invalid++;
          continue;
        }

        const unitSkuMasterId = master?.id || await resolveExactUnitSkuMasterId({
          supabase: admin,
          companyId,
          skuCode,
          batch,
          expiry: normalizedExpiry,
          mfd: normalizedMfd,
          mrp,
        });

        if (!unitSkuMasterId) {
          throw new Error('An exact active company SKU Master match is required for imported serials. Select the SKU Master record or correct the supplied metadata.');
        }

        validRows.push({
          company_id: companyId,
          sku_id: skuId,
          unit_sku_master_id: unitSkuMasterId,
          sku_code: skuCode,
          gtin: finalGtin,
          batch,
          mfd: normalizedMfd,
          expiry: normalizedExpiry,
          mrp,
          serial: serialNumber,
          gs1_payload: payload,
          code_mode: 'GS1',
          payload,
        });
        validRowNumbers.set(labelIdentifierKey(finalGtin, serialNumber), rowNum);
      } catch (rowError: any) {
        results.errors.push({ row: rowNum, error: rowError.message || 'Row processing failed' });
        auditIssues.push({ row: rowNum, category: 'invalid', reason: rowError.message || 'Row processing failed' });
        results.invalid++;
      }
    }

    const importBatchByMaster = new Map<string, { id: string; rows: UnitInsertRow[] }>();
    if (validRows.length > 0) {
      const rowsByMaster = new Map<string, UnitInsertRow[]>();
      for (const row of validRows) {
        const group = rowsByMaster.get(row.unit_sku_master_id) || [];
        group.push(row);
        rowsByMaster.set(row.unit_sku_master_id, group);
      }
      for (const [masterId, group] of rowsByMaster) {
        const representative = group[0];
        const created = await createCodeGenerationBatch({
          companyId,
          plantId,
          productionLineId,
          generationFamily: 'UNIT',
          source: 'ERP',
          batchKind: 'imported',
          importSessionId: sessionId,
          unitSkuMasterId: masterId,
          skuId: representative.sku_id,
          skuCodeSnapshot: representative.sku_code,
          gtinSnapshot: representative.gtin,
          productBatchSnapshot: representative.batch,
          codeMode: 'GS1',
          symbolType: 'DATAMATRIX',
          requestedQty: group.length,
          requestId: `erp-import:${sessionId}:${masterId}`,
          createdBy: userId,
          meta: { origin: 'imported', source: 'ERP', import_session_id: sessionId, unit_sku_master_id: masterId },
        });
        importBatchByMaster.set(masterId, { id: created.id, rows: group });
        for (const row of group) {
          row.generation_batch_id = created.id;
          row.import_session_id = sessionId;
          row.plant_id = plantId;
          row.production_line_id = productionLineId;
        }
      }

      const BATCH_SIZE = 1000;

      for (let i = 0; i < validRows.length; i += BATCH_SIZE) {
        const batch = validRows.slice(i, i + BATCH_SIZE);
        const decision = await enforceEntitlement({
          companyId,
          usageType: UsageType.UNIT_LABEL,
          quantity: batch.length,
          requestId: `erp:unit_ingest:${sessionId}:batch:${i / BATCH_SIZE}`,
          metadata: { source: 'erp_unit_ingest', session_id: sessionId },
        });

        if (!decision.allow) {
          await Promise.all([...importBatchByMaster.values()].map(({ id, rows: groupedRows }) => updateCodeGenerationBatch({
            batchId: id, status: 'FAILED', generatedQty: 0, failedQty: groupedRows.length,
            meta: { failure: 'quota_denied', import_session_id: sessionId },
          })));
          const payload = {
            error: String(decision.reason_code || '').toUpperCase().includes('QUOTA_EXCEEDED')
              ? 'Quota exceeded. Please purchase add-ons.'
              : decision.reason_code || 'QUOTA_EXCEEDED',
            code: decision.reason_code || 'QUOTA_EXCEEDED',
            results,
          };

          await completeErpImportSession({
            supabase: admin,
            sessionId,
            status: 'failed',
            responseStatus: 403,
            result: payload,
            errorMessage: payload.error,
            summary: {
              validated: validRows.length,
              imported: results.imported,
              duplicates: results.duplicates,
              skipped: results.skipped,
              invalid: results.invalid,
            },
          });

          return apiJson(payload, { status: 403 });
        }

        const insertion = await insertUnitBatchWithFallback({
          admin,
          batch: batch.map((row) => toLabelsUnitInsertRow(row)),
          results,
        });

        const { inserted, canRefund } = insertion;
        duplicateSerials.push(...insertion.duplicateSerials);
        for (const label of insertion.acceptedLabels) {
          const acceptedRow = batch.find((row) => row.serial === label.serial && row.gtin === label.gtin);
          if (!acceptedRow?.generation_batch_id || !acceptedRow.unit_sku_master_id) throw new Error('Accepted label could not be associated with its exact imported SKU Master batch.');
          acceptedLabelReferences.push({
            id: label.id,
            serial: label.serial,
            gtin: label.gtin,
            generation_batch_id: acceptedRow.generation_batch_id,
            unit_sku_master_id: acceptedRow.unit_sku_master_id,
            row: validRowNumbers.get(labelIdentifierKey(label.gtin, label.serial)) || 0,
          });
        }
        let fatalError = insertion.fatalError;
        const refundQty = canRefund ? batch.length - inserted : 0;
        let verifiedRefund = refundQty === 0;
        if (refundQty > 0) {
          const refund = await refundEntitlement({
            companyId,
            usageType: UsageType.UNIT_LABEL,
            quantity: refundQty,
            consumptionRequestId: `erp:unit_ingest:${sessionId}:batch:${i / BATCH_SIZE}`,
          });
          if (!refund.ok) fatalError = 'QUOTA_RECONCILIATION_REQUIRED';
          else verifiedRefund = true;
        }

        results.imported += inserted;

        if (fatalError) {
          await Promise.all([...importBatchByMaster.values()].map(({ id, rows: groupedRows }) => {
            const generated = groupedRows.filter((row) => acceptedLabelReferences.some((accepted) => accepted.generation_batch_id === id && accepted.gtin === row.gtin && accepted.serial === row.serial)).length;
            return updateCodeGenerationBatch({ batchId: id, status: generated ? 'PARTIAL_FAILED' : 'FAILED', generatedQty: generated, failedQty: groupedRows.length - generated, meta: { failure: String(fatalError), import_session_id: sessionId } });
          }));
          const payload = {
            success: false,
            error: {
              code: canRefund
                ? verifiedRefund ? 'UNIT_INSERT_REJECTED' : 'QUOTA_RECONCILIATION_REQUIRED'
                : 'INSERT_OUTCOME_UNKNOWN',
              message: canRefund && verifiedRefund
                ? `The database rejected part of the import. ${refundQty} unused unit-label quota was refunded; retry with a new request ID.`
                : `Import outcome requires reconciliation: ${fatalError}`,
            },
            quota_refunded: canRefund && verifiedRefund ? refundQty : 0,
            import_session_id: sessionId,
            results,
          };

          const responseStatus = canRefund && verifiedRefund ? 422 : 500;

          await completeErpImportSession({
            supabase: admin,
            sessionId,
            status: 'failed',
            responseStatus,
            result: payload,
            errorMessage: payload.error.message,
            summary: {
              validated: validRows.length,
              imported: results.imported,
              duplicates: results.duplicates,
              skipped: results.skipped,
              invalid: results.invalid,
            },
          });

          return apiJson(payload, { status: responseStatus });
        }
      }

      await Promise.all([...importBatchByMaster.values()].map(({ id, rows: groupedRows }) => {
        const generated = groupedRows.filter((row) => acceptedLabelReferences.some((accepted) => accepted.generation_batch_id === id && accepted.gtin === row.gtin && accepted.serial === row.serial)).length;
        return updateCodeGenerationBatch({ batchId: id, status: 'SUCCESS', generatedQty: generated, failedQty: 0, meta: { accepted_count: generated, import_session_id: sessionId } });
      }));
    }

    const responsePayload = {
      success: true,
      message: `Imported ${results.imported} unit codes. ${results.duplicates} duplicates skipped. ${results.invalid} invalid rows.`,
      results,
      import_session_id: sessionId,
      imported_batches: [...importBatchByMaster.values()].map(({ id, rows: groupedRows }) => ({
        generation_batch_id: id,
        unit_sku_master_id: groupedRows[0]?.unit_sku_master_id,
        accepted_count: groupedRows.filter((row) => acceptedLabelReferences.some((accepted) => accepted.generation_batch_id === id && accepted.gtin === row.gtin && accepted.serial === row.serial)).length,
      })),
      row_results: [
        ...acceptedLabelReferences.map(({ row, ...label }) => ({ ...label, row, status: 'accepted' })),
        ...duplicateSerials.map((serial) => ({ row: rows.findIndex((row: any) => String(row.serial_number || row.SERIAL_NUMBER || row.serial || '').trim() === serial) + 1, serial, status: 'duplicate', reason: 'Serial already exists for this company' })),
        ...auditIssues.map((issue) => ({ row: issue.row, serial: issue.serial_number || '', status: issue.category === 'duplicate' ? 'duplicate' : 'rejected', reason: issue.reason })),
      ],
      code_profile: profileKey,
      country_code: profileKey === 'kenya-configurable-v1' ? 'KE' : null,
      provider: {
        key: providerKey,
        status: providerKey === 'trusttags' ? 'provider_unverified' : 'provider_independent_csv',
        payload_validation_status: [...providerValidationStatuses][0] || 'generated_by_rxtrace',
      },
    };

    await completeErpImportSession({
      supabase: admin,
      sessionId,
      status: 'completed',
      responseStatus: 200,
      result: responsePayload,
      summary: {
        validated: validRows.length,
        imported: results.imported,
        duplicates: results.duplicates,
        skipped: results.skipped,
        invalid: results.invalid,
      },
    });

    try {
      await writeAuditLog({
        companyId,
        actor: userId,
        action: 'ERP_UNIT_INGEST',
        status: results.invalid === 0 && results.errors.length === 0 ? 'success' : 'failed',
        integrationSystem: 'ERP',
        metadata: {
          source: 'ERP',
          imported_by_user_id: userId,
          imported_at: new Date().toISOString(),
          erp_import_session_id: sessionId,
          code_profile: profileKey,
          country_code: profileKey === 'kenya-configurable-v1' ? 'KE' : null,
          provider_key: providerKey,
          validation_result: {
            total: results.total,
            imported: results.imported,
            skipped: results.skipped,
            duplicates: results.duplicates,
            invalid: results.invalid,
          },
          error_count: results.errors.length,
          issue_rows: auditIssues,
        },
      });
    } catch (auditError) {
      console.error('Failed to log ERP ingestion audit:', auditError);
    }

    return apiJson(responsePayload);
  } catch (err: any) {
    const admin = getSupabaseAdmin();
    if (err instanceof ErpImportIdempotencyError) {
      return apiJson(normalizedError('idempotency_conflict', err.message), { status: 409 });
    }

    if (sessionId && companyIdForSession && userIdForSession) {
      const payload = {
        error: err?.message || 'ERP unit code ingestion failed. Please try again or contact support.',
        results,
      };

      try {
        await completeErpImportSession({
          supabase: admin,
          sessionId,
          status: 'failed',
          responseStatus: 500,
          result: payload,
          errorMessage: payload.error,
          summary: {
            validated: Math.max(0, results.total - results.invalid - results.duplicates),
            imported: results.imported,
            duplicates: results.duplicates,
            skipped: results.skipped,
            invalid: results.invalid,
          },
        });
      } catch (sessionError) {
        console.error('Failed to finalize ERP unit import session:', sessionError);
      }
    }

    console.error('ERP Unit Ingestion error:', err);
    return apiJson(
      { error: err?.message || 'ERP unit code ingestion failed. Please try again or contact support.' },
      { status: 500 }
    );
  }
}
