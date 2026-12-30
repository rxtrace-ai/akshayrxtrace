import { describe,expect,it,vi } from 'vitest';

const state=vi.hoisted(()=>({plants:new Set(['plant-1']),lines:new Set(['line-1'])}));
vi.mock('@/lib/phase1/auth',()=>({
  canUsePlant:async(_context:any,plantId:string)=>state.plants.has(plantId),
  canUseLine:async(_context:any,_plantId:string,lineId:string)=>state.lines.has(lineId),
  getCurrentUserRole:(context:any)=>context.isOwner?'company_admin':context.seatRole,
}));

import { canAccessIntegrationScope,canManageIntegration,canManageIntegrationCredentials,canViewIntegrationHub } from './hubAccess';

describe('Integration Hub role and plant scope',()=>{
  const manager={userId:'manager',companyId:'company',isOwner:false,seatRole:'plant_manager'};
  it('lets Plant Managers configure only integrations within assigned plant scope',async()=>{
    expect(canManageIntegration(manager)).toBe(true);
    expect(canManageIntegrationCredentials(manager)).toBe(false);
    expect(await canAccessIntegrationScope(manager,'plant-1',null,true)).toBe(true);
    expect(await canAccessIntegrationScope(manager,'plant-2',null,true)).toBe(false);
    expect(await canAccessIntegrationScope(manager,null,null,true)).toBe(false);
  });
  it('keeps auditor and viewer read-only while hiding the hub from operators',async()=>{
    const auditor={...manager,seatRole:'auditor'};
    const viewer={...manager,seatRole:'viewer'};
    const operator={...manager,seatRole:'operator'};
    expect(canViewIntegrationHub(auditor)).toBe(true);
    expect(canViewIntegrationHub(viewer)).toBe(true);
    expect(canManageIntegration(auditor)).toBe(false);
    expect(canManageIntegration(viewer)).toBe(false);
    expect(canViewIntegrationHub(operator)).toBe(false);
  });
});
