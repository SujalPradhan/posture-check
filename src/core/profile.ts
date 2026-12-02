import { addDays, breakdown, eyeSummary, longestStreak, startOfDay, totals } from './insights.ts';
import { badSeconds, MINUTE_MS, type MinuteRec } from './minutes.ts';
import { buildReport, fmtDur, GROUPS } from './report.ts';
import { buildProgress, type Progress } from './progress.ts';
import type { CheckId } from './types.ts';

export const MIN_DAYS = 3;
const DAY_MIN_TRACKED_S = 30 * 60;
const RECORD_MIN_ASSESSED_S = 2 * 3600;
const WEEK_MIN_TRACKED_S = 3600;
const GOOD_DAY = 80;
const STEADY_DAY = 70;
const STEADY_RUN = 5;
const GOOD_MINUTE = 0.75;
const BETTER_BY = 0.15;
const AFTER_MIN_DAYS = 3;

export interface Week {
  /** 1 is the oldest week with data. */
  n: number;
  from: number;
  /** Last day of the week, or today for the latest one. */
  to: number;
  days: number;
  trackedS: number;
  goodPct: number | null;
  breaks: number;
  blinkRate: number | null;
  top: { id: CheckId; label: string; minPerHour: number; share: number } | null;
  latest: boolean;
}

export interface DayRow {
  start: number;
  trackedS: number;
  assessedS: number;
  goodPct: number | null;
  breaks: number;
  blinkRate: number | null;
  twentyDone: number;
}

export interface RecordItem {
  id: string;
  label: string;
  value: string;
  detail: string;
}

export interface Milestone {
  id: string;
  t: number;
  title: string;
  detail: string;
}

export interface AdviceItem {
  id: string;
  title: string;
  first: string;
  /** Day the Report first listed it as an issue. */
  date: number;
  metric: string;
  unit: string;
  before: number;
  after: number | null;
  verdict: 'better' | 'worse' | 'same' | 'early';
  text: string;
}

export interface MainIssue {
  id: CheckId;
  label: string;
  weeks: { n: number; minPerHour: number; share: number; top: boolean }[];
  summary: string;
}

export interface Profile {
  enough: boolean;
  since: number | null;
  daysTracked: number;
  hours: number;
  thisWeekPct: number | null;
  firstWeekPct: number | null;
  /** This week minus the first week, in points. Null with only one week of data. */
  change: number | null;
  weeks: Week[];
  records: RecordItem[];
  mainIssue: MainIssue | null;
  milestones: Milestone[];
  advice: AdviceItem[];
  progress: Progress | null;
}

export const dateText = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const shortDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const r1 = (n: number) => Math.round(n * 10) / 10;

function dayRows(all: MinuteRec[]): DayRow[] {
  const by = new Map<number, MinuteRec[]>();
  for (const r of all) {
    const k = startOfDay(r.t);
    const l = by.get(k);
    if (l) l.push(r);
    else by.set(k, [r]);
  }
  return [...by.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([start, recs]) => {
      const t = totals(recs);
      return { start, trackedS: t.trackedS, assessedS: t.assessedS, goodPct: t.goodPct, breaks: t.breaks, blinkRate: eyeSummary(recs).avgRate, twentyDone: t.twentyDone };
    });
}

const perHour = (sec: number, trackedS: number) => (trackedS > 0 ? sec / 60 / (trackedS / 3600) : 0);

function weeksOf(all: MinuteRec[], now: number): { week: Week; recs: MinuteRec[] }[] {
  if (!all.length) return [];
  const today = startOfDay(now);
  let first = startOfDay(Math.min(...all.map((r) => r.t)));
  let span = 0;
  while (first < today) {
    first = addDays(first, 1);
    span++;
  }
  const count = Math.floor(span / 7) + 1;
  const out: { week: Week; recs: MinuteRec[] }[] = [];
  for (let k = 0; k < count; k++) {
    const from = addDays(today, -6 - 7 * k);
    const end = addDays(today, 1 - 7 * k);
    const recs = all.filter((r) => r.t >= from && r.t < end && r.t <= now);
    const t = totals(recs);
    const b = breakdown(recs)[0];
    const days = new Set(recs.filter((r) => r.good + badSeconds(r) + r.unknown > 0).map((r) => startOfDay(r.t))).size;
    out.push({
      recs,
      week: {
        n: count - k, from, to: k === 0 ? today : addDays(end, -1), days, trackedS: t.trackedS, goodPct: t.goodPct, breaks: Math.round(t.breaks),
        blinkRate: eyeSummary(recs).avgRate,
        top: b ? { id: b.id, label: b.label, minPerHour: perHour(b.seconds, t.trackedS), share: b.share } : null,
        latest: k === 0,
      },
    });
  }
  return out.reverse();
}

