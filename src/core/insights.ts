import { CHECKS } from './checks.ts';
import { badSeconds, MINUTE_MS, minuteStart, type MinuteRec } from './minutes.ts';
import { CHECK_IDS, type CheckId } from './types.ts';

export type RangeId = '1h' | '4h' | 'today' | '7d';
export const RANGES: { id: RangeId; label: string; long: string }[] = [
  { id: '1h', label: 'Last hour', long: 'the last hour' },
  { id: '4h', label: 'Last 4 hours', long: 'the last 4 hours' },
  { id: 'today', label: 'Today', long: 'today' },
  { id: '7d', label: '7 days', long: 'the last 7 days' },
];

export const BUCKET_MS = 5 * MINUTE_MS;
export const LOW_BLINK_RATE = 8;

export const startOfDay = (ms: number): number => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

export const addDays = (ms: number, n: number): number => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
};

/** Time span of a range. Records starting inside it are included. */
export function rangeBounds(range: RangeId, now: number): { from: number; to: number } {
  if (range === '1h') return { from: now - 3_600_000, to: now };
  if (range === '4h') return { from: now - 4 * 3_600_000, to: now };
  if (range === 'today') return { from: startOfDay(now), to: now };
  return { from: addDays(startOfDay(now), -6), to: now };
}

export function selectRange(recs: MinuteRec[], range: RangeId, now: number): MinuteRec[] {
  const { from, to } = rangeBounds(range, now);
  const lo = minuteStart(from);
  return recs.filter((r) => r.t >= lo && r.t <= to).sort((a, b) => a.t - b.t);
}

export interface Totals {
  goodS: number;
  badS: number;
  unknownS: number;
  awayS: number;
  /** Good plus bad: time in which posture could be judged. */
  assessedS: number;
  /** Good, bad and cannot-assess: time the person was in view. */
  trackedS: number;
  goodPct: number | null;
  byCause: Record<CheckId, number>;
  blinks: number;
  incomplete: number;
  observedS: number;
  touches: number;
  breaks: number;
  twentyDone: number;
  twentySkipped: number;
}

export function totals(recs: MinuteRec[]): Totals {
  const t: Totals = {
    goodS: 0, badS: 0, unknownS: 0, awayS: 0, assessedS: 0, trackedS: 0, goodPct: null,
    byCause: Object.fromEntries(CHECK_IDS.map((id) => [id, 0])) as Record<CheckId, number>,
    blinks: 0, incomplete: 0, observedS: 0, touches: 0, breaks: 0, twentyDone: 0, twentySkipped: 0,
  };
  for (const r of recs) {
    t.goodS += r.good;
    t.unknownS += r.unknown;
    t.awayS += r.away;
    for (const id of CHECK_IDS) {
      const v = r.issue[id] ?? 0;
      t.byCause[id] += v;
      t.badS += v;
    }
    t.blinks += r.blinks;
    t.incomplete += r.incomplete;
    t.observedS += r.observed;
    t.touches += r.touches;
    t.breaks += r.breaks;
    t.twentyDone += r.twentyDone;
    t.twentySkipped += r.twentySkipped;
  }
  t.assessedS = t.goodS + t.badS;
  t.trackedS = t.assessedS + t.unknownS;
  t.goodPct = t.assessedS > 0 ? Math.round((t.goodS / t.assessedS) * 100) : null;
  return t;
}

export interface Bucket {
  t0: number;
  t1: number;
  goodS: number;
  badS: number;
  awayS: number;
  pct: number | null;
}

export interface Trend {
  unit: 'five-minute' | 'day';
  from: number;
  to: number;
  buckets: Bucket[];
}

const bucketOf = (t0: number, t1: number, recs: MinuteRec[]): Bucket => {
  let goodS = 0, badS = 0, awayS = 0;
  for (const r of recs) {
    goodS += r.good;
    badS += badSeconds(r);
    awayS += r.away;
  }
  const seen = goodS + badS;
  return { t0, t1, goodS, badS, awayS, pct: seen > 0 ? Math.round((goodS / seen) * 100) : null };
};

