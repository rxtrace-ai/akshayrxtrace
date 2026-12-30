export type ContextPlant = { id: string };
export type ContextLine = { id: string; plant_id: string };
export type ContextOptions = { role?: string; plants: ContextPlant[]; lines: ContextLine[] };

export function selectOperationalContext(options: ContextOptions, saved: { plant_id?: string | null; line_id?: string | null } = {}) {
  const role = options.role?.toLowerCase();
  const savedPlant = options.plants.some((plant) => plant.id === saved.plant_id) ? String(saved.plant_id) : '';
  const plantId = savedPlant || (options.plants.length === 1 ? options.plants[0].id : role === 'operator' ? options.plants[0]?.id || '' : '');
  const plantLines = options.lines.filter((line) => line.plant_id === plantId);
  const savedLine = plantLines.some((line) => line.id === saved.line_id) ? String(saved.line_id) : '';
  const lineId = savedLine || (plantLines.length === 1 ? plantLines[0].id : role === 'operator' ? plantLines[0]?.id || '' : '');
  return { plantId, lineId };
}
