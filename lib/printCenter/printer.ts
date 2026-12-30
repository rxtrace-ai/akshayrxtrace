export const PRINTER_FORMATS = ['pdf','png','jpg','zpl','epl','txt','csv'] as const;
export type PrinterConnection = 'windows' | 'ethernet' | 'usb' | 'rs232';
export type PrintAgentState = 'online' | 'offline' | 'no-printers' | 'detected' | 'connection-failed';

export function getPrintAgentState(healthOk: boolean, printerCount: number, connectionFailed = false): PrintAgentState {
  if (connectionFailed) return 'connection-failed';
  if (!healthOk) return 'offline';
  return printerCount > 0 ? 'detected' : 'no-printers';
}

export function canDownloadLabel() { return true; }

export function validatePrinterProfile(input: { name:string; line:string; connection:string; formats:string[]; ip?:string; port?:number; baudRate?:number; localIdentifier?:string; printerType?:string; protocol?:string; modelAdapterAvailable?:boolean }) {
  if (!input.name.trim() || !input.line.trim()) return { ok:false as const, error:'Printer name and production line are required' };
  if (!['windows','ethernet','usb','rs232'].includes(input.connection)) return { ok:false as const, error:'Connection type is invalid' };
  if (input.printerType && !['windows','network','industrial','manual','cij','tij','label','print_and_apply'].includes(input.printerType)) return { ok:false as const, error:'Printer category is invalid' };
  if (!input.formats.length || input.formats.some((format)=>!PRINTER_FORMATS.includes(format.toLowerCase() as typeof PRINTER_FORMATS[number]))) return { ok:false as const, error:'At least one supported output format is required' };
  if (['cij','tij'].includes(input.printerType || '') && input.modelAdapterAvailable !== true) return { ok:true as const, modelProtocolRequired:true as const };
  if (['ethernet','rs232'].includes(input.connection) && input.formats.some((format)=>!['zpl','epl','txt','csv'].includes(format.toLowerCase()))) return { ok:false as const, error:'Industrial connections require a supported raw printer format' };
  if (['windows','usb'].includes(input.connection) && input.formats.some((format)=>!['pdf','png','jpg','txt','csv'].includes(format.toLowerCase()))) return { ok:false as const, error:'Windows printer queues require PDF, image, or text output' };
  if (input.connection==='ethernet' && (!input.ip?.trim() || !Number.isInteger(input.port) || Number(input.port)<1 || Number(input.port)>65535)) return { ok:false as const, error:'Ethernet requires a valid IP address and port' };
  if (input.connection==='rs232' && (!Number.isInteger(input.baudRate) || ![1200,2400,4800,9600,19200,38400,57600,115200].includes(Number(input.baudRate)) || !/^COM\d+$/i.test(input.localIdentifier || ''))) return { ok:false as const, error:'RS-232 requires a supported baud rate and COM port' };
  if (input.connection==='usb' && !input.localIdentifier?.trim()) return { ok:false as const, error:'USB requires a mapped Windows printer queue' };
  return { ok:true as const, modelProtocolRequired:false as const };
}

export function canSavePrinterProfile(connectionTested:boolean, confirmed:boolean) { return connectionTested && confirmed; }

export function detectedPrinterLabel(input:{name:string;model?:string;status?:string}) { return `${input.name} · ${input.model || 'Unknown model'} · ${input.status || 'unknown'}`; }
