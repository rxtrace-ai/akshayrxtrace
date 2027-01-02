import { deleteConfirmedRows, requireRefund } from '@/lib/codeGeneration/compensation';
import { confirmedRejection } from '@/lib/erp/unitInsert';
import { generationOperation } from '@/lib/codeGeneration/operation';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { buildProfileAwareUnitGs1, unitCodeProfileForKey, validateUnitCodeProfile } from '@/lib/gs1/unitProfile';
import { resolveCodeMode } from '@/lib/codeMode';
import { buildPicUnitPayload } from '@/lib/picPayload';
import { phase1Context } from '@/lib/phase1/auth';
import { enforceEntitlement } from '@/lib/entitlement/enforce';
import { UsageType } from '@/lib/entitlement/usageTypes';
import { generateUnitSerial } from '@/lib/serial/unitSerial';
import { createFreshSerialCandidates } from '@/lib/serial/freshCandidates';
import { checkUserIdempotency, hashRequestBody, storeUserIdempotencyResponse } from '@/lib/user/idempotency';
import { createCodeGenerationBatch, updateCodeGenerationBatch } from '@/lib/codeGeneration/batches';
import { gs1DigitalLink } from '@/lib/epcis/v2';
import { writeAuditEvent } from '@/lib/audit';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';

const MAX_UNITS_PER_REQUEST = 1000;
const DB_INSERT_BATCH_SIZE = 1000;
const MAX_SERIAL_RETRY_ATTEMPTS = 5;
const IDEMPOTENCY_ENDPOINT = 'unit_create';
const LEGACY_UNIT_FIELDS = [
  'sku_code',
  'sku_name',
  'gtin',
  'batch',
  'mfd',
  'expiry',
  'mrp',
  'company_name',
] as const;

type UnitLabelRow = {
  company_id: string;
  sku_id: string | null;
  unit_sku_master_id: string;
  generation_batch_id: string;
  gtin: string | null;
  batch: string;
  mfd: string;
  expiry: string;
  mrp: unknown;
  serial: string;
  gs1_payload: string;
  code_mode: 'GS1' | 'PIC';
  payload: string;
};

type UnitMasterSnapshot = {
  sku_code: string;
  gtin: string | null;
  batch: string;
  mfd: string | null;
  expiry: string;
  mrp: string | null;
};

function errorResponse(code: string, message: string, status: number) {
  return {
    payload: {
      success: false,
      error: {
        code,
        message,
      },
    },
    status,
  };
}

function successResponse(payload: Record<string, unknown>) {
  return {
    payload: {
      success: true,
      data: payload,
      ...payload,
    },
    status: 200,
  };
}

function isUniqueViolation(error: any) {
  return error?.code === '23505';
}

async function maybeStoreSuccessfulReplay(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  userId: string;
  idempotencyKey: string | null;
  requestHash: string;
  payload: any;
  status: number;
}) {
  if (!params.idempotencyKey) return;
  await storeUserIdempotencyResponse({
    supabase: params.supabase,
    userId: params.userId,
    endpoint: IDEMPOTENCY_ENDPOINT,
    idempotencyKey: params.idempotencyKey,
    requestHash: params.requestHash,
    statusCode: params.status,
    payload: params.payload,
    correlationId: params.idempotencyKey,
  });
}

