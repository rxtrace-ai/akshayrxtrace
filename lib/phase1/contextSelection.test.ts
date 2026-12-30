import { describe, expect, it } from 'vitest';
import { selectOperationalContext } from '@/lib/phase1/contextSelection';

const plants = [{ id: 'plant-a' }, { id: 'plant-b' }];
const lines = [{ id: 'line-a1', plant_id: 'plant-a' }, { id: 'line-a2', plant_id: 'plant-a' }, { id: 'line-b1', plant_id: 'plant-b' }];

describe('shared operational context selection', () => {
  it('restores only saved plant and line values returned as permitted options', () => {
    expect(selectOperationalContext({ role: 'company_admin', plants, lines }, { plant_id: 'plant-b', line_id: 'line-a1' })).toEqual({ plantId: 'plant-b', lineId: 'line-b1' });
    expect(selectOperationalContext({ role: 'company_admin', plants, lines }, { plant_id: 'other-company-plant', line_id: 'line-a1' })).toEqual({ plantId: '', lineId: '' });
  });

  it('selects a single permitted plant and its only active line automatically', () => {
    expect(selectOperationalContext({ role: 'plant_manager', plants: [{ id: 'plant-b' }], lines: [{ id: 'line-b1', plant_id: 'plant-b' }] })).toEqual({ plantId: 'plant-b', lineId: 'line-b1' });
  });

  it('selects an assigned operator plant and line when several are available', () => {
    expect(selectOperationalContext({ role: 'operator', plants, lines })).toEqual({ plantId: 'plant-a', lineId: 'line-a1' });
  });

  it('requires plant selection when an admin has several options and clears stale lines', () => {
    expect(selectOperationalContext({ role: 'company_admin', plants, lines }, { plant_id: 'plant-a', line_id: 'line-b1' })).toEqual({ plantId: 'plant-a', lineId: '' });
  });
});
