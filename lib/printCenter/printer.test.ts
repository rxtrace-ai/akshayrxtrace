import { describe, expect, it } from 'vitest';
import { canDownloadLabel, canSavePrinterProfile, detectedPrinterLabel, getPrintAgentState, validatePrinterProfile } from './printer';

describe('Local Print Agent printer setup',()=>{
  it('displays detected printer name, model and status',()=>{
    expect(detectedPrinterLabel({name:'Zebra Line 1',model:'ZD421',status:'Normal'})).toBe('Zebra Line 1 · ZD421 · Normal');
  });
  it('validates manual Ethernet connection details and supported format',()=>{
    expect(validatePrinterProfile({name:'Line Zebra',line:'Line 1',connection:'ethernet',formats:['zpl'],ip:'10.0.0.12',port:9100})).toMatchObject({ok:true});
    expect(validatePrinterProfile({name:'Line Zebra',line:'Line 1',connection:'ethernet',formats:['zpl'],ip:'',port:9100}).ok).toBe(false);
    expect(validatePrinterProfile({name:'Line Zebra',line:'Line 1',connection:'ethernet',formats:['pdf'],ip:'10.0.0.12',port:9100}).ok).toBe(false);
  });
  it('validates USB queue and RS-232 COM port plus baud rate',()=>{
    expect(validatePrinterProfile({name:'USB Labeler',line:'Line 1',connection:'usb',formats:['pdf'],localIdentifier:'USB Queue'}).ok).toBe(true);
    expect(validatePrinterProfile({name:'Serial Labeler',line:'Line 1',connection:'rs232',formats:['zpl'],localIdentifier:'COM3',baudRate:9600}).ok).toBe(true);
    expect(validatePrinterProfile({name:'Serial Labeler',line:'Line 1',connection:'rs232',formats:['zpl'],localIdentifier:'COM3',baudRate:1234}).ok).toBe(false);
  });
  it('requires a successful connection test and operator confirmation before saving',()=>{
    expect(canSavePrinterProfile(false,true)).toBe(false);
    expect(canSavePrinterProfile(true,false)).toBe(false);
    expect(canSavePrinterProfile(true,true)).toBe(true);
  });
  it('reports online, offline, empty, and failed agent states clearly',()=>{
    expect(getPrintAgentState(true, 0)).toBe('no-printers');
    expect(getPrintAgentState(true, 1)).toBe('detected');
    expect(getPrintAgentState(false, 0)).toBe('offline');
    expect(getPrintAgentState(false, 0, true)).toBe('connection-failed');
  });
  it('keeps label download available as the printer fallback',()=>{
    expect(canDownloadLabel()).toBe(true);
  });
});
