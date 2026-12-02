import { addDays, breakdown, startOfDay, totals } from './insights.ts';
import type { MinuteRec } from './minutes.ts';
import type { Profile } from './profile.ts';

const DAY_MIN_TRACKED_S = 30 * 60;
const BEST_MIN_ASSESSED_S = 2 * 3600;
const ROLL_DAYS = 7;
const DIP_BELOW_AVG = 15;
const STEADY_WITHIN = 3;

export interface ProgressDay {
  t: number;
  /** Position on the day axis, 0 for the first day. */
  i: number;
  goodPct: number;
  trackedS: number;
  top: string | null;
  /** Minutes per tracked hour of the main issue. */
  issue: number;
}

export interface Progress {
  from: number;
  /** Number of calendar days from the first tracked day to today. */
  n: number;
  days: ProgressDay[];
  /** Rolling good %, one slot per calendar day, null where no tracked day falls in the window. */
  avg: (number | null)[];
  issueAvg: (number | null)[];
  issue: { id: string; label: string } | null;
  mondays: { i: number; t: number }[];
  weeks: { n: number; i0: number; i1: number }[];
  milestones: { id: string; i: number; t: number; title: string }[];
  advice: { id: string; i: number; t: number; title: string; short: string; main: boolean }[];
  best: ProgressDay | null;
  worst: ProgressDay | null;
  dips: ProgressDay[];
}

export const ADVICE_SHORT: Record<string, string> = {
  forward: 'sit back and tuck chin',
  pitch: 'raise the screen',
  slouch: 'hips back, support the lower back',
  shrug: 'let the shoulders drop',
  asymmetry: 'centre the screen and keyboard',
  close: 'sit an arm\'s length away',
  blink: 'look away every 20 minutes',
  sitting: 'stand up and walk',
};

export function rolling(values: (number | null)[], size = ROLL_DAYS): (number | null)[] {
  return values.map((_, k) => {
    const w = values.slice(Math.max(0, k - size + 1), k + 1).filter((v): v is number => v !== null);
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length : null;
  });
}

/** Mondays inside the axis, thinned to every `step`th one so labels do not collide. */
export function mondayTicks(from: number, n: number, step = 1): { i: number; t: number }[] {
  const out: { i: number; t: number }[] = [];
  for (let i = 0; i < n; i++) {
    const t = addDays(from, i);
    if (new Date(t).getDay() === 1) out.push({ i, t });
  }
  return out.filter((_, k) => k % step === 0);
}

export function buildProgress(all: MinuteRec[], now: number, p: Omit<Profile, 'progress'>): Progress | null {
  if (!p.enough || p.since === null) return null;
  const today = startOfDay(now);
  const from = p.since;
  const calendar: number[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) calendar.push(d);
  const n = calendar.length;
  const index = new Map(calendar.map((t, i) => [t, i]));
  const byDay = new Map<number, MinuteRec[]>();
  for (const r of all) {
    if (r.t > now) continue;
    const k = startOfDay(r.t);
    const l = byDay.get(k);
    if (l) l.push(r);
    else byDay.set(k, [r]);
  }
  const issueId = p.mainIssue?.id ?? null;
  const days: ProgressDay[] = [];
  const assessed = new Map<number, number>();
  for (const [t, recs] of byDay) {
    const i = index.get(t);
    const tot = totals(recs);
    if (i === undefined || tot.trackedS < DAY_MIN_TRACKED_S || tot.goodPct === null) continue;
    const top = breakdown(recs)[0];
    days.push({
      t, i, goodPct: tot.goodPct, trackedS: tot.trackedS, top: top ? top.label : null,
      issue: issueId ? tot.byCause[issueId] / 60 / (tot.trackedS / 3600) : 0,
    });
    assessed.set(t, tot.assessedS);
  }
  days.sort((a, b) => a.t - b.t);
  const pct = calendar.map(() => null as number | null);
  const iss = calendar.map(() => null as number | null);
  for (const d of days) {
    pct[d.i] = d.goodPct;
    iss[d.i] = d.issue;
  }
  const avg = rolling(pct);
  const issueAvg = rolling(iss);
  const clamp = (t: number) => Math.min(n - 1, Math.max(0, index.get(startOfDay(t)) ?? (t < from ? 0 : n - 1)));
  const eligible = days.filter((d) => (assessed.get(d.t) ?? 0) >= BEST_MIN_ASSESSED_S);
  const best = eligible.reduce<ProgressDay | null>((b, d) => (!b || d.goodPct > b.goodPct ? d : b), null);
  const worst = eligible.reduce<ProgressDay | null>((b, d) => (!b || d.goodPct < b.goodPct ? d : b), null);
  const firstWeekEnd = p.weeks.length > 1 ? p.weeks[1].from : from;
  const dips = days
    .filter((d) => d.t >= firstWeekEnd && d.goodPct <= (avg[d.i] as number) - DIP_BELOW_AVG)
    .sort((a, b) => a.goodPct - b.goodPct)
    .slice(0, 2)
    .sort((a, b) => a.t - b.t);
  const mainAdvice = p.advice.find((a) => a.id === issueId) ?? p.advice[0];
  return {
    from, n, days, avg, issueAvg,
    issue: p.mainIssue ? { id: p.mainIssue.id, label: p.mainIssue.label } : null,
    mondays: mondayTicks(from, n),
    weeks: p.weeks.map((w, k) => ({ n: w.n, i0: clamp(Math.max(w.from, from)), i1: k === p.weeks.length - 1 ? n - 1 : clamp(addDays(p.weeks[k + 1].from, -1)) })),
    milestones: p.milestones.map((m) => ({ id: m.id, i: clamp(m.t), t: m.t, title: m.title })),
    advice: p.advice.map((a) => ({ id: a.id, i: clamp(a.date), t: a.date, title: a.title, short: ADVICE_SHORT[a.id] ?? a.title.toLowerCase(), main: a === mainAdvice })),
    best, worst, dips,
  };
}

export const steadyWithin = (change: number | null) => change !== null && Math.abs(change) <= STEADY_WITHIN;
