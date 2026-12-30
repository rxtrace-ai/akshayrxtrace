import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = (path: string) => readFileSync(path, 'utf8');

describe('Phase 4.1 enterprise UI and authorization wiring', () => {
  it('shows production-line status, code, printer and assigned-user counts in Plant Management', () => {
    const page = source('app/dashboard/plants/page.tsx');
    expect(page).toContain('Production Lines');
    expect(page).toContain('Add Production Line');
    expect(page).toContain('Edit</Button>');
    expect(page).toContain('Deactivate');
    expect(page).toContain('Activate');
    expect(page).toContain('View users and printers');
    expect(page).toContain('printer_count');
    expect(page).toContain('assigned_user_count');
    expect(page).toContain('line_code');
    expect(page).toContain('lineFormOpen &&');
    expect(page).toContain('onClick={() => openLineForm(plant)}');
    expect(page).toContain('No production lines yet');
    expect(page).toContain('await fetchLines(lineFormPlantId)');
    expect(page).toContain('console.error(\'[Plant Management] production-line save failed\'');
    expect(page).toContain('required maxLength={64}');
  });

  it('shows seat roles and plant/line assignment controls', () => {
    const page = source('app/dashboard/seats/page.tsx');
    expect(page).toContain('Assign plants');
    expect(page).toContain('Assign lines');
    expect(page).toContain('Company Admin');
    expect(page).toContain('Plant Manager');
    expect(page).toContain('Line Supervisor');
    expect(page).toContain('<option value="auditor">Auditor</option>');
    expect(page).toContain('<option value="viewer">Viewer</option>');
    expect(page).toContain('seat.assigned_plants.find((plant) => plant.id === line.plant_id)?.name');
  });

  it('checks role and tenant/plant scope in line and assignment APIs', () => {
    const lineApi = source('app/api/user/plants/lines/route.ts');
    const plantAssignments = source('app/api/user/seats/[id]/plants/route.ts');
    const lineAssignments = source('app/api/user/seats/[id]/lines/route.ts');
    expect(lineApi).toContain("hasPermission(context, 'lines.manage')");
    expect(lineApi).toContain("eq('company_id', context.companyId).eq('plant_id', plantId)");
    expect(lineApi).toContain('canUsePlant(context, plantId)');
    expect(lineApi).toContain('Printer profile must belong to the same plant and line');
    expect(plantAssignments).toContain("hasPermission(context, 'seats.manage')");
    expect(plantAssignments).toContain("eq('company_id', context.companyId)");
    expect(lineAssignments).toContain('Assign each plant to the seat before assigning its production lines.');
  });

  it('filters Print Center profiles by selected plant and production line', () => {
    const printCenter = source('app/dashboard/operations/print-center/page.tsx');
    const printPlants = source('app/api/print/plants/route.ts');
    const printerApi = source('app/api/print/printers/route.ts');
    expect(printCenter).toContain("fetch('/api/print/plants'");
    expect(printCenter).toContain('item.plant_id===plantId && item.production_line_id===productionLineId');
    expect(printPlants).toContain('canUsePlant(context, plant.id)');
    expect(printerApi).toContain('canUseLine(context, item.plant_id, item.production_line_id)');
  });

  it('applies permission and plant/line checks to aggregation, shipments and SSCC generation', () => {
    const bulkAggregation = source('app/api/aggregation/bulk/route.ts');
    const aggregationSessions = source('app/api/aggregation/sessions/route.ts');
    const shipmentCreate = source('app/api/shipments/route.ts');
    const shipmentTransition = source('app/api/shipments/[shipmentId]/[transition]/route.ts');
    const ssccGeneration = source('app/api/sscc/generate/route.ts');
    expect(bulkAggregation).toContain("hasPermission(context, 'aggregation.perform')");
    expect(bulkAggregation).toContain('canUseLine(context, plantId, lineId)');
    expect(aggregationSessions).toContain('canUseLine(context, plantId, productionLineId)');
    expect(shipmentCreate).toContain("hasPermission(context, 'shipment.create')");
    expect(shipmentCreate).toContain('canUseLine(context, plantId, productionLineId)');
    expect(shipmentTransition).toContain('canUseLine(context, shipment.plant_id, shipment.production_line_id)');
    expect(ssccGeneration).toContain("hasPermission(context, 'sscc.generate')");
  });
});
