export function validateImportedManifestSelection(input: {
  acceptedReferences: string[];
  acceptedGenerationBatchIds: string[];
  requestedReferences: string[];
  requestedGenerationBatchIds: string[];
  itemCount: number;
}) {
  const accepted = [...new Set(input.acceptedReferences)];
  const requested = [...new Set(input.requestedReferences)];
  const acceptedBatches = [...new Set(input.acceptedGenerationBatchIds)].sort();
  const requestedBatches = [...new Set(input.requestedGenerationBatchIds)].sort();
  const exactLabels = input.itemCount === accepted.length && input.requestedReferences.length === input.itemCount &&
    requested.length === input.itemCount && accepted.every((id) => requested.includes(id));
  const exactBatches = acceptedBatches.length === requestedBatches.length && acceptedBatches.every((id, index) => id === requestedBatches[index]);
  return { ok: exactLabels && exactBatches, acceptedCount: accepted.length, generationBatchIds: acceptedBatches };
}