async function generate(req: Request) {
  let batchLog: { id: string; batchNo: string } | null = null;
  try {
    const { context, response: authResponse } = await phase1Context(false, req);
    if (!context) return authResponse!;
    const supabase = getSupabaseAdmin();
    const user = { id: context.userId };
    const authCompanyId = context.companyId;

    const body = await req.json();
    const idempotencyKey =
      req.headers.get('Idempotency-Key') ||
      req.headers.get('idempotency-key') ||
      req.headers.get('x-idempotency-key') ||
      null;
    const requestHash = hashRequestBody(body);
    const idempotency = await checkUserIdempotency({
      supabase,
      userId: user.id,
      endpoint: IDEMPOTENCY_ENDPOINT,
      idempotencyKey,
      requestHash,
    });

    if (idempotency.kind === 'conflict') {
      const response = errorResponse('IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different request payload', 409);
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (idempotency.kind === 'replay') {
      return NextResponse.json(idempotency.payload, { status: idempotency.statusCode });
    }

    const {
      unit_sku_master_id,
      company_id: requestedCompanyId,
      quantity,
      code_type,
      compliance_ack,
      compliance_profile,
      product_registration,
    } = body;
    const requestedPlantId = typeof body?.plant_id === 'string' ? body.plant_id : null;
    const requestedLineId = typeof body?.production_line_id === 'string' ? body.production_line_id : null;
    const resolvedScope = await resolveOperationalContext(req, { plantId: requestedPlantId, lineId: requestedLineId, requirePlant: true, requireLine: true });
    if (!resolvedScope.operationalContext) return resolvedScope.response!;
    const operationalPlantId = resolvedScope.operationalContext.plantId;
    const operationalLineId = resolvedScope.operationalContext.lineId;

    if (requestedCompanyId && requestedCompanyId !== authCompanyId) {
      const response = errorResponse('FORBIDDEN', 'Forbidden', 403);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const legacyFieldsProvided = LEGACY_UNIT_FIELDS.filter((field) => body?.[field] !== undefined);
    if (legacyFieldsProvided.length > 0) {
      const response = errorResponse(
        'VALIDATION_ERROR',
        'Unit generation now requires a valid SKU Master selection. Direct fixed-field Unit generation is no longer supported.',
        400
      );
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (typeof unit_sku_master_id !== 'string' || unit_sku_master_id.trim().length === 0) {
      const response = errorResponse(
        'VALIDATION_ERROR',
        'unit_sku_master_id is required. Select a valid SKU Master record and try again.',
        400
      );
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (!compliance_ack) {
      const response = errorResponse('VALIDATION_ERROR', 'compliance_ack=true is required', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const qty = Number(quantity);
    if (!Number.isFinite(qty) || !Number.isInteger(qty) || qty <= 0) {
      const response = errorResponse('VALIDATION_ERROR', 'quantity must be a positive integer', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }
    if (qty > MAX_UNITS_PER_REQUEST) {
      const response = errorResponse('VALIDATION_ERROR', `quantity exceeds limit (${MAX_UNITS_PER_REQUEST})`, 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const { data: unitMaster, error: unitMasterError } = await supabase
      .from('unit_sku_master')
      .select('id, sku_code, gtin, batch, mfd, expiry, mrp')
      .eq('id', unit_sku_master_id.trim())
      .eq('company_id', authCompanyId)
      .is('deleted_at', null)
      .maybeSingle();

    if (unitMasterError) {
      const response = errorResponse('UNAVAILABLE', 'Unable to load the selected product batch right now.', 503);
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (!unitMaster) {
      const response = errorResponse('NOT_FOUND', 'Selected SKU Master record not found or is inactive. Refresh the page and try again.', 404);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const masterSnapshot: UnitMasterSnapshot = {
      sku_code: String(unitMaster.sku_code ?? '').trim(),
      gtin: typeof unitMaster.gtin === 'string' ? unitMaster.gtin.trim() : null,
      batch: String(unitMaster.batch ?? '').trim(),
      mfd: typeof unitMaster.mfd === 'string' ? unitMaster.mfd : null,
      expiry: String(unitMaster.expiry ?? '').trim(),
      mrp: unitMaster.mrp == null ? null : String(unitMaster.mrp),
    };

    const resolvedSkuCode = masterSnapshot.sku_code;
    const resolvedBatch = masterSnapshot.batch;
    const resolvedExpiry = masterSnapshot.expiry;
    const resolvedMfd = String(masterSnapshot.mfd ?? '').trim() || resolvedExpiry;
    const resolvedMrp = masterSnapshot.mrp;
    const resolvedGtinRaw = typeof masterSnapshot.gtin === 'string' ? masterSnapshot.gtin : '';

    if (!resolvedSkuCode || !resolvedBatch || !resolvedExpiry) {
      const reasonCode = !resolvedBatch ? 'missing_batch' : 'incomplete_sku_master';
      try {
        await writeAuditEvent({
          context, action: `generation.unit.${reasonCode}`, result: 'failed', resourceType: 'generation_attempt',
          resourceId: unit_sku_master_id.trim(), request: req, requestId: idempotencyKey,
          plantId: operationalPlantId, productionLineId: operationalLineId,
          newState: { reason_code: reasonCode }, errorReason: 'The selected SKU Master record is incomplete.',
        });
      } catch { console.warn('phase44_generation_validation_audit_failed'); }
      const response = errorResponse(
        'VALIDATION_ERROR',
        'Selected SKU Master record is incomplete. Create a new valid SKU Master record and try again.',
        400
      );
      return NextResponse.json(response.payload, { status: response.status });
    }

    const codeMode = resolveCodeMode({ gtin: resolvedGtinRaw || null });
    let gtinForStorage = resolvedGtinRaw;
    const normalizedSkuCode = String(resolvedSkuCode).trim().toUpperCase();

    if (codeMode === 'GS1') {
      const { validateGTIN } = await import('@/lib/gs1/gtin');
      const validation = validateGTIN(gtinForStorage);
      if (!validation.valid || !validation.normalized) {
        try {
          await writeAuditEvent({
            context, action: 'generation.unit.invalid_gtin', result: 'failed', resourceType: 'generation_attempt',
            resourceId: unit_sku_master_id.trim(), request: req, requestId: idempotencyKey,
            plantId: operationalPlantId, productionLineId: operationalLineId,
            newState: { reason_code: 'invalid_gtin', sku_code: normalizedSkuCode },
            errorReason: 'The selected SKU has an invalid GTIN.',
          });
        } catch { console.warn('phase44_generation_validation_audit_failed'); }
        const response = errorResponse('VALIDATION_ERROR', validation.error || 'Invalid GTIN format', 400);
        return NextResponse.json(response.payload, { status: response.status });
      }
      gtinForStorage = validation.normalized;
    }

    let codeProfile = unitCodeProfileForKey('universal-gs1');
    if (compliance_profile === 'kenya') {
      if (codeMode !== 'GS1') {
        const response = errorResponse('VALIDATION_ERROR', 'The Kenya profile requires a valid GS1 GTIN.', 400);
        return NextResponse.json(response.payload, { status: response.status });
      }
      const { data: storedProfile } = await supabase.from('company_compliance_profiles')
        .select('config,enabled').eq('company_id', authCompanyId).eq('country_code', 'KE').limit(1).maybeSingle();
      codeProfile = unitCodeProfileForKey('kenya-configurable-v1', { ...(storedProfile?.config || {}), active: storedProfile?.enabled !== false });
      const profileErrors = validateUnitCodeProfile(codeProfile, {
        gtin: gtinForStorage, batch: resolvedBatch, mfd: masterSnapshot.mfd,
        expiry: resolvedExpiry, productRegistration: String(product_registration || '').trim(),
      });
      if (profileErrors.length) {
        const response = errorResponse('COMPLIANCE_VALIDATION_ERROR', profileErrors.join('; '), 400);
        return NextResponse.json(response.payload, { status: response.status });
      }
    }

    const { data: sku, error: skuErr } = await supabase
      .from('skus')
      .select('id')
      .eq('company_id', authCompanyId)
      .eq('sku_code', normalizedSkuCode)
      .is('deleted_at', null)
      .maybeSingle();

    if (skuErr) {
      throw skuErr;
    }

    const legacySkuId = sku?.id ?? null;
    const symbolType = code_type === 'QR' || code_type === 'DATAMATRIX' ? code_type : null;
    const expiryYYMMDD = (() => {
      const dt = new Date(String(resolvedExpiry));
      const yy = String(dt.getFullYear()).slice(-2);
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const dd = String(dt.getDate()).padStart(2, '0');
      return `${yy}${mm}${dd}`;
    })();
    const mfgYYMMDD = (() => {
      const dt = new Date(String(resolvedMfd));
      const yy = String(dt.getFullYear()).slice(-2);
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const dd = String(dt.getDate()).padStart(2, '0');
      return `${yy}${mm}${dd}`;
    })();

    batchLog = await createCodeGenerationBatch({
      companyId: authCompanyId,
      plantId: operationalPlantId,
      productionLineId: operationalLineId,
      generationFamily: 'UNIT',
      source: 'MANUAL',
      unitSkuMasterId: unit_sku_master_id.trim(),
      skuId: legacySkuId,
      skuCodeSnapshot: resolvedSkuCode,
      gtinSnapshot: codeMode === 'GS1' ? gtinForStorage : null,
      productBatchSnapshot: resolvedBatch,
      codeMode,
      symbolType,
      requestedQty: qty,
      requestId: idempotency.kind === 'ok' ? idempotency.key : idempotencyKey,
      createdBy: user.id,
      meta: {
        source: 'unit_create',
        unit_sku_master_id: unit_sku_master_id.trim(),
        compliance_profile: compliance_profile === 'kenya' ? 'kenya-configurable-v1' : 'universal-gs1',
        ...(compliance_profile === 'kenya' ? { product_registration: String(product_registration || '').trim() } : {}),
      },
    });
    const batchLogId = batchLog.id;
    const batchNo = batchLog.batchNo;

    const buildPayloadForSerial = (serial: string) =>
      codeMode === 'GS1'
        ? buildProfileAwareUnitGs1(codeProfile, {
            gtin: gtinForStorage,
            expiry: resolvedExpiry,
            mfd: masterSnapshot.mfd,
            batch: resolvedBatch,
            serial,
            productRegistration: String(product_registration || '').trim(),
          })
        : buildPicUnitPayload({
            sku: normalizedSkuCode,
            batch: String(resolvedBatch),
            expiryYYMMDD,
            mfgYYMMDD,
            serial,
            mrp: resolvedMrp || undefined,
          });

    const createRow = (serial: string): UnitLabelRow => {
      const payload = buildPayloadForSerial(serial);
      return {
        company_id: authCompanyId,
        sku_id: legacySkuId,
        unit_sku_master_id: unit_sku_master_id.trim(),
        generation_batch_id: batchLogId,
        gtin: codeMode === 'GS1' ? gtinForStorage : null,
        batch: resolvedBatch,
        mfd: resolvedMfd,
        expiry: resolvedExpiry,
        mrp: resolvedMrp,
        serial,
        gs1_payload: payload,
        code_mode: codeMode,
        payload,
      };
    };

    const usedSerials = new Set<string>();
    const rows: UnitLabelRow[] = [];
    for (const serial of createFreshSerialCandidates(qty, generateUnitSerial, usedSerials)) {
      usedSerials.add(serial);
      rows.push(createRow(serial));
    }

    const regenerateBatchSerials = async (batchRows: UnitLabelRow[]) => {
      const { data: existing, error: existingError } = await supabase.from('labels_units')
        .select('serial').eq('company_id', authCompanyId).in('serial', batchRows.map((row) => row.serial));
      if (existingError) throw existingError;
      const existingSerials = new Set((existing || []).map((row: { serial: string }) => row.serial));
      const previousCandidates = new Set([...usedSerials, ...batchRows.map((row) => row.serial), ...existingSerials]);
      const replacements = createFreshSerialCandidates(batchRows.length, generateUnitSerial, previousCandidates);
      for (let i = 0; i < batchRows.length; i += 1) {
        const row = batchRows[i];
        const serial = replacements[i];
        usedSerials.add(serial);
        const payload = buildPayloadForSerial(serial);
        row.serial = serial;
        row.gs1_payload = payload;
        row.payload = payload;
      }
    };

    const insertedUnitIds: string[] = [];
    const consumed: Array<{ requestId: string; quantity: number }> = [];
    const rollbackGeneration = async () => {
      await deleteConfirmedRows(supabase, 'labels_units', authCompanyId, insertedUnitIds);
      for (const debit of consumed) {
        await requireRefund({ companyId: authCompanyId, usageType: UsageType.UNIT_LABEL,
          quantity: debit.quantity, consumptionRequestId: debit.requestId });
      }
    };

    for (let i = 0; i < rows.length; i += DB_INSERT_BATCH_SIZE) {
      const batch = rows.slice(i, i + DB_INSERT_BATCH_SIZE);
      // Check the database before attempting the insert. The unique constraint remains
      // the final race-safe guard; any collision is discarded and regenerated below.
      await regenerateBatchSerials(batch);
      const consumptionRequestId = `${IDEMPOTENCY_ENDPOINT}:${idempotency.kind === 'ok' ? idempotency.key : 'gen'}:batch:${i / DB_INSERT_BATCH_SIZE}`;
      const decision = await enforceEntitlement({
        companyId: authCompanyId,
        usageType: UsageType.UNIT_LABEL,
        quantity: batch.length,
        requestId: consumptionRequestId,
        metadata: {
          source: 'unit_create',
          unit_sku_master_id: unit_sku_master_id.trim(),
          code_mode: codeMode,
        },
      });

      if (!decision.allow) {
        await updateCodeGenerationBatch({
          batchId: batchLogId,
          status: 'FAILED',
          generatedQty: 0,
          failedQty: qty,
          meta: {
            source: 'unit_create',
            reason_code: String(decision.reason_code || 'QUOTA_EXCEEDED'),
          },
        });
        await rollbackGeneration();
        const isQuotaError = String(decision.reason_code || '').toUpperCase().includes('QUOTA_EXCEEDED');
        const response = errorResponse(
          String(decision.reason_code || 'QUOTA_EXCEEDED'),
          isQuotaError ? 'Quota exceeded. Please purchase add-ons.' : String(decision.reason_code || 'QUOTA_EXCEEDED'),
          403
        );
        return NextResponse.json(response.payload, { status: response.status });
      }
      consumed.push({ requestId: consumptionRequestId, quantity: batch.length });

      let inserted = false;
      let attempts = 0;

      while (!inserted) {
        const { data, error } = await supabase.from('labels_units').insert(batch).select('id');
        if (!error) {
          if (!Array.isArray(data) || data.length !== batch.length || data.some(row => !row.id)) {
            throw new Error('INSERT_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED');
          }
          insertedUnitIds.push(...(((data as Array<{ id: string }>) || []).map((row) => row.id)));
          inserted = true;
          continue;
        }

        if (!confirmedRejection(error.code)) throw new Error('INSERT_OUTCOME_UNKNOWN_RECONCILIATION_REQUIRED');
        if (!isUniqueViolation(error)) {
          await updateCodeGenerationBatch({
            batchId: batchLogId,
            status: 'FAILED',
            generatedQty: 0,
            failedQty: qty,
            meta: {
              source: 'unit_create',
              error: String(error?.message || error),
            },
          });
          await rollbackGeneration();
          throw error;
        }

        attempts += 1;
        if (attempts >= MAX_SERIAL_RETRY_ATTEMPTS) {
          await updateCodeGenerationBatch({
            batchId: batchLogId,
            status: 'FAILED',
            generatedQty: 0,
            failedQty: qty,
            meta: {
              source: 'unit_create',
              reason_code: 'duplicate_serial',
              error: 'Duplicate serial detected after retries',
            },
          });
          await rollbackGeneration();
          const response = errorResponse('CONFLICT', 'Generation request FAILED after serial collisions. No labels were committed and quota was refunded. Start a new generation request to receive fresh serials.', 409);
          return NextResponse.json(response.payload, { status: response.status });
        }

        await regenerateBatchSerials(batch);
      }
    }

    await updateCodeGenerationBatch({
      batchId: batchLogId,
      status: 'SUCCESS',
      generatedQty: rows.length,
      failedQty: 0,
      meta: {
        source: 'unit_create',
        generated: rows.length,
      },
    });

    if (codeMode === 'GS1') {
      const requestId = `unit-commissioning:${batchLogId}`;
      const eventTime = new Date().toISOString();
      const payload = {
        type: 'ObjectEvent', eventTime, eventTimeZoneOffset: '+00:00', action: 'ADD',
        bizStep: 'urn:epcglobal:cbv:bizstep:commissioning', disposition: 'urn:epcglobal:cbv:disp:active',
        epcList: rows.map((row) => gs1DigitalLink(String(gtinForStorage), row.serial)),
        ilmd: { lotNumber: resolvedBatch, itemExpirationDate: resolvedExpiry },
        'rxtrace:companyId': authCompanyId, 'rxtrace:plantId': operationalPlantId, 'rxtrace:productionLineId': operationalLineId,
        'rxtrace:operatorId': user.id, 'rxtrace:requestId': requestId,
      };
      const { error: eventError } = await supabase.from('traceability_events').insert({
        company_id: authCompanyId, plant_id: operationalPlantId, event_type: 'commissioning', event_time: eventTime,
        business_step: 'urn:epcglobal:cbv:bizstep:commissioning', disposition: 'urn:epcglobal:cbv:disp:active',
        production_line_id: operationalLineId,
        request_id: requestId, correlation_id: requestId, payload, created_by: user.id,
      });
      if (eventError) {
        const { data: existing } = await supabase.from('traceability_events').select('id,payload').eq('company_id', authCompanyId).eq('event_type', 'commissioning').eq('request_id', requestId).maybeSingle();
        const sameEpcs = Array.isArray((existing?.payload as any)?.epcList) && JSON.stringify((existing?.payload as any).epcList) === JSON.stringify(payload.epcList);
        if (!existing || !sameEpcs) {
          await rollbackGeneration();
          throw new Error('Commissioning trace event could not be saved; generated labels were rolled back for a safe retry.');
        }
      }
    }

    try {
      await writeAuditEvent({
        context, action: 'generation.unit.created', result: 'success', resourceType: 'generation_batch',
        resourceId: batchLogId, plantId: operationalPlantId, productionLineId: operationalLineId,
        request: req, requestId: idempotency.kind === 'ok' ? idempotency.key : null,
        newState: { sku_code: normalizedSkuCode, batch: resolvedBatch, quantity: rows.length },
        metadata: { serials: rows.map((row) => row.serial), sku_code: normalizedSkuCode, batch: resolvedBatch },
      });
    } catch {
      await rollbackGeneration();
      throw new Error('Generation audit event could not be saved; unit labels were rolled back for a safe retry.');
    }

    const response = successResponse({
      batch_no: batchNo,
      batch_id: batchLogId,
      generation_batch_id: batchLogId,
      status: 'SUCCESS',
      generated: rows.length,
      items: rows.map((row) => ({
        serial: row.serial,
        gs1: row.payload ?? row.gs1_payload,
        payload: row.payload ?? row.gs1_payload,
        code_mode: row.code_mode,
      })),
    });

    if (idempotency.kind === 'ok') {
      try {
        await maybeStoreSuccessfulReplay({
          supabase,
          userId: user.id,
          idempotencyKey: idempotency.key,
          requestHash: idempotency.requestHash,
          payload: response.payload,
          status: response.status,
        });
      } catch (replayError) {
        console.error('[unit/create] failed to persist idempotency replay response', replayError);
      }
    }

    return NextResponse.json(response.payload, { status: response.status });
  } catch (err: any) {
    if (batchLog) {
      try {
        await updateCodeGenerationBatch({
          batchId: batchLog.id,
          status: 'FAILED',
          meta: {
            source: 'unit_create',
            error: String(err?.message || err),
          },
        });
      } catch {}
    }
    const status =
      err?.code === 'PAST_DUE' || err?.code === 'SUBSCRIPTION_INACTIVE'
        ? 402
        : 500;
    const response = errorResponse(
      err?.code === 'PAST_DUE' || err?.code === 'SUBSCRIPTION_INACTIVE' ? String(err.code) : 'INTERNAL_ERROR',
      err?.code === 'PAST_DUE' ? 'Your subscription needs attention before code generation can continue.'
        : err?.code === 'SUBSCRIPTION_INACTIVE' ? 'Code generation is unavailable under the current subscription.'
          : 'Unit generation could not be completed. Keep the request ID and check its status before retrying.',
      status
    );
    return NextResponse.json(response.payload, { status: response.status });
  }
}

export const POST = generationOperation('unit_create', generate);
