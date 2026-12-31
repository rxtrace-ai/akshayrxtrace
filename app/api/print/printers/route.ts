import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant, canUseLine, hasPermission } from '@/lib/phase1/auth';
import { canSavePrinterProfile, validatePrinterProfile } from '@/lib/printCenter/printer';

export async function GET(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.execute') && !hasPermission(context, 'audit.view')) return NextResponse.json({ error: 'Your role cannot view printer profiles.' }, { status: 403 });
  let query = getSupabaseAdmin().from('print_printer_profiles').select('*').eq('company_id', context.companyId).order('plant_id').order('production_line').order('printer_name');
  if (new URL(req.url).searchParams.get('include_inactive') !== 'true' || !hasPermission(context, 'print.manage')) query = query.eq('is_active', true);
  const { data, error } = await query;
  if (error) return NextResponse.json({ error: 'Unable to load printer profiles' }, { status: 500 });
  const items: any[] = [];
  for (const item of data || []) if (await canUsePlant(context, item.plant_id) && await canUseLine(context, item.plant_id, item.production_line_id)) items.push(item);
  return NextResponse.json({ items });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.manage')) return NextResponse.json({ error: 'Your role cannot manage printer profiles.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const plantId = body.plant_id ? String(body.plant_id) : null;
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const lineId = String(body.production_line_id || '');
  if (!plantId || !lineId) return NextResponse.json({ error: 'Select a plant and production line' }, { status: 400 });
  const admin = getSupabaseAdmin();
  const { data: selectedLine } = await admin.from('plant_production_lines').select('id,name').eq('company_id', context.companyId).eq('plant_id', plantId).eq('id', lineId).eq('is_active', true).maybeSingle();
  if (!selectedLine) return NextResponse.json({ error: 'Production line does not belong to the selected plant' }, { status: 400 });
  if (!await canUseLine(context, plantId, lineId)) return NextResponse.json({ error: 'Production line access denied' }, { status: 403 });
  const line = String(selectedLine.name);
  const name = String(body.printer_name || '').trim();
  const connection = String(body.connection_type || '');
  const printerType = String(body.printer_type || (connection === 'windows' || connection === 'usb' ? 'label' : connection === 'ethernet' ? 'industrial' : 'manual')).toLowerCase();
  const protocol = body.protocol ? String(body.protocol).trim().slice(0, 120) : '';
  const supported: string[] = Array.isArray(body.supported_formats) ? [...new Set<string>(body.supported_formats.map((v: unknown) => String(v).toLowerCase()))] : [];
  const validation=validatePrinterProfile({name,line,connection,formats:supported,ip:body.ip_address,port:Number(body.port),baudRate:Number(body.baud_rate),localIdentifier:body.local_identifier,printerType,protocol});
  if (!validation.ok) return NextResponse.json({error:validation.error},{status:400});
  if (!validation.modelProtocolRequired && !canSavePrinterProfile(body.connection_tested===true,body.confirmed===true)) return NextResponse.json({ error: 'Test the connection and confirm the printer before saving its profile' }, { status: 400 });
  const row = {
    company_id: context.companyId, plant_id: plantId, production_line: line, production_line_id: lineId,
    printer_name: name, brand: body.brand ? String(body.brand).trim() : null, model: body.model ? String(body.model).trim() : null,
    printer_type: printerType,
    connection_type: connection, local_identifier: body.local_identifier ? String(body.local_identifier) : null,
    ip_address: body.ip_address ? String(body.ip_address) : null, port: body.port ? Number(body.port) : null,
    baud_rate: body.baud_rate ? Number(body.baud_rate) : null, supported_formats: supported,
    protocol: protocol || null, device_id: body.device_id ? String(body.device_id).slice(0, 160) : null,
    windows_queue_name: body.windows_queue_name ? String(body.windows_queue_name).slice(0, 160) : (connection === 'windows' ? String(body.local_identifier || '').slice(0, 160) || null : null),
    usb_identifier: body.usb_identifier ? String(body.usb_identifier).slice(0, 160) : (connection === 'usb' ? String(body.local_identifier || '').slice(0, 160) || null : null),
    default_template: body.default_template || 'standard-unit', last_connection_status: validation.modelProtocolRequired ? 'unknown' : 'connected',
    last_connection_at: validation.modelProtocolRequired ? null : new Date().toISOString(), created_by: context.userId,
  };
  const { data, error } = await admin.from('print_printer_profiles').insert(row).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to save printer profile' }, { status: 500 });
  return NextResponse.json({ item: data, model_protocol_required: validation.modelProtocolRequired }, { status: 201 });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context(false, req);
  if (!context) return response!;
  if (!hasPermission(context, 'print.manage')) return NextResponse.json({ error: 'Your role cannot manage printer profiles.' }, { status: 403 });
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error:'Invalid JSON body' }, { status:400 }); }
  const id = String(body?.id || '');
  const status = String(body?.last_connection_status || '');
  if (!id) return NextResponse.json({ error:'Printer ID is required' }, { status:400 });
  const admin = getSupabaseAdmin();
  const { data: existing } = await admin.from('print_printer_profiles').select('*').eq('company_id',context.companyId).eq('id',id).maybeSingle();
  if (!existing) return NextResponse.json({ error:'Printer profile is unavailable in this company' }, { status:404 });
  if (!await canUseLine(context, existing.plant_id, existing.production_line_id)) return NextResponse.json({ error:'Production line access denied' }, { status:403 });
  const patch: Record<string, unknown> = { updated_at:new Date().toISOString() };
  if (typeof body?.is_active === 'boolean') patch.is_active = body.is_active;
  if (['connected','failed','offline'].includes(status)) { patch.last_connection_status = status; patch.last_connection_at = new Date().toISOString(); }
  if (body?.edit === true) {
    const name = String(body.printer_name || existing.printer_name).trim();
    const model = String(body.model || existing.model || '').trim();
    const connection = String(body.connection_type || existing.connection_type);
    const printerType = String(body.printer_type || existing.printer_type || 'manual').toLowerCase();
    const protocol = body.protocol !== undefined ? String(body.protocol || '').trim().slice(0, 120) : String(existing.protocol || '');
    const formats = Array.isArray(body.supported_formats) ? body.supported_formats.map((value: unknown) => String(value).toLowerCase()) : existing.supported_formats;
    const validation = validatePrinterProfile({ name, line:existing.production_line, connection, formats, ip:body.ip_address ?? existing.ip_address, port:Number(body.port ?? existing.port), baudRate:Number(body.baud_rate ?? existing.baud_rate), localIdentifier:body.local_identifier ?? existing.local_identifier, printerType, protocol });
    if (!validation.ok) return NextResponse.json({ error:validation.error }, { status:400 });
    if (!validation.modelProtocolRequired && (body.connection_tested !== true || body.confirmed !== true)) return NextResponse.json({ error:'Test and confirm changes before saving' }, { status:400 });
    Object.assign(patch, {
      printer_name:name, model, brand:body.brand ?? existing.brand, printer_type:printerType, protocol:protocol || null,
      device_id:body.device_id ?? existing.device_id, connection_type:connection, supported_formats:formats,
      ip_address:body.ip_address ?? existing.ip_address, port:body.port ?? existing.port, baud_rate:body.baud_rate ?? existing.baud_rate,
      local_identifier:body.local_identifier ?? existing.local_identifier, windows_queue_name:body.windows_queue_name ?? existing.windows_queue_name,
      usb_identifier:body.usb_identifier ?? existing.usb_identifier,
      last_connection_status:validation.modelProtocolRequired ? 'unknown' : 'connected',
      last_connection_at:validation.modelProtocolRequired ? null : new Date().toISOString(),
    });
  }
  if (Object.keys(patch).length === 1) return NextResponse.json({ error:'No printer changes supplied' }, { status:400 });
  const { data, error } = await admin.from('print_printer_profiles').update(patch).eq('company_id',context.companyId).eq('id',id).select('id').maybeSingle();
  if (error) return NextResponse.json({ error:'Unable to update printer status' }, { status:500 });
  if (!data) return NextResponse.json({ error:'Printer profile is unavailable in this company' }, { status:404 });
  return NextResponse.json({ ok:true });
}
