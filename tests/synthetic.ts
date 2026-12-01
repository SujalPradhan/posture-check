import { emptyMinute, MINUTE_MS, type MinuteRec } from '../src/core/minutes.ts';
import type { CheckId } from '../src/core/types.ts';

export const at = (h: number, m = 0, day = new Date(2026, 2, 5)): number => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();

/** Small seeded generator returning 0..1. */
export function rand(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

/** One minute made of the given seconds, with the rest good. */
export function minute(t: number, issue: Partial<Record<CheckId, number>> = {}, extra: Partial<MinuteRec> = {}): MinuteRec {
  const r = emptyMinute(t);
  r.issue = { ...issue };
  const bad = Object.values(issue).reduce((n, v) => n + (v ?? 0), 0);
  r.good = Math.max(0, 60 - bad - (extra.unknown ?? 0) - (extra.away ?? 0));
  return Object.assign(r, extra, { issue: r.issue, t });
}

/** `minutes` consecutive minutes from `start`, each built by `make`. */
export function run(start: number, minutes: number, make: (i: number, t: number) => MinuteRec): MinuteRec[] {
  return Array.from({ length: minutes }, (_, i) => make(i, start + i * MINUTE_MS));
}

/** Every minute fully good, with a normal blink rate. */
export const cleanRun = (start: number, minutes: number): MinuteRec[] =>
  run(start, minutes, (_, t) => minute(t, {}, { blinks: 15, observed: 60 }));

/**
 * A working afternoon: forward head is rare early and gets steadily worse, slouch and raised
 * shoulders appear late, blinking slows, with one break and a few 20-20-20 results.
 */
export function afternoonSession(start: number, hours = 4, seed = 5): MinuteRec[] {
  const r = rand(seed);
  const total = hours * 60;
  const out: MinuteRec[] = [];
  for (let i = 0; i < total; i++) {
    const t = start + i * MINUTE_MS;
    if (i >= 150 && i < 156) {
      out.push(minute(t, {}, { away: 60, good: 0, breaks: i === 155 ? 1 : 0 }));
      continue;
    }
    const x = i / total;
    const forward = Math.min(60, Math.max(0, 60 * (0.03 + 0.62 * x * x + (r() - 0.5) * 0.25)));
    const slouch = x > 0.45 ? Math.min(60 - forward, 60 * (0.1 + (r() - 0.5) * 0.15)) : 0;
    const shrug = x > 0.7 ? Math.min(60 - forward - slouch, 60 * 0.06 * r()) : 0;
    const rate = 14 - 6 * x;
    out.push(minute(t, { forward, slouch, shrug }, {
      blinks: Math.round(rate + (r() - 0.5) * 3),
      incomplete: r() < 0.3 ? 1 : 0,
      observed: 58,
      touches: r() < 0.04 ? 1 : 0,
      twentyDone: i % 60 === 20 ? 1 : 0,
      twentySkipped: i % 60 === 45 ? 1 : 0,
    }));
  }
  return out;
}