function goodRun(all: MinuteRec[]): { minutes: number; start: number } | null {
  const sorted = all.filter((r) => r.good + badSeconds(r) >= 30).sort((a, b) => a.t - b.t);
  let best: { minutes: number; start: number } | null = null;
  let len = 0;
  let start = 0;
  let prev = -Infinity;
  for (const r of sorted) {
    const ok = r.good / (r.good + badSeconds(r)) >= GOOD_MINUTE;
    if (!ok) {
      len = 0;
    } else {
      if (len === 0 || r.t - prev !== MINUTE_MS) {
        len = 0;
        start = r.t;
      }
      len++;
      if (!best || len > best.minutes) best = { minutes: len, start };
    }
    prev = r.t;
  }
  return best;
}

function records(all: MinuteRec[], days: DayRow[], weeks: Week[]): RecordItem[] {
  const out: RecordItem[] = [];
  const eligible = days.filter((d) => d.assessedS >= RECORD_MIN_ASSESSED_S && d.goodPct !== null);
  const pick = <T,>(list: T[], key: (x: T) => number, dir: 1 | -1) => list.reduce<T | null>((b, x) => (!b || (key(x) - key(b)) * dir > 0 ? x : b), null);
  const best = pick(eligible, (d) => d.goodPct as number, 1);
  if (best) out.push({ id: 'best-day', label: 'Best day', value: `${best.goodPct}%`, detail: `${dateText(best.start)}, good posture` });
  const worst = pick(eligible, (d) => d.goodPct as number, -1);
  if (worst && worst !== best) out.push({ id: 'roughest-day', label: 'Roughest day', value: `${worst.goodPct}%`, detail: `${dateText(worst.start)}, good posture` });
  const bw = pick(weeks.filter((w) => w.goodPct !== null && w.trackedS >= WEEK_MIN_TRACKED_S), (w) => w.goodPct as number, 1);
  if (bw && weeks.length > 1) out.push({ id: 'best-week', label: 'Best week', value: `${bw.goodPct}%`, detail: `Week ${bw.n}, ${shortDate(bw.from)} to ${shortDate(bw.to)}` });
  const run = goodRun(all);
  if (run && run.minutes >= 5) out.push({ id: 'good-run', label: 'Longest good-posture run', value: fmtDur(run.minutes * 60), detail: `${dateText(run.start)}, from ${clock(run.start)}` });
  const breaks = pick(days.filter((d) => d.breaks > 0), (d) => d.breaks, 1);
  if (breaks) out.push({ id: 'most-breaks', label: 'Most breaks in a day', value: String(Math.round(breaks.breaks)), detail: `${dateText(breaks.start)}, away 2 min or more` });
  const blink = pick(eligible.filter((d) => d.blinkRate !== null), (d) => d.blinkRate as number, 1);
  if (blink) out.push({ id: 'best-blink', label: 'Best blink rate', value: `${r1(blink.blinkRate as number)} per min`, detail: `${dateText(blink.start)}, day average` });
  const twenty = pick(days.filter((d) => d.twentyDone > 0), (d) => d.twentyDone, 1);
  if (twenty) out.push({ id: 'most-20', label: 'Most 20-20-20 breaks done', value: String(twenty.twentyDone), detail: dateText(twenty.start) });
  const sit = all.length ? longestStreak(all) : null;
  if (sit) out.push({ id: 'longest-sit', label: 'Longest unbroken sitting', value: fmtDur(sit.minutes * 60), detail: `${dateText(sit.start)}, from ${clock(sit.start)}` });
  return out;
}

