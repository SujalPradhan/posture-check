import type { CheckId } from './types.ts';

export interface Acct {
  dtMs: number;
  kind: 'good' | 'issue' | 'away' | 'unknown';
  issue?: CheckId;
  blinks: number;
  incomplete: number;
  observedMs: number;
  breaks: number;
  touches: number;
}

export interface Bucket {
  g: number;
  b: number;
  a: number;
}

export interface DayRecord {
  date: string;
  goodMs: number;
  issueMs: number;
  awayMs: number;
  byCheck: Partial<Record<CheckId, number>>;
  blinks: number;
  incomplete: number;
  observedMs: number;
  breaks: number;
  touches: number;
  /** Minute of the day to milliseconds in each state. */
  timeline: Record<number, Bucket>;
}

export const dateKey = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const minuteOfDay = (ms: number): number => {
  const d = new Date(ms);
  return d.getHours() * 60 + d.getMinutes();
};

export const emptyDay = (date: string): DayRecord => ({
  date, goodMs: 0, issueMs: 0, awayMs: 0, byCheck: {}, blinks: 0, incomplete: 0, observedMs: 0, breaks: 0, touches: 0, timeline: {},
});

export function addAcct(day: DayRecord, minute: number, a: Acct): DayRecord {
  const d: DayRecord = { ...day, byCheck: { ...day.byCheck }, timeline: { ...day.timeline } };
  const bucket = { ...(d.timeline[minute] ?? { g: 0, b: 0, a: 0 }) };
  if (a.kind === 'good') {
    d.goodMs += a.dtMs;
    bucket.g += a.dtMs;
  } else if (a.kind === 'issue') {
    d.issueMs += a.dtMs;
    bucket.b += a.dtMs;
    if (a.issue) d.byCheck[a.issue] = (d.byCheck[a.issue] ?? 0) + a.dtMs;
  } else if (a.kind === 'away') {
    d.awayMs += a.dtMs;
    bucket.a += a.dtMs;
  }
  if (bucket.g || bucket.b || bucket.a) d.timeline[minute] = bucket;
  d.blinks += a.blinks;
  d.incomplete += a.incomplete;
  d.observedMs += a.observedMs;
  d.breaks += a.breaks;
  d.touches += a.touches;
  return d;
}

export interface DaySummary {
  date: string;
  goodPct: number | null;
  blinksPerMin: number | null;
  breaks: number;
  touches: number;
  trackedMin: number;
}

export function summarize(d: DayRecord): DaySummary {
  const seen = d.goodMs + d.issueMs;
  return {
    date: d.date,
    goodPct: seen > 0 ? Math.round((d.goodMs / seen) * 100) : null,
    blinksPerMin: d.observedMs >= 60_000 ? Math.round((d.blinks * 600_000) / d.observedMs) / 10 : null,
    breaks: d.breaks,
    touches: d.touches,
    trackedMin: Math.round((seen + d.awayMs) / 60_000),
  };
}
