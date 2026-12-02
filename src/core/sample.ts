import { emptyMinute, MINUTE_MS, type MinuteRec } from './minutes.ts';
import { startOfDay } from './insights.ts';

export const SAMPLE_SEED = 4207;
const DAYS = 7;
const MIN_TODAY_START = 10 * 60 + 15;
const DAY_END = 18 * 60 + 5;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const dayAt = (base: number, offset: number) => {
  const d = new Date(base);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
};

const minuteAt = (dayStart: number, m: number) => {
  const d = new Date(dayStart);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m).getTime();
};

interface Seg {
  from: number;
  to: number;
  away: boolean;
}

/** Minute-of-day segments for one day. Gaps between segments are not tracked. */
function schedule(weekend: boolean, r: () => number, breakChance = 0.7): Seg[] {
  const j = (n: number) => Math.round((r() - 0.5) * 2 * n);
  if (weekend) {
    const a = 12 * 60 + 30 + j(10);
    const b = 14 * 60 + 30 + j(15);
    return [
      { from: 9 * 60 + 45 + j(10), to: a, away: false },
      { from: a, to: b, away: true },
      { from: b, to: 16 * 60 + 45 + j(15), away: false },
    ];
  }
  const start = 9 * 60 + 30 + Math.abs(j(8));
  const lunch = 12 * 60 + 55 + j(15);
  const lunchEnd = lunch + 40 + Math.round(r() * 15);
  const out: Seg[] = [];
  const morningBreak = r() < breakChance;
  const afternoonBreak = r() < breakChance;
  const bAt = 11 * 60 + 5 + j(10);
  const cAt = 15 * 60 + 30 + j(10);
  const end = 17 * 60 + 50 + Math.round(r() * 15);
  let at = start;
  const work = (to: number) => {
    out.push({ from: at, to, away: false });
    at = to;
  };
  const gap = (len: number) => {
    out.push({ from: at, to: at + len, away: true });
    at += len;
  };
  if (morningBreak) {
    work(bAt);
    gap(4 + Math.round(r() * 2));
  }
  work(lunch);
  gap(lunchEnd - lunch);
  if (afternoonBreak) {
    work(cAt);
    gap(5);
  }
  work(end);
  return out;
}

interface DayPlan {
  start: number;
  weekend: boolean;
  quality: number;
  seed: number;
  /** 0 to 1: how well the person keeps up breaks and the 20-20-20 habit. */
  care?: number;
}

function dayMinutes(plan: DayPlan): MinuteRec[] {
  const r = mulberry(plan.seed);
  const care = plan.care ?? 0;
  const segs = schedule(plan.weekend, r, 0.7 + 0.25 * care);
  const out: MinuteRec[] = [];
  let since = 0;
  let awayRun = 0;
  const q = plan.quality;
  for (const seg of segs) {
    for (let m = seg.from; m < seg.to; m++) {
      const rec = emptyMinute(minuteAt(plan.start, m));
      if (seg.away) {
        awayRun++;
        rec.away = 60;
        if (awayRun === 2) rec.breaks = 1;
        since = 0;
        out.push(rec);
        continue;
      }
      awayRun = 0;
      const x = clamp((m - 570) / 510, 0, 1);
      const unknown = r() < 0.05 ? 1 + Math.floor(r() * 4) : 0;
      const forward = clamp(q * (0.03 + 0.5 * x ** 1.8) + (r() - 0.5) * 0.12, 0, 0.9);
      const slouch = x > 0.55 ? clamp(q * 0.22 * ((x - 0.55) / 0.45) + (r() - 0.5) * 0.1, 0, 0.5) : 0;
      const shrug = r() < 0.04 * q ? 0.3 + r() * 0.2 : 0;
      const lean = r() < 0.03 * q ? 0.25 + r() * 0.2 : 0;
      const scale = Math.min(1, 0.85 / Math.max(0.01, forward + slouch + shrug + lean));
      const sec = (f: number) => Math.round(f * scale * 60);
      const issue = { forward: sec(forward), slouch: sec(slouch), shrug: sec(shrug), lean: sec(lean) };
      for (const [k, v] of Object.entries(issue)) if (v > 0) rec.issue[k as 'forward'] = v;
      const bad = issue.forward + issue.slouch + issue.shrug + issue.lean;
      rec.unknown = unknown;
      rec.good = 60 - bad - unknown;
      rec.observed = 60 - unknown;
      const rate = clamp(17 - 10 * Math.min(1, since / 75) - 1.5 * x * (q > 1.5 ? 1.5 : 1) + (r() - 0.5) * 3 + 2.5 * care, 3, 20);
      rec.blinks = Math.round((rate * rec.observed) / 60);
      rec.incomplete = Math.round(rec.blinks * clamp(0.15 + 0.2 * x + (r() - 0.5) * 0.1, 0, 1));
      if (r() < 0.03 + 0.05 * x) rec.touches = 1;
      if (since % 20 === 19) {
        const done = r() < clamp(0.62 - 0.3 * x - (q > 1.5 ? 0.2 : 0) + 0.25 * care, 0.1, 0.9);
        if (done) rec.twentyDone = 1;
        else rec.twentySkipped = 1;
      }
      since++;
      out.push(rec);
    }
  }
  return out;
}

