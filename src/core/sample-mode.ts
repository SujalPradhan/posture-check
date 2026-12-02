import { HistoryStore, memoryBackend } from './history-store.ts';
import { generateProfileSample, sampleNow } from './sample.ts';

/**
 * Holds simulated history in a separate in-memory store. The real store is never written to,
 * and leaving restores it as the active one.
 */
export class SampleMode {
  private sample: { store: HistoryStore; anchor: number; since: number } | null = null;

  constructor(private real: HistoryStore) {}

  get active(): boolean {
    return this.sample !== null;
  }

  /** The store the views read from. */
  get store(): HistoryStore {
    return this.sample ? this.sample.store : this.real;
  }

  /** The current time of the views: real time, or the sample day's time while in sample mode. */
  now(real = Date.now()): number {
    return this.sample ? this.sample.anchor + (real - this.sample.since) : real;
  }

  async enter(real = Date.now()): Promise<void> {
    const anchor = sampleNow(real);
    const store = new HistoryStore(memoryBackend());
    await store.addMany(generateProfileSample(anchor), anchor);
    await store.load(anchor);
    this.sample = { store, anchor, since: real };
  }

  exit() {
    this.sample = null;
  }
}