/** Good posture over time: five-minute buckets, or daily buckets for the 7 day range. */
export function trend(recs: MinuteRec[], range: RangeId, now: number): Trend {
  const sel = selectRange(recs, range, now);
  if (range === '7d') {
    const buckets: Bucket[] = [];
    const first = rangeBounds('7d', now).from;
    for (let i = 0; i < 7; i++) {
      const t0 = addDays(first, i);
      const t1 = addDays(first, i + 1);
      buckets.push(bucketOf(t0, t1, sel.filter((r) => r.t >= t0 && r.t < t1)));
    }
    return { unit: 'day', from: first, to: addDays(first, 7), buckets };
  }
  let from: number;
  let to: number;
  if (range === 'today') {
    const hour = (ms: number) => new Date(ms).setMinutes(0, 0, 0);
    const nowHour = hour(now);
    from = Math.min(sel.length ? hour(sel[0].t) : nowHour - 3_600_000, nowHour - 2 * 3_600_000);
    to = Math.ceil((now + 1) / BUCKET_MS) * BUCKET_MS;
  } else {
    const span = range === '1h' ? 3_600_000 : 4 * 3_600_000;
    from = Math.floor((now - span) / BUCKET_MS) * BUCKET_MS;
    to = Math.ceil((now + 1) / BUCKET_MS) * BUCKET_MS;
  }
  const buckets: Bucket[] = [];
  const byBucket = new Map<number, MinuteRec[]>();
  for (const r of sel) {
    const k = Math.floor(r.t / BUCKET_MS) * BUCKET_MS;
    const list = byBucket.get(k);
    if (list) list.push(r);
    else byBucket.set(k, [r]);
  }
  for (let t0 = from; t0 < to; t0 += BUCKET_MS) buckets.push(bucketOf(t0, t0 + BUCKET_MS, byBucket.get(t0) ?? []));
  return { unit: 'five-minute', from, to, buckets };
}

/** Good and bad seconds for each hour of the day, across all given records. */
export function hourly(recs: MinuteRec[]): { goodS: number[]; badS: number[] } {
  const goodS = new Array<number>(24).fill(0);
  const badS = new Array<number>(24).fill(0);
  for (const r of recs) {
    const h = new Date(r.t).getHours();
    goodS[h] += r.good;
    badS[h] += badSeconds(r);
  }
  return { goodS, badS };
}

const hourLabel = (h: number): { n: number; s: 'am' | 'pm' } => {
  const hh = ((h % 24) + 24) % 24;
  return { n: hh % 12 || 12, s: hh < 12 ? 'am' : 'pm' };
};

/** Hours from start up to end, as in "3 to 5 pm". */
export function hourWindow(start: number, end: number): string {
  const a = hourLabel(start);
  const b = hourLabel(end);
  return a.s === b.s ? `${a.n} to ${b.n} ${b.s}` : `${a.n} ${a.s} to ${b.n} ${b.s}`;
}

export interface Cause {
  id: CheckId;
  label: string;
  seconds: number;
  minutes: number;
  /** Share of all bad-posture time, 0 to 100. */
  share: number;
  /** When the cause was most frequent, for example "3 to 5 pm". Null when there is too little time. */
  worst: string | null;
  worstStart: number | null;
}

export const CAUSE_LABEL: Record<CheckId, string> = {
  forward: 'Forward head',
  slouch: 'Slouch',
  pitch: 'Head down',
  tilt: 'Head tilt',
  close: 'Too close',
  shrug: 'Shoulders raised',
  shoulderTilt: 'Shoulder tilt',
  lean: 'Lean',
};

/** Hour-of-day window with the most time in the given causes. */
export function worstWindow(recs: MinuteRec[], ids: CheckId[]): { label: string; start: number } | null {
  const perHour = new Array<number>(24).fill(0);
  for (const r of recs) {
    const h = new Date(r.t).getHours();
    for (const id of ids) perHour[h] += r.issue[id] ?? 0;
  }
  const total = perHour.reduce((a, b) => a + b, 0);
  if (total < 60) return null;
  let best = 0;
  let bestSum = -1;
  for (let h = 0; h < 23; h++) {
    const s = perHour[h] + perHour[h + 1];
    if (s > bestSum) {
      bestSum = s;
      best = h;
    }
  }
  let start = best;
  let end = best + 2;
  if (perHour[best] < 0.2 * bestSum) start = best + 1;
  else if (perHour[best + 1] < 0.2 * bestSum) end = best + 1;
  return { label: hourWindow(start, end), start };
}

