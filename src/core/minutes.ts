import type { Acct, DayRecord } from './history.ts';
import { CHECK_IDS, type CheckId } from './types.ts';

export const MINUTE_MS = 60_000;
export const KEEP_DAYS = 90;

/** One minute of tracking. Durations are seconds. */
export interface MinuteRec {
  /** Start of the minute, epoch milliseconds. */
  t: number;
  good: number;
  /** Seconds in each posture issue. */
  issue: Partial<Record<CheckId, number>>;
  /** Seconds with the body in view but too few landmarks to judge. */
  unknown: number;
  away: number;
  blinks: number;
  incomplete: number;
  /** Seconds in which blinks were being watched. */
  observed: number;
  touches: number;
  breaks: number;
  twentyDone: number;
  twentySkipped: number;
}

export const minuteStart = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS;

export const emptyMinute = (t: number): MinuteRec => ({
  t, good: 0, issue: {}, unknown: 0, away: 0, blinks: 0, incomplete: 0, observed: 0, touches: 0, breaks: 0, twentyDone: 0, twentySkipped: 0,
});

const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** Sum of two records for the same minute. */
export function mergeMinute(a: MinuteRec, b: MinuteRec): MinuteRec {
  const issue: Partial<Record<CheckId, number>> = {};
  for (const id of CHECK_IDS) {
    const v = (a.issue[id] ?? 0) + (b.issue[id] ?? 0);
    if (v) issue[id] = r3(v);
  }
  return {
    t: a.t,
    good: r3(a.good + b.good),
    issue,
    unknown: r3(a.unknown + b.unknown),
    away: r3(a.away + b.away),
    blinks: r3(a.blinks + b.blinks),
    incomplete: r3(a.incomplete + b.incomplete),
    observed: r3(a.observed + b.observed),
    touches: r3(a.touches + b.touches),
    breaks: r3(a.breaks + b.breaks),
    twentyDone: a.twentyDone + b.twentyDone,
    twentySkipped: a.twentySkipped + b.twentySkipped,
  };
}

/** The slice of a minute record that one accounting step contributes. */
export function minuteFromAcct(t: number, a: Acct): MinuteRec {
  const r = emptyMinute(minuteStart(t));
  const s = a.dtMs / 1000;
  if (a.kind === 'good') r.good = s;
  else if (a.kind === 'issue' && a.issue) r.issue[a.issue] = s;
  else if (a.kind === 'away') r.away = s;
  else r.unknown = s;
  r.blinks = a.blinks;
  r.incomplete = a.incomplete;
  r.observed = a.observedMs / 1000;
  r.touches = a.touches;
  r.breaks = a.breaks;
  r.twentyDone = a.twentyDone;
  r.twentySkipped = a.twentySkipped;
  return r;
}

export const isEmptyMinute = (r: MinuteRec): boolean =>
  !(r.good || r.unknown || r.away || r.blinks || r.observed || r.touches || r.breaks || r.twentyDone || r.twentySkipped || badSeconds(r));

export const badSeconds = (r: MinuteRec): number => CHECK_IDS.reduce((n, id) => n + (r.issue[id] ?? 0), 0);

const finite = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** Returns a clean record, or null when the value is not a minute record. */
export function sanitizeMinute(raw: unknown): MinuteRec | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.t !== 'number' || !Number.isFinite(o.t) || o.t <= 0) return null;
  const r = emptyMinute(minuteStart(o.t));
  r.good = finite(o.good);
  r.unknown = finite(o.unknown);
  r.away = finite(o.away);
  r.blinks = finite(o.blinks);
  r.incomplete = finite(o.incomplete);
  r.observed = finite(o.observed);
  r.touches = finite(o.touches);
  r.breaks = finite(o.breaks);
  r.twentyDone = finite(o.twentyDone);
  r.twentySkipped = finite(o.twentySkipped);
  const iss = (o.issue && typeof o.issue === 'object' ? o.issue : {}) as Record<string, unknown>;
  for (const id of CHECK_IDS) if (finite(iss[id])) r.issue[id] = finite(iss[id]);
  return r;
}

export const cutoff = (now: number, days = KEEP_DAYS): number => now - days * 86_400_000;

/**
 * Converts day records from the first storage format. Per-cause and eye totals
 * are spread over the day's minutes in proportion to the time recorded in each.
 */
export function legacyToMinutes(days: Record<string, DayRecord>): MinuteRec[] {
  const out: MinuteRec[] = [];
  for (const [key, day] of Object.entries(days ?? {})) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!m || !day || typeof day !== 'object' || !day.timeline) continue;
    const entries = Object.entries(day.timeline)
      .map(([min, b]) => ({ min: Number(min), g: finite(b?.g), b: finite(b?.b), a: finite(b?.a) }))
      .filter((e) => Number.isInteger(e.min) && e.min >= 0 && e.min < 1440 && e.g + e.b + e.a > 0)
      .sort((x, y) => x.min - y.min);
    if (!entries.length) continue;
    const seen = entries.reduce((n, e) => n + e.g + e.b, 0);
    const causes = CHECK_IDS.filter((id) => finite(day.byCheck?.[id]) > 0);
    const causeTotal = causes.reduce((n, id) => n + finite(day.byCheck[id]), 0);
    entries.forEach((e, i) => {
      const r = emptyMinute(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, e.min).getTime());
      r.good = e.g / 1000;
      r.away = e.a / 1000;
      if (e.b > 0) {
        if (causeTotal > 0) for (const id of causes) r.issue[id] = r3((e.b / 1000) * (finite(day.byCheck[id]) / causeTotal));
        else r.unknown = e.b / 1000;
      }
      const share = seen > 0 ? (e.g + e.b) / seen : 0;
      r.blinks = r3(finite(day.blinks) * share);
      r.incomplete = r3(finite(day.incomplete) * share);
      r.observed = r3((finite(day.observedMs) / 1000) * share);
      r.touches = r3(finite(day.touches) * share);
      if (i === 0) r.breaks = finite(day.breaks);
      out.push(r);
    });
  }
  return out;
}
