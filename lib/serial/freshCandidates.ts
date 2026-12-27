export function createFreshSerialCandidates(
  quantity: number,
  generate: () => string,
  existing: ReadonlySet<string> = new Set(),
): string[] {
  const candidates = new Set<string>();
  while (candidates.size < quantity) {
    const candidate = generate();
    if (!candidate || existing.has(candidate) || candidates.has(candidate)) continue;
    candidates.add(candidate);
  }
  return [...candidates];
}