function plans(now: number, seed: number): DayPlan[] {
  const today = startOfDay(now);
  const days = Array.from({ length: DAYS }, (_, i) => dayAt(today, i - (DAYS - 1)));
  const work = days.filter((d) => ![0, 6].includes(new Date(d).getDay()));
  const better = work[1];
  const worse = work[3];
  return days.map((start, i) => {
    const weekend = [0, 6].includes(new Date(start).getDay());
    const rr = mulberry(seed * 31 + i * 7919);
    const quality = weekend ? 0.45 : start === better ? 0.2 : start === worse ? 1.85 : 0.85 + rr() * 0.3;
    return { start, weekend, quality, seed: seed * 977 + i * 104729 };
  });
}

/** Seven days ending on the day of `now`. Today holds minutes up to `now` only. */
export function generateSample(now: number, seed = SAMPLE_SEED): MinuteRec[] {
  const recs: MinuteRec[] = [];
  for (const p of plans(now, seed)) for (const r of dayMinutes(p)) if (r.t <= now) recs.push(r);
  return recs;
}

/**
 * The time a sample week is generated up to. Opened before about 10:15 or after the workday it is
 * a full day, and in the middle of a long gap it steps back so the last hour has data.
 */
export function sampleNow(real: number, seed = SAMPLE_SEED): number {
  const today = startOfDay(real);
  const mins = Math.floor((real - today) / MINUTE_MS);
  if (mins < MIN_TODAY_START) return minuteAt(dayAt(today, -1), DAY_END);
  if (mins >= DAY_END) return minuteAt(today, DAY_END);
  let at = real;
  const recs = generateSample(real, seed).filter((r) => r.t >= startOfDay(real));
  const present = (t: number) => recs.filter((r) => r.t > t - 3_600_000 && r.t <= t && !r.away).length;
  if (present(at) >= 30) return at;
  const worked = recs.filter((r) => !r.away);
  for (let i = worked.length - 1; i >= 0; i--) {
    const t = worked[i].t;
    if (present(t) >= 30) {
      at = t;
      break;
    }
  }
  return at;
}

export const SAMPLE_PERSON = {
  name: 'Jamie',
  role: 'Designer, works at a laptop 9:30 to 6',
};

export const PROFILE_DAYS = 28;
const WEEK_QUALITY = [1.55, 1.25, 0.8, 0.62];
const WEEK_CARE = [0, 0.15, 0.7, 1];

function profilePlans(now: number, seed: number): DayPlan[] {
  const today = startOfDay(now);
  const days = Array.from({ length: PROFILE_DAYS }, (_, i) => dayAt(today, i - (PROFILE_DAYS - 1)));
  const isWeekend = (d: number) => [0, 6].includes(new Date(d).getDay());
  const work = days.filter((d) => !isWeekend(d));
  const bad = work[Math.floor(work.length * 0.65)];
  const good = work[work.length - 4];
  return days.map((start, i) => {
    const week = Math.floor(i / 7);
    const weekend = isWeekend(start);
    const rr = mulberry(seed * 31 + i * 7919);
    const base = WEEK_QUALITY[week];
    const quality = start === bad ? 1.9 : start === good ? 0.2 : weekend ? base * 1.2 : base * (0.9 + rr() * 0.2);
    return { start, weekend, quality, care: WEEK_CARE[week], seed: seed * 977 + i * 104729 };
  });
}

/** Four weeks ending on the day of `now`: poor at first, then better as the person acts on the advice. */
export function generateProfileSample(now: number, seed = SAMPLE_SEED): MinuteRec[] {
  const recs: MinuteRec[] = [];
  for (const p of profilePlans(now, seed)) for (const r of dayMinutes(p)) if (r.t <= now) recs.push(r);
  return recs;
}
