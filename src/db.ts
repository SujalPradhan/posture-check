import { HistoryStore, type Backend } from './core/history-store.ts';
import { mergeMinute, sanitizeMinute, type MinuteRec } from './core/minutes.ts';

const NAME = 'posture-check';
const MINUTES = 'minutes';
const META = 'meta';

const done = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((ok, fail) => {
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });

const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((ok, fail) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
    tx.onabort = () => fail(tx.error);
  });

function open(): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    if (typeof indexedDB === 'undefined') return fail(new Error('IndexedDB is not available'));
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(MINUTES)) db.createObjectStore(MINUTES, { keyPath: 't' });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'k' });
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      ok(req.result);
    };
    req.onerror = () => fail(req.error);
    req.onblocked = () => fail(new Error('IndexedDB is blocked'));
  });
}

export function idbBackend(): Backend & { getMeta(k: string): Promise<unknown>; setMeta(k: string, v: unknown): Promise<void> } {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () => (dbp ??= open().catch((e) => {
    dbp = null;
    throw e;
  }));
  return {
    async load() {
      const d = await db();
      const rows = (await done(d.transaction(MINUTES).objectStore(MINUTES).getAll())) as unknown[];
      return rows.map(sanitizeMinute).filter((r): r is MinuteRec => !!r);
    },
    async merge(recs) {
      const d = await db();
      const tx = d.transaction(MINUTES, 'readwrite');
      const store = tx.objectStore(MINUTES);
      for (const r of recs) {
        const get = store.get(r.t);
        get.onsuccess = () => {
          const cur = sanitizeMinute(get.result);
          store.put(cur ? mergeMinute(cur, r) : r);
        };
      }
      await finished(tx);
    },
    async prune(before) {
      const d = await db();
      const tx = d.transaction(MINUTES, 'readwrite');
      tx.objectStore(MINUTES).delete(IDBKeyRange.upperBound(before, true));
      await finished(tx);
    },
    async clear() {
      const d = await db();
      const tx = d.transaction([MINUTES, META], 'readwrite');
      tx.objectStore(MINUTES).clear();
      tx.objectStore(META).clear();
      await finished(tx);
    },
    async getMeta(k) {
      const d = await db();
      const row = (await done(d.transaction(META).objectStore(META).get(k))) as { v: unknown } | undefined;
      return row?.v;
    },
    async setMeta(k, v) {
      const d = await db();
      const tx = d.transaction(META, 'readwrite');
      tx.objectStore(META).put({ k, v });
      await finished(tx);
    },
  };
}

export function createStore() {
  const backend = idbBackend();
  return { backend, store: new HistoryStore(backend) };
}
