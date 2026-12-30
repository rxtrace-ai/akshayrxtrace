import { deleteConfirmedRows, insertConfirmedRows, requireRefund } from '@/lib/codeGeneration/compensation';
import { generationOperation } from '@/lib/codeGeneration/operation';
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { enforceEntitlement } from '@/lib/entitlement/enforce';
import { UsageType } from '@/lib/entitlement/usageTypes';
import { computeGs1CheckDigit } from '@/app/lib/sscc';
import { checkUserIdempotency, hashRequestBody, storeUserIdempotencyResponse } from '@/lib/user/idempotency';
import { createCodeGenerationBatch, updateCodeGenerationBatch } from '@/lib/codeGeneration/batches';
import { phase1Context, hasPermission } from '@/lib/phase1/auth';
import { recordPermissionDenied, writeAuditEvent } from '@/lib/audit';
import { resolveOperationalContext } from '@/lib/phase1/operationalContext';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_CODES_PER_REQUEST = 1000;
const IDEMPOTENCY_ENDPOINT = 'sscc_generate';
const LEGACY_SSCC_FIELDS = ['sku_code', 'batch', 'expiry_date', 'company_id'] as const;
const SKU_NOT_FOUND_ERROR = 'SKU Master record not found. Create or refresh SKU Master and try again.';
const SKU_GTIN_REQUIRED_ERROR = 'Selected SKU has no GTIN. SSCC generation requires a SKU with a GTIN.';

type PalletRow = {
  id?: string;
  company_id: string;
  sku_id: string | null;
  unit_sku_master_id: string;
  generation_batch_id: string;
  sscc: string;
  sscc_with_ai: string;
};

type CartonRow = {
  id?: string;
  company_id: string;
  sku_id: string | null;
  unit_sku_master_id: string;
  generation_batch_id: string;
  pallet_id: string | null;
  sscc: string;
  sscc_with_ai: string;
};

type BoxRow = {
  id?: string;
  company_id: string;
  sku_id: string | null;
  unit_sku_master_id: string;
  generation_batch_id: string;
  carton_id: string | null;
  pallet_id: string | null;
  sscc: string;
  sscc_with_ai: string;
};

function normalizeDigits(input: unknown): string {
  return String(input ?? '').replace(/[^0-9]/g, '');
}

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

async function resolveSkuForSscc(opts: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  companyId: string;
  unitSkuMasterId: string;
}): Promise<{ skuCode: string; gtin: string; batch: string; expiry: string; legacySkuId: string | null }> {
  const { supabase, companyId, unitSkuMasterId } = opts;

  const { data: unitMaster, error: unitMasterError } = await supabase
    .from('unit_sku_master')
    .select('sku_code, gtin, batch, expiry')
    .eq('company_id', companyId)
    .eq('id', unitSkuMasterId)
    .is('deleted_at', null)
    .maybeSingle();

  if (unitMasterError) throw new Error(unitMasterError.message);

  const skuCode = String(unitMaster?.sku_code || '').trim().toUpperCase();
  const gtin = String(unitMaster?.gtin || '').trim();
  const batch = String(unitMaster?.batch || '').trim();
  const expiry = String(unitMaster?.expiry || '').trim();

  if (!skuCode) throw new Error(SKU_NOT_FOUND_ERROR);
  if (!gtin) throw new Error(SKU_GTIN_REQUIRED_ERROR);

  const { data: legacySku, error: legacySkuError } = await supabase
    .from('skus')
    .select('id')
    .eq('company_id', companyId)
    .eq('sku_code', skuCode)
    .is('deleted_at', null)
    .maybeSingle();

  if (legacySkuError) throw new Error(legacySkuError.message);

  return {
    skuCode,
    gtin,
    batch,
    expiry,
    legacySkuId: legacySku?.id ?? null,
  };
}

