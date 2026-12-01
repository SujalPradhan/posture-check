import { cutoff, isEmptyMinute, mergeMinute, minuteFromAcct, minuteStart, sanitizeMinute, type MinuteRec } from './minutes.ts';
import type { Acct } from './history.ts';

export interface Backend {
  load(): Promise<MinuteRec[]>;
  /** Adds each record to the stored record for the same minute, in one transaction. */
  merge(recs: MinuteRec[]): Promise<void>;
  prune(before: number): Promise<void>;
  clear(): Promise<void>;
}

/** Keeps records in memory only. Nothing is written outside the page. */
export function memoryBackend(): Backend {
  const rows = new Map<number, MinuteRec>();
  return {
    async load() {
      return [...rows.values()].map((r) => ({ ...r, issue: { ...r.issue } }));
    },
    async merge(recs) {
      for (const r of recs) {
        const cur = rows.get(r.t);
        rows.set(r.t, cur ? mergeMinute(cur, r) : r);
      }
    },
    async prune(before) {
      for (const t of [...rows.keys()]) if (t < before) rows.delete(t);
    },
    async clear() {
      rows.clear();
    },
  };
}

export const FLUSH_MS = 30_000;

/**
 * Minute records held in memory, with only the not-yet-saved part written to the backend.
 * Saving adds that part to what is stored, so a reload or a second tab never counts a minute twice.
 */
export class HistoryStore {
  private cache = new Map<number, MinuteRec>();
  private pending = new Map<number, MinuteRec>();
  private chain: Promise<void> = Promise.resolve();
  lastFlush = 0;
  /** False once a save has failed and not yet recovered. */
  healthy = true;

  constructor(private backend: Backend, private keepDays = 90) {}

  private put(map: Map<number, MinuteRec>, r: MinuteRec) {
    const cur = map.get(r.t);
    map.set(r.t, cur ? mergeMinute(cur, r) : r);
  }

  add(rec: MinuteRec) {
    if (isEmptyMinute(rec)) return;
    this.put(this.cache, rec);
    this.put(this.pending, rec);
  }

  addAcct(now: number, a: Acct) {
    this.add(minuteFromAcct(now, a));
  }

  all(): MinuteRec[] {
    return [...this.cache.values()];
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Loads stored records, drops anything past the retention window and overlays unsaved ones. */
  async load(now: number): Promise<void> {
    await this.enqueue(async () => {
      await this.backend.prune(cutoff(now, this.keepDays)).catch(() => undefined);
      const stored = await this.backend.load();
      const next = new Map<number, MinuteRec>();
      for (const raw of stored) {
        const r = sanitizeMinute(raw);
        if (r) this.put(next, r);
      }
      for (const r of this.pending.values()) this.put(next, r);
      this.cache = next;
    });
  }

  flush(now = Date.now()): Promise<void> {
    this.lastFlush = now;
    return this.enqueue(async () => {
      if (!this.pending.size) return;
      const batch = [...this.pending.values()];
      this.pending = new Map();
      try {
        await this.backend.merge(batch);
        this.healthy = true;
      } catch {
        for (const r of batch) this.put(this.pending, r);
        this.healthy = false;
      }
    });
  }

  /** Adds records such as an import or a migration, and saves them. */
  async addMany(recs: MinuteRec[], now = Date.now()): Promise<void> {
    for (const raw of recs) {
      const r = sanitizeMinute(raw);
      if (r && r.t >= minuteStart(cutoff(now, this.keepDays))) this.add(r);
    }
    await this.flush(now);
  }

  async clear(): Promise<void> {
    this.cache = new Map();
    this.pending = new Map();
    await this.enqueue(() => this.backend.clear());
  }
}
