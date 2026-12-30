import { describe,expect,it } from 'vitest';
import { canSeeIntegrationHub } from './dashboardNavigation';

describe('Integration Hub sidebar visibility',()=>{
  it.each(['company_admin','plant_manager','line_supervisor','auditor','viewer'])('shows the hub to %s',role=>expect(canSeeIntegrationHub(role)).toBe(true));
  it('does not show integration configuration to operators or unknown roles',()=>{
    expect(canSeeIntegrationHub('operator')).toBe(false);
    expect(canSeeIntegrationHub(null)).toBe(false);
  });
});