function buildSscc(opts: {
  extDigit: number;
  companyPrefixDigits: string;
  serialRefDigits: string;
}) {
  const ext = String(opts.extDigit);
  const prefix = normalizeDigits(opts.companyPrefixDigits);
  const serialRef = normalizeDigits(opts.serialRefDigits);
  const serialLength = Math.max(1, 16 - prefix.length);
  const serialBody = serialRef.padStart(serialLength, '0').slice(-serialLength);
  const body16 = (prefix + serialBody).padStart(16, '0').slice(-16);
  const number17 = (ext + body16).slice(0, 17);
  const check = computeGs1CheckDigit(number17);

  return number17 + check;
}

async function fetchSsccSerialRefs(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  count: number
): Promise<string[]> {
  const { data, error } = await supabase.rpc('next_sscc_serial_refs', { p_count: count });
  if (error) throw new Error(error.message);
  return data.map((row: any) => String(row.serial_ref_digits));
}

async function storeReplay(params: {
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

async function consumeLevelQuota(params: {
  companyId: string;
  usageType: UsageType;
  quantity: number;
  requestId: string;
  metadata: Record<string, any>;
}) {
  if (params.quantity <= 0) return { ok: true, code: null as string | null };
  const decision = await enforceEntitlement({
    companyId: params.companyId,
    usageType: params.usageType,
    quantity: params.quantity,
    requestId: params.requestId,
    metadata: params.metadata,
  });
  if (!decision.allow) {
    return {
      ok: false,
      code: String(decision.reason_code || 'QUOTA_EXCEEDED'),
    };
  }
  return { ok: true, code: null as string | null };
}

async function generate(req: Request) {
  let batchLog: { id: string; batchNo: string } | null = null;
  try {
    const { context, response: authResponse } = await phase1Context(false, req);
    if (!context) return authResponse!;
    if (!hasPermission(context, 'sscc.generate')) {
      await recordPermissionDenied(context, 'sscc.generate', req);
      return NextResponse.json({ success: false, error: { code: 'FORBIDDEN', message: 'Your role cannot generate SSCCs.' } }, { status: 403 });
    }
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
      units_per_box,
      boxes_per_carton,
      cartons_per_pallet,
      number_of_pallets,
      generate_box = false,
      generate_carton = false,
      generate_pallet = false,
      compliance_ack,
      code_type,
      sscc_company_prefix,
      sscc_extension_digit,
    } = body;
    const requestedPlantId = typeof body?.plant_id === 'string' ? body.plant_id : null;
    const requestedLineId = typeof body?.production_line_id === 'string' ? body.production_line_id : null;
    const resolvedScope = await resolveOperationalContext(req, { plantId: requestedPlantId, lineId: requestedLineId, requirePlant: true, requireLine: true });
    if (!resolvedScope.operationalContext) return resolvedScope.response!;
    const operationalPlantId = resolvedScope.operationalContext.plantId;
    const operationalLineId = resolvedScope.operationalContext.lineId;

    const legacyFieldsProvided = LEGACY_SSCC_FIELDS.filter((field) => body?.[field] !== undefined);
    if (legacyFieldsProvided.length > 0) {
      const response = errorResponse(
        'VALIDATION_ERROR',
        'SSCC generation now requires a valid SKU Master selection. Direct fixed-field SSCC generation is no longer supported.',
        400
      );
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (typeof unit_sku_master_id !== 'string' || unit_sku_master_id.trim().length === 0) {
      const response = errorResponse('VALIDATION_ERROR', 'unit_sku_master_id is required', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (!generate_box && !generate_carton && !generate_pallet) {
      const response = errorResponse('VALIDATION_ERROR', 'Select at least one container type (Box, Carton, Pallet)', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (compliance_ack !== true) {
      const response = errorResponse('VALIDATION_ERROR', 'compliance_ack=true is required', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const palletsCount = Number(number_of_pallets);
    const unitsPerBox = Number(units_per_box);
    const boxesPerCarton = Number(boxes_per_carton || 1);
    const cartonsPerPallet = Number(cartons_per_pallet || 1);

    if (!Number.isInteger(palletsCount) || palletsCount <= 0) {
      const response = errorResponse('VALIDATION_ERROR', 'number_of_pallets must be a positive integer', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }
    if (generate_box && (!Number.isInteger(unitsPerBox) || unitsPerBox <= 0)) {
      const response = errorResponse('VALIDATION_ERROR', 'units_per_box must be a positive integer', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }
    if ((generate_box || generate_carton) && (!Number.isInteger(boxesPerCarton) || boxesPerCarton <= 0)) {
      const response = errorResponse('VALIDATION_ERROR', 'boxes_per_carton must be a positive integer', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }
    if ((generate_box || generate_carton || generate_pallet) && (!Number.isInteger(cartonsPerPallet) || cartonsPerPallet <= 0)) {
      const response = errorResponse('VALIDATION_ERROR', 'cartons_per_pallet must be a positive integer', 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const sku = await resolveSkuForSscc({
      supabase,
      companyId: authCompanyId,
      unitSkuMasterId: unit_sku_master_id.trim(),
    });
    const symbolType = code_type === 'QR' || code_type === 'DATAMATRIX' ? code_type : null;

    const boxCount = generate_box ? palletsCount * cartonsPerPallet * boxesPerCarton : 0;
    const cartonCount = generate_carton ? palletsCount * cartonsPerPallet : 0;
    const palletCount = generate_pallet ? palletsCount : 0;
    const totalSSCCCount = boxCount + cartonCount + palletCount;

    if (totalSSCCCount > MAX_CODES_PER_REQUEST) {
      const response = errorResponse('VALIDATION_ERROR', `Requested SSCC volume exceeds limit (${MAX_CODES_PER_REQUEST})`, 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const prefixDigits = normalizeDigits(sscc_company_prefix || '1234567');
    const baseExt = Number(sscc_extension_digit || 0);
    batchLog = await createCodeGenerationBatch({
      companyId: authCompanyId,
      plantId: operationalPlantId,
      productionLineId: operationalLineId,
      generationFamily: 'SSCC',
      source: 'MANUAL',
      unitSkuMasterId: unit_sku_master_id.trim(),
      skuId: sku.legacySkuId,
      skuCodeSnapshot: sku.skuCode,
      gtinSnapshot: sku.gtin,
      productBatchSnapshot: sku.batch || null,
      codeMode: 'GS1',
      symbolType,
      requestedQty: totalSSCCCount,
      requestId: idempotency.kind === 'ok' ? idempotency.key : idempotencyKey,
      createdBy: user.id,
      meta: {
        source: 'sscc_generate',
        units_per_box: unitsPerBox,
        boxes_per_carton: boxesPerCarton,
        cartons_per_pallet: cartonsPerPallet,
        number_of_pallets: palletsCount,
      },
    });
    const batchLogId = batchLog.id;
    const batchNo = batchLog.batchNo;
    const serialRefs = await fetchSsccSerialRefs(supabase, totalSSCCCount);
    let refIndex = 0;
    const nextRef = () => serialRefs[refIndex++];

    const palletDrafts: PalletRow[] = [];
    const cartonDraftGroups: CartonRow[][] = [];
    const boxDraftGroups: BoxRow[][] = [];

    for (let palletIdx = 0; palletIdx < palletsCount; palletIdx++) {
      let palletDraft: PalletRow | null = null;
      if (generate_pallet) {
        const sscc = buildSscc({
          extDigit: baseExt,
          companyPrefixDigits: prefixDigits,
          serialRefDigits: nextRef(),
        });
        palletDraft = {
          company_id: authCompanyId,
          sku_id: sku.legacySkuId,
          unit_sku_master_id: unit_sku_master_id.trim(),
          generation_batch_id: batchLogId,
          sscc,
          sscc_with_ai: `(00)${sscc}`,
        };
        palletDrafts.push(palletDraft);
      }

      const cartonsForPallet: CartonRow[] = [];
      const boxesForPallet: BoxRow[] = [];

      for (let cartonIdx = 0; cartonIdx < cartonsPerPallet; cartonIdx++) {
        let cartonDraft: CartonRow | null = null;
        if (generate_carton) {
          const sscc = buildSscc({
            extDigit: baseExt,
            companyPrefixDigits: prefixDigits,
            serialRefDigits: nextRef(),
          });
          cartonDraft = {
            company_id: authCompanyId,
            sku_id: sku.legacySkuId,
            unit_sku_master_id: unit_sku_master_id.trim(),
            generation_batch_id: batchLogId,
            pallet_id: null,
            sscc,
            sscc_with_ai: `(00)${sscc}`,
          };
          cartonsForPallet.push(cartonDraft);
        }

        if (generate_box) {
          for (let boxIdx = 0; boxIdx < boxesPerCarton; boxIdx++) {
            const sscc = buildSscc({
              extDigit: baseExt,
              companyPrefixDigits: prefixDigits,
              serialRefDigits: nextRef(),
            });
            boxesForPallet.push({
              company_id: authCompanyId,
              sku_id: sku.legacySkuId,
              unit_sku_master_id: unit_sku_master_id.trim(),
              generation_batch_id: batchLogId,
              carton_id: null,
              pallet_id: null,
              sscc,
              sscc_with_ai: `(00)${sscc}`,
            });
          }
        }
      }

      cartonDraftGroups.push(cartonsForPallet);
      boxDraftGroups.push(boxesForPallet);
    }

    const requestKey = `${IDEMPOTENCY_ENDPOINT}:${idempotency.kind === 'ok' ? idempotency.key : 'gen'}`;
    let palletQuotaConsumed = false;
    let cartonQuotaConsumed = false;
    let boxQuotaConsumed = false;
    const insertedPalletIds: string[] = [];
    const insertedCartonIds: string[] = [];
    const insertedBoxIds: string[] = [];

    const rollbackGeneration = async () => {
      if (insertedBoxIds.length > 0) {
        await deleteConfirmedRows(supabase, 'boxes', authCompanyId, insertedBoxIds);
      }
      if (insertedCartonIds.length > 0) {
        await deleteConfirmedRows(supabase, 'cartons', authCompanyId, insertedCartonIds);
      }
      if (insertedPalletIds.length > 0) {
        await deleteConfirmedRows(supabase, 'pallets', authCompanyId, insertedPalletIds);
      }
      if (boxQuotaConsumed) {
        await requireRefund({ companyId: authCompanyId, usageType: UsageType.BOX_LABEL, quantity: boxCount, consumptionRequestId: `${requestKey}:box` });
      }
      if (cartonQuotaConsumed) {
        await requireRefund({ companyId: authCompanyId, usageType: UsageType.CARTON_LABEL, quantity: cartonCount, consumptionRequestId: `${requestKey}:carton` });
      }
      if (palletQuotaConsumed) {
        await requireRefund({ companyId: authCompanyId, usageType: UsageType.PALLET_LABEL, quantity: palletCount, consumptionRequestId: `${requestKey}:pallet` });
      }
    };

    if (palletCount > 0) {
      const consumePallets = await consumeLevelQuota({
        companyId: authCompanyId,
        usageType: UsageType.PALLET_LABEL,
        quantity: palletCount,
        requestId: `${requestKey}:pallet`,
        metadata: { source: 'sscc_generate', level: 'pallet', unit_sku_master_id: unit_sku_master_id.trim() },
      });

      if (!consumePallets.ok) {
        await updateCodeGenerationBatch({
          batchId: batchLogId,
          status: 'FAILED',
          generatedQty: 0,
          failedQty: totalSSCCCount,
          meta: { source: 'sscc_generate', reason_code: consumePallets.code || 'QUOTA_EXCEEDED' },
        });
        const response = errorResponse(consumePallets.code || 'QUOTA_EXCEEDED', 'Quota exceeded. Please purchase add-ons.', 403);
        return NextResponse.json(response.payload, { status: response.status });
      }
      palletQuotaConsumed = true;
    }

    if (cartonCount > 0) {
      const consumeCartons = await consumeLevelQuota({
        companyId: authCompanyId,
        usageType: UsageType.CARTON_LABEL,
        quantity: cartonCount,
        requestId: `${requestKey}:carton`,
        metadata: { source: 'sscc_generate', level: 'carton', unit_sku_master_id: unit_sku_master_id.trim() },
      });

      if (!consumeCartons.ok) {
        await updateCodeGenerationBatch({
          batchId: batchLogId,
          status: 'FAILED',
          generatedQty: 0,
          failedQty: totalSSCCCount,
          meta: { source: 'sscc_generate', reason_code: consumeCartons.code || 'QUOTA_EXCEEDED' },
        });
        if (palletQuotaConsumed) {
          await requireRefund({ companyId: authCompanyId, usageType: UsageType.PALLET_LABEL, quantity: palletCount, consumptionRequestId: `${requestKey}:pallet` });
        }
        const response = errorResponse(consumeCartons.code || 'QUOTA_EXCEEDED', 'Quota exceeded. Please purchase add-ons.', 403);
        return NextResponse.json(response.payload, { status: response.status });
      }
      cartonQuotaConsumed = true;
    }

    if (boxCount > 0) {
      const consumeBoxes = await consumeLevelQuota({
        companyId: authCompanyId,
        usageType: UsageType.BOX_LABEL,
        quantity: boxCount,
        requestId: `${requestKey}:box`,
        metadata: { source: 'sscc_generate', level: 'box', unit_sku_master_id: unit_sku_master_id.trim() },
      });

      if (!consumeBoxes.ok) {
        await updateCodeGenerationBatch({
          batchId: batchLogId,
          status: 'FAILED',
          generatedQty: 0,
          failedQty: totalSSCCCount,
          meta: { source: 'sscc_generate', reason_code: consumeBoxes.code || 'QUOTA_EXCEEDED' },
        });
        if (cartonQuotaConsumed) {
          await requireRefund({ companyId: authCompanyId, usageType: UsageType.CARTON_LABEL, quantity: cartonCount, consumptionRequestId: `${requestKey}:carton` });
        }
        if (palletQuotaConsumed) {
          await requireRefund({ companyId: authCompanyId, usageType: UsageType.PALLET_LABEL, quantity: palletCount, consumptionRequestId: `${requestKey}:pallet` });
        }
        const response = errorResponse(consumeBoxes.code || 'QUOTA_EXCEEDED', 'Quota exceeded. Please purchase add-ons.', 403);
        return NextResponse.json(response.payload, { status: response.status });
      }
      boxQuotaConsumed = true;
    }

    const insertedPallets = await insertConfirmedRows<PalletRow>(supabase, 'pallets', palletDrafts, rollbackGeneration);

    insertedPalletIds.push(...insertedPallets.map((row) => row.id || '').filter(Boolean));

    const palletIdByIndex = insertedPallets.map((row) => row.id || null);
    const cartonsToInsert: CartonRow[] = [];
    for (let palletIdx = 0; palletIdx < cartonDraftGroups.length; palletIdx++) {
      for (const carton of cartonDraftGroups[palletIdx]) {
        cartonsToInsert.push({
          ...carton,
          pallet_id: generate_pallet ? palletIdByIndex[palletIdx] ?? null : null,
        });
      }
    }

    const insertedCartons = await insertConfirmedRows<CartonRow>(supabase, 'cartons', cartonsToInsert, rollbackGeneration);

    insertedCartonIds.push(...insertedCartons.map((row) => row.id || '').filter(Boolean));

    let insertedCartonIndex = 0;
    const boxesToInsert: BoxRow[] = [];
    for (let palletIdx = 0; palletIdx < boxDraftGroups.length; palletIdx++) {
      for (let cartonIdx = 0; cartonIdx < boxDraftGroups[palletIdx].length; cartonIdx += boxesPerCarton) {
        const linkedCartonId =
          generate_carton
            ? insertedCartons[insertedCartonIndex++]?.id ?? null
            : null;
        for (let boxOffset = 0; boxOffset < boxesPerCarton; boxOffset++) {
          const box = boxDraftGroups[palletIdx][cartonIdx + boxOffset];
          if (!box) continue;
          boxesToInsert.push({
            ...box,
            carton_id: linkedCartonId,
            pallet_id: generate_pallet ? palletIdByIndex[palletIdx] ?? null : null,
          });
        }
      }
    }

    const insertedBoxes = await insertConfirmedRows<BoxRow>(supabase, 'boxes', boxesToInsert, rollbackGeneration);

    insertedBoxIds.push(...insertedBoxes.map((row) => row.id || '').filter(Boolean));

    const eventTime = new Date().toISOString();
    const generatedAggregationEvents = [
      ...insertedCartons.map((carton: any) => {
        const children = insertedBoxes.filter((box: any) => box.carton_id === carton.id);
        if (!children.length) return null;
        return {
          company_id: authCompanyId, plant_id: operationalPlantId, production_line_id: operationalLineId, event_type: 'aggregation', event_time: eventTime,
          business_step: 'urn:epcglobal:cbv:bizstep:packing', disposition: 'urn:epcglobal:cbv:disp:in_progress',
          request_id: `sscc-aggregation:${batchLogId}:carton:${carton.id}`, correlation_id: batchLogId,
          created_by: user.id,
          payload: {
            type: 'AggregationEvent', eventTime, eventTimeZoneOffset: '+00:00', action: 'ADD',
            bizStep: 'urn:epcglobal:cbv:bizstep:packing', disposition: 'urn:epcglobal:cbv:disp:in_progress',
            parentID: `https://id.gs1.org/00/${carton.sscc}`,
            childEPCs: children.map((box: any) => `https://id.gs1.org/00/${box.sscc}`),
            ilmd: { lotNumber: sku.batch, itemExpirationDate: sku.expiry },
            'rxtrace:companyId': authCompanyId, 'rxtrace:plantId': operationalPlantId, 'rxtrace:productionLineId': operationalLineId, 'rxtrace:operatorId': user.id,
            'rxtrace:deviceId': null, 'rxtrace:requestId': `sscc-aggregation:${batchLogId}:carton:${carton.id}`,
            'rxtrace:parentCode': carton.sscc, 'rxtrace:parentLevel': 'carton',
            'rxtrace:sscc': carton.sscc, 'rxtrace:ssccWithAi': `(00)${carton.sscc}`,
            'rxtrace:product': { skuCode: sku.skuCode, gtin: sku.gtin, batch: sku.batch, expiry: sku.expiry },
            'rxtrace:children': children.map((box: any) => ({ epc: `https://id.gs1.org/00/${box.sscc}`, sscc: box.sscc, ssccWithAi: `(00)${box.sscc}` })),
          },
        };
      }),
      ...insertedPallets.map((pallet: any) => {
        const children = insertedCartons.filter((carton: any) => carton.pallet_id === pallet.id);
        if (!children.length) return null;
        return {
          company_id: authCompanyId, plant_id: operationalPlantId, production_line_id: operationalLineId, event_type: 'aggregation', event_time: eventTime,
          business_step: 'urn:epcglobal:cbv:bizstep:packing', disposition: 'urn:epcglobal:cbv:disp:in_progress',
          request_id: `sscc-aggregation:${batchLogId}:pallet:${pallet.id}`, correlation_id: batchLogId,
          created_by: user.id,
          payload: {
            type: 'AggregationEvent', eventTime, eventTimeZoneOffset: '+00:00', action: 'ADD',
            bizStep: 'urn:epcglobal:cbv:bizstep:packing', disposition: 'urn:epcglobal:cbv:disp:in_progress',
            parentID: `https://id.gs1.org/00/${pallet.sscc}`,
            childEPCs: children.map((carton: any) => `https://id.gs1.org/00/${carton.sscc}`),
            ilmd: { lotNumber: sku.batch, itemExpirationDate: sku.expiry },
            'rxtrace:companyId': authCompanyId, 'rxtrace:plantId': operationalPlantId, 'rxtrace:productionLineId': operationalLineId, 'rxtrace:operatorId': user.id,
            'rxtrace:deviceId': null, 'rxtrace:requestId': `sscc-aggregation:${batchLogId}:pallet:${pallet.id}`,
            'rxtrace:parentCode': pallet.sscc, 'rxtrace:parentLevel': 'pallet',
            'rxtrace:sscc': pallet.sscc, 'rxtrace:ssccWithAi': `(00)${pallet.sscc}`,
            'rxtrace:product': { skuCode: sku.skuCode, gtin: sku.gtin, batch: sku.batch, expiry: sku.expiry },
            'rxtrace:children': children.map((carton: any) => ({ epc: `https://id.gs1.org/00/${carton.sscc}`, sscc: carton.sscc, ssccWithAi: `(00)${carton.sscc}` })),
          },
        };
      }),
    ].filter(Boolean);
    if (generatedAggregationEvents.length) {
      const { error: eventError } = await supabase.from('traceability_events').insert(generatedAggregationEvents);
      if (eventError) {
        await rollbackGeneration();
        throw new Error('Packaging hierarchy trace events could not be saved; generated SSCCs were rolled back.');
      }
    }

    await updateCodeGenerationBatch({
      batchId: batchLogId,
      status: 'SUCCESS',
      generatedQty: totalSSCCCount,
      failedQty: 0,
      meta: {
        source: 'sscc_generate',
        box_count: boxCount,
        carton_count: cartonCount,
        pallet_count: palletCount,
      },
    });

    try {
      const ssccs = [...insertedBoxes, ...insertedCartons, ...insertedPallets].map((row: any) => String(row.sscc));
      await writeAuditEvent({
        context, action: 'generation.sscc.created', result: 'success', resourceType: 'generation_batch',
        resourceId: batchLogId, plantId: operationalPlantId, productionLineId: operationalLineId,
        request: req, requestId: idempotency.kind === 'ok' ? idempotency.key : null,
        newState: { sku_code: sku.skuCode, batch: sku.batch, quantity: ssccs.length, packaging_level: { boxes: boxCount, cartons: cartonCount, pallets: palletCount } },
        metadata: { ssccs, sku_code: sku.skuCode, batch: sku.batch },
      });
    } catch {
      await rollbackGeneration();
      throw new Error('Generation audit event could not be saved; SSCC labels were rolled back for a safe retry.');
    }

    const response = successResponse({
      batch_no: batchNo,
      batch_id: batchLogId,
      generation_batch_id: batchLogId,
      status: 'SUCCESS',
      pallets: insertedPallets,
      cartons: insertedCartons,
      boxes: insertedBoxes,
    });

    if (idempotency.kind === 'ok') {
      try {
        await storeReplay({
          supabase,
          userId: user.id,
          idempotencyKey: idempotency.key,
          requestHash: idempotency.requestHash,
          payload: response.payload,
          status: response.status,
        });
      } catch (replayError) {
        console.error('[sscc/generate] failed to persist idempotency replay response', replayError);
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
            source: 'sscc_generate',
            error: String(err?.message || err),
          },
        });
      } catch {}
    }
    if (err?.message === SKU_NOT_FOUND_ERROR) {
      const response = errorResponse('NOT_FOUND', err.message, 404);
      return NextResponse.json(response.payload, { status: response.status });
    }

    if (err?.message === SKU_GTIN_REQUIRED_ERROR) {
      const response = errorResponse('VALIDATION_ERROR', err.message, 400);
      return NextResponse.json(response.payload, { status: response.status });
    }

    const response = errorResponse('INTERNAL_ERROR', 'SSCC generation could not be completed. Keep the request ID and check its status before retrying.', 500);
    return NextResponse.json(response.payload, { status: response.status });
  }
}

export const POST = generationOperation('sscc_generate', generate);