/** Bad-posture time by cause, largest first. Causes with no time are left out. */
export function breakdown(recs: MinuteRec[]): Cause[] {
  const t = totals(recs);
  return CHECK_IDS.filter((id) => t.byCause[id] > 0)
    .map((id) => {
      const w = worstWindow(recs, [id]);
      return {
        id,
        label: CAUSE_LABEL[id] ?? CHECKS[id].label,
        seconds: t.byCause[id],
        minutes: t.byCause[id] / 60,
        share: t.badS > 0 ? (t.byCause[id] / t.badS) * 100 : 0,
        worst: w?.label ?? null,
        worstStart: w?.start ?? null,
      };
    })
    .sort((a, b) => b.seconds - a.seconds);
}

export interface EyeSummary {
  observedMin: number;
  /** Average blinks per minute, null with less than a minute observed. */
  avgRate: number | null;
  /** Share of observed time spent in minutes below 8 blinks per minute, 0 to 100. */
  underShare: number | null;
  incompleteShare: number | null;
  twentyDone: number;
  twentySkipped: number;
}

export function eyeSummary(recs: MinuteRec[]): EyeSummary {
  const t = totals(recs);
  let under = 0;
  let used = 0;
  for (const r of recs) {
    if (r.observed < 30) continue;
    used += r.observed;
    if ((r.blinks * 60) / r.observed < LOW_BLINK_RATE) under += r.observed;
  }
  return {
    observedMin: t.observedS / 60,
    avgRate: t.observedS >= 60 ? (t.blinks * 60) / t.observedS : null,
    underShare: used >= 60 ? (under / used) * 100 : null,
    incompleteShare: t.blinks >= 10 ? (t.incomplete / t.blinks) * 100 : null,
    twentyDone: t.twentyDone,
    twentySkipped: t.twentySkipped,
  };
}

export interface Streak {
  start: number;
  /** Start of the last minute in the streak. */
  end: number;
  minutes: number;
  recs: MinuteRec[];
}

const PRESENT_MIN_S = 10;
const BREAK_GAP_MS = 2 * MINUTE_MS;

/** Unbroken stretches of being in view. Two minutes without being seen ends a stretch, as for breaks. */
export function streaks(recs: MinuteRec[]): Streak[] {
  const present = recs.filter((r) => r.good + badSeconds(r) + r.unknown >= PRESENT_MIN_S).sort((a, b) => a.t - b.t);
  const out: Streak[] = [];
  let cur: MinuteRec[] = [];
  const close = () => {
    if (!cur.length) return;
    out.push({ start: cur[0].t, end: cur[cur.length - 1].t, minutes: (cur[cur.length - 1].t - cur[0].t) / MINUTE_MS + 1, recs: cur });
    cur = [];
  };
  for (const r of present) {
    if (cur.length && r.t - cur[cur.length - 1].t > BREAK_GAP_MS) close();
    cur.push(r);
  }
  close();
  return out;
}

export const longestStreak = (recs: MinuteRec[]): Streak | null =>
  streaks(recs).reduce<Streak | null>((best, s) => (!best || s.minutes > best.minutes ? s : best), null);

/** Weakest and strongest stretches of the trend, for captions. Needs at least two minutes of data in a bucket. */
export function extremes(tr: Trend): { best: Bucket | null; worst: Bucket | null } {
  const usable = tr.buckets.filter((b) => b.pct !== null && b.goodS + b.badS >= 120);
  if (!usable.length) return { best: null, worst: null };
  let best = usable[0];
  let worst = usable[0];
  for (const b of usable) {
    if ((b.pct as number) > (best.pct as number)) best = b;
    if ((b.pct as number) < (worst.pct as number)) worst = b;
  }
  return { best, worst };
}
