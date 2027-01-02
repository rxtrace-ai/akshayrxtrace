import { describe, expect, it } from 'vitest';
import { validateImportedManifestSelection } from '@/lib/printCenter/importManifest';

describe('exact imported label manifest selection', () => {
  const saved = ['unit-1', 'unit-2', 'unit-3', 'unit-4', 'unit-5'];
  const batches = ['batch-a', 'batch-b'];

  it('accepts every original imported label and all of its saved batches', () => {
    expect(validateImportedManifestSelection({
      acceptedReferences: saved, acceptedGenerationBatchIds: batches,
      requestedReferences: [...saved], requestedGenerationBatchIds: [...batches].reverse(), itemCount: 5,
    }).ok).toBe(true);
  });

  it('rejects a partial, duplicate, foreign or wrong-batch label selection', () => {
    const base = { acceptedReferences: saved, acceptedGenerationBatchIds: batches, itemCount: 5 };
    expect(validateImportedManifestSelection({ ...base, requestedReferences: saved.slice(1), requestedGenerationBatchIds: batches }).ok).toBe(false);
    expect(validateImportedManifestSelection({ ...base, requestedReferences: [...saved.slice(0, 4), saved[0]], requestedGenerationBatchIds: batches }).ok).toBe(false);
    expect(validateImportedManifestSelection({ ...base, requestedReferences: [...saved.slice(0, 4), 'other-unit'], requestedGenerationBatchIds: batches }).ok).toBe(false);
    expect(validateImportedManifestSelection({ ...base, requestedReferences: saved, requestedGenerationBatchIds: ['other-batch'] }).ok).toBe(false);
  });
});