function mainIssue(all: MinuteRec[], wk: { week: Week; recs: MinuteRec[] }[]): MainIssue | null {
  const top = breakdown(all)[0];
  if (!top) return null;
  const weeks = wk
    .filter(({ week }) => week.trackedS >= WEEK_MIN_TRACKED_S)
    .map(({ week, recs }) => {
      const t = totals(recs);
      return { n: week.n, minPerHour: perHour(t.byCause[top.id], t.trackedS), share: t.badS > 0 ? (t.byCause[top.id] / t.badS) * 100 : 0, top: week.top?.id === top.id };
    });
  let summary = `${top.label} is the biggest cause of bad posture overall.`;
  if (weeks.length >= 2) {
    const a = weeks[0];
    const z = weeks[weeks.length - 1];
    const drop = a.minPerHour > 0 ? Math.round((1 - z.minPerHour / a.minPerHour) * 100) : 0;
    const move = drop >= 5 ? `down ${drop}%` : drop <= -5 ? `up ${-drop}%` : 'about the same';
    summary = `${top.label} took ${r1(a.minPerHour)} min of every tracked hour in week ${a.n} and ${r1(z.minPerHour)} min in week ${z.n}, ${move}.`;
  }
  return { id: top.id, label: top.label, weeks, summary };
}

function milestones(days: DayRow[], weeks: { week: Week; recs: MinuteRec[] }[], issue: MainIssue | null, advice: AdviceItem[]): Milestone[] {
  const out: Milestone[] = [];
  if (days.length) out.push({ id: 'first', t: days[0].start, title: 'First calibration', detail: 'Tracking started this day.' });
  const ok = (d: DayRow) => d.assessedS >= RECORD_MIN_ASSESSED_S && d.goodPct !== null;
  const g = days.find((d) => ok(d) && (d.goodPct as number) >= GOOD_DAY);
  if (g) out.push({ id: 'first-80', t: g.start, title: `First ${GOOD_DAY}% day`, detail: `${g.goodPct}% good posture.` });
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    const d = days[i];
    const steady = ok(d) && (d.goodPct as number) >= STEADY_DAY;
    const consecutive = i > 0 && addDays(days[i - 1].start, 1) === d.start;
    run = !steady ? 0 : run > 0 && consecutive ? run + 1 : 1;
    if (run === STEADY_RUN) {
      out.push({ id: 'steady', t: d.start, title: `${STEADY_RUN}-day streak above ${STEADY_DAY}%`, detail: `Five days in a row at ${STEADY_DAY}% or better.` });
      break;
    }
  }
  if (issue && issue.weeks.length >= 2 && issue.weeks[0].minPerHour > 0) {
    const first = issue.weeks[0];
    const half = issue.weeks.find((w, i) => i > 0 && w.minPerHour <= first.minPerHour / 2);
    const w = half && weeks.find((x) => x.week.n === half.n);
    if (half && w) out.push({ id: 'halved', t: w.week.from, title: `${issue.label} halved`, detail: `${r1(half.minPerHour)} min per tracked hour in week ${half.n}, from ${r1(first.minPerHour)} in week ${first.n}.` });
  }
  const firstAdvice = [...advice].sort((a, b) => a.date - b.date)[0];
  if (firstAdvice) out.push({ id: 'advice', t: firstAdvice.date, title: 'First weekly report advice', detail: `The Report first listed ${firstAdvice.title.toLowerCase()} as an issue.` });
  return out.sort((a, b) => a.t - b.t);
}

const GROUP_BY_ID = new Map(GROUPS.map((g) => [g.id, g]));

function adviceMetric(id: string, recs: MinuteRec[], days: number): { value: number; unit: string; metric: string; lowerIsBetter: boolean; show?: (v: number) => string } | null {
  const t = totals(recs);
  const g = GROUP_BY_ID.get(id);
  if (g) {
    const sec = g.ids.reduce((n, c) => n + t.byCause[c], 0);
    return { value: perHour(sec, t.trackedS), unit: 'min per tracked hour', metric: `${g.title.toLowerCase()} time`, lowerIsBetter: true };
  }
  if (id === 'blink') {
    const e = eyeSummary(recs);
    return e.avgRate === null ? null : { value: e.avgRate, unit: 'blinks per min', metric: 'blink rate', lowerIsBetter: false };
  }
  if (id === 'sitting') {
    const by = new Map<number, MinuteRec[]>();
    for (const r of recs) {
      const k = startOfDay(r.t);
      const l = by.get(k);
      if (l) l.push(r);
      else by.set(k, [r]);
    }
    const longest = [...by.values()].map((l) => longestStreak(l)?.minutes ?? 0);
    if (!longest.length || days <= 0) return null;
    return { value: longest.reduce((a, b) => a + b, 0) / longest.length, unit: 'min, average longest stretch a day', metric: 'longest sitting stretch, averaged over the days', lowerIsBetter: true, show: (v) => fmtDur(v * 60) };
  }
  return null;
}

