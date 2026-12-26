import type { OfflineEvent, OfflineSession, OfflineSnapshot } from './packline';

const DB_NAME = 'rxtrace-offline-packline';
const DB_VERSION = 1;
const SNAPSHOTS = 'snapshots';
const EVENTS = 'events';

function openDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('Offline storage is unavailable in this browser.'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS, { keyPath: 'company_id' });
      if (!db.objectStoreNames.contains(EVENTS)) {
        const events = db.createObjectStore(EVENTS, { keyPath: 'event_id' });
        events.createIndex('company_id', 'company_id', { unique: false });
        events.createIndex('company_time', ['company_id', 'occurred_at'], { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Could not open offline storage.'));
  });
}

function requestResult<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Offline storage request failed.'));
  });
}

export async function saveSnapshot(snapshot: OfflineSnapshot) {
  const db = await openDb();
  try {
    const tx = db.transaction(SNAPSHOTS, 'readwrite');
    tx.objectStore(SNAPSHOTS).put(snapshot);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Offline cache update was cancelled.'));
    });
  } finally { db.close(); }
}

export async function getSnapshot(companyId?: string) {
  const db = await openDb();
  try {
    const store = db.transaction(SNAPSHOTS, 'readonly').objectStore(SNAPSHOTS);
    if (companyId) return await requestResult(store.get(companyId)) as OfflineSnapshot | undefined;
    const all = await requestResult(store.getAll()) as OfflineSnapshot[];
    return all.sort((a, b) => b.cached_at.localeCompare(a.cached_at))[0];
  } finally { db.close(); }
}

export async function setActiveSession(companyId: string, activeSession: OfflineSession | null) {
  const snapshot = await getSnapshot(companyId);
  if (!snapshot) throw new Error('Company cache is missing. Reconnect once to prepare offline pack-line data.');
  await saveSnapshot({ ...snapshot, active_session: activeSession });
}

export async function saveEvent(event: OfflineEvent) {
  const db = await openDb();
  try {
    const tx = db.transaction(EVENTS, 'readwrite');
    const store = tx.objectStore(EVENTS);
    const existing = await requestResult(store.get(event.event_id)) as OfflineEvent | undefined;
    if (existing) throw new Error('This local event ID already exists.');
    store.add(event);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Offline event could not be saved.'));
    });
  } finally { db.close(); }
}

export async function listEvents(companyId: string) {
  const db = await openDb();
  try {
    const store = db.transaction(EVENTS, 'readonly').objectStore(EVENTS);
    const rows = await requestResult(store.index('company_id').getAll(companyId)) as OfflineEvent[];
    return rows.sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
  } finally { db.close(); }
}

export async function updateEvent(eventId: string, update: Partial<OfflineEvent>) {
  const db = await openDb();
  try {
    const tx = db.transaction(EVENTS, 'readwrite');
    const store = tx.objectStore(EVENTS);
    const current = await requestResult(store.get(eventId)) as OfflineEvent | undefined;
    if (!current) throw new Error('Offline event was not found.');
    store.put({ ...current, ...update, retry_count: (current.retry_count || 0) + (update.retry_count === undefined ? 1 : 0) });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Offline event update was cancelled.'));
    });
  } finally { db.close(); }
}
