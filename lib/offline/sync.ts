import type { OfflineEvent } from './packline';

export type OfflineSyncOutcome = {
  event_id: string;
  status: 'synced' | 'failed' | 'conflict';
  error?: string;
  response?: unknown;
};

export function eligibleForSync(events: OfflineEvent[], includeConflict = false) {
  return events.filter((event) => event.sync_status === 'pending' || event.sync_status === 'failed' || (includeConflict && event.sync_status === 'conflict'))
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
}

export function makeSyncBatches(events: OfflineEvent[], maxBatchSize = 50) {
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > 100) throw new Error('Sync batch size must be between 1 and 100.');
  const batches: OfflineEvent[][] = [];
  const ordered = eligibleForSync(events);
  for (let index = 0; index < ordered.length; index += maxBatchSize) batches.push(ordered.slice(index, index + maxBatchSize));
  return batches;
}

export function syncRequestEvent(event: OfflineEvent) {
  return {
    event_id: event.event_id,
    device_id: event.device_id,
    local_session_id: event.local_session_id,
    type: event.type,
    entity_id: event.entity_id,
    plant_id: event.plant_id,
    occurred_at: event.occurred_at,
    payload: event.payload,
  };
}

export function applySyncOutcome(event: OfflineEvent, outcome: OfflineSyncOutcome): OfflineEvent {
  if (outcome.event_id !== event.event_id) return event;
  return {
    ...event,
    sync_status: outcome.status,
    error_message: outcome.error || null,
    server_request_id: outcome.event_id,
    server_response: outcome.response ?? null,
  };
}