const shown = (m: { unit: string; show?: (v: number) => string }, v: number, withUnit = true) => (m.show ? m.show(v) : withUnit ? `${r1(v)} ${m.unit}` : String(r1(v)));

function advice(all: MinuteRec[], days: DayRow[], now: number): AdviceItem[] {
  if (days.length < 7) return [];
  const today = startOfDay(now);
  const seen = new Map<string, { date: number; title: string; first: string }>();
  for (let i = 6; i < days.length; i++) {
    const day = days[i].start;
    const upto = Math.min(now, addDays(day, 1) - 1);
    const win = all.filter((r) => r.t >= addDays(day, -6) && r.t <= upto);
    const rep = buildReport(win, '7d', upto);
    for (const f of rep.issues) if (!seen.has(f.id)) seen.set(f.id, { date: day, title: f.title, first: f.first });
    if (day >= today) break;
  }
  const out: AdviceItem[] = [];
  for (const [id, a] of seen) {
    const before = all.filter((r) => r.t >= addDays(a.date, -6) && r.t < addDays(a.date, 1));
    const afterRecs = all.filter((r) => r.t >= addDays(a.date, 1) && r.t <= now);
    const afterDays = new Set(afterRecs.filter((r) => r.good + badSeconds(r) + r.unknown > 0).map((r) => startOfDay(r.t))).size;
    const b = adviceMetric(id, before, 7);
    if (!b) continue;
    const base = { id, title: a.title, first: a.first, date: a.date, metric: b.metric, unit: b.unit, before: b.value };
    const z = afterDays >= AFTER_MIN_DAYS ? adviceMetric(id, afterRecs, afterDays) : null;
    const when = `The Report first suggested this on ${dateText(a.date)}.`;
    if (!z) {
      out.push({ ...base, after: null, verdict: 'early', text: `${when} It is too early to compare: at least ${AFTER_MIN_DAYS} days after are needed.` });
      continue;
    }
    const rel = b.value > 0 ? (z.value - b.value) / b.value : 0;
    const gain = b.lowerIsBetter ? -rel : rel;
    const verdict = gain >= BETTER_BY ? 'better' : gain <= -BETTER_BY ? 'worse' : 'same';
    const move = verdict === 'better' ? 'It improved after that date.' : verdict === 'worse' ? 'It got worse after that date.' : 'There was no clear change after that date.';
    out.push({
      ...base, after: z.value, verdict,
      text: `${when} In the 7 days before, ${b.metric} was ${shown(b, b.value)}. Since, it has been ${shown(b, z.value, false)}. ${move} This is an association, not proof that the advice caused it.`,
    });
  }
  return out.sort((a, b) => a.date - b.date);
}

export function buildProfile(all: MinuteRec[], now: number): Profile {
  const upto = all.filter((r) => r.t <= now);
  const days = dayRows(upto);
  const tracked = days.filter((d) => d.trackedS >= DAY_MIN_TRACKED_S);
  const totalS = days.reduce((n, d) => n + d.trackedS, 0);
  const wk = weeksOf(upto, now);
  const weeks = wk.map((w) => w.week);
  const base: Profile = {
    enough: false, since: days.length ? days[0].start : null, daysTracked: tracked.length, hours: totalS / 3600, thisWeekPct: null, firstWeekPct: null, change: null,
    weeks, records: [], mainIssue: null, milestones: [], advice: [], progress: null,
  };
  if (tracked.length < MIN_DAYS) return base;
  const latest = weeks[weeks.length - 1];
  const firstWeek = weeks.find((w) => w.trackedS >= WEEK_MIN_TRACKED_S && w.goodPct !== null) ?? null;
  const thisPct = latest.goodPct;
  const firstPct = firstWeek && firstWeek !== latest ? firstWeek.goodPct : null;
  const issue = mainIssue(upto, wk);
  const adv = advice(upto, days, now);
  const out: Profile = {
    ...base,
    enough: true,
    thisWeekPct: thisPct,
    firstWeekPct: firstPct,
    change: thisPct !== null && firstPct !== null ? thisPct - firstPct : null,
    records: records(upto, days, weeks),
    mainIssue: issue,
    milestones: milestones(days, wk, issue, adv),
    advice: adv,
  };
  out.progress = buildProgress(upto, now, out);
  return out;
}
