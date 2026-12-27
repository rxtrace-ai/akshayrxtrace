import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { phase1Context, canUsePlant } from '@/lib/phase1/auth';
import { canSavePrinterProfile, validatePrinterProfile } from '@/lib/printCenter/printer';

export async function GET() {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  const { data, error } = await getSupabaseAdmin().from('print_printer_profiles').select('*').eq('company_id', context.companyId).eq('is_active', true).order('plant_id').order('production_line').order('printer_name');
  if (error) return NextResponse.json({ error: 'Unable to load printer profiles' }, { status: 500 });
  return NextResponse.json({ items: data || [] });
}

export async function POST(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 }); }
  const plantId = body.plant_id ? String(body.plant_id) : null;
  if (!await canUsePlant(context, plantId)) return NextResponse.json({ error: 'Plant access denied' }, { status: 403 });
  const line = String(body.production_line || '').trim();
  const name = String(body.printer_name || '').trim();
  const connection = String(body.connection_type || '');
  const supported: string[] = Array.isArray(body.supported_formats) ? [...new Set<string>(body.supported_formats.map((v: unknown) => String(v).toLowerCase()))] : [];
  const validation=validatePrinterProfile({name,line,connection,formats:supported,ip:body.ip_address,port:Number(body.port),baudRate:Number(body.baud_rate),localIdentifier:body.local_identifier});
  if (!validation.ok) return NextResponse.json({error:validation.error},{status:400});
  if (!canSavePrinterProfile(body.connection_tested===true,body.confirmed===true)) return NextResponse.json({ error: 'Test the connection and confirm the printer before saving its profile' }, { status: 400 });
  const row = {
    company_id: context.companyId, plant_id: plantId, production_line: line,
    printer_name: name, brand: body.brand ? String(body.brand).trim() : null, model: body.model ? String(body.model).trim() : null,
    printer_type: connection === 'windows' || connection === 'usb' ? 'windows' : connection === 'ethernet' ? 'industrial' : 'manual',
    connection_type: connection, local_identifier: body.local_identifier ? String(body.local_identifier) : null,
    ip_address: body.ip_address ? String(body.ip_address) : null, port: body.port ? Number(body.port) : null,
    baud_rate: body.baud_rate ? Number(body.baud_rate) : null, supported_formats: supported,
    default_template: body.default_template || 'standard-unit', last_connection_status: 'connected', last_connection_at: new Date().toISOString(), created_by: context.userId,
  };
  const { data, error } = await getSupabaseAdmin().from('print_printer_profiles').insert(row).select('*').single();
  if (error) return NextResponse.json({ error: 'Unable to save printer profile' }, { status: 500 });
  return NextResponse.json({ item: data }, { status: 201 });
}

export async function PATCH(req: Request) {
  const { context, response } = await phase1Context();
  if (!context) return response!;
  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error:'Invalid JSON body' }, { status:400 }); }
  const id = String(body?.id || '');
  const status = String(body?.last_connection_status || '');
  if (!id || !['connected','failed','offline'].includes(status)) return NextResponse.json({ error:'Printer ID and a valid connection status are required' }, { status:400 });
  const { data, error } = await getSupabaseAdmin().from('print_printer_profiles').update({ last_connection_status:status, last_connection_at:new Date().toISOString(), updated_at:new Date().toISOString() }).eq('company_id',context.companyId).eq('id',id).select('id').maybeSingle();
  if (error) return NextResponse.json({ error:'Unable to update printer status' }, { status:500 });
  if (!data) return NextResponse.json({ error:'Printer profile is unavailable in this company' }, { status:404 });
  return NextResponse.json({ ok:true });
}
