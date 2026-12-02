import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProfile, MIN_DAYS } from '../src/core/profile.ts';
import { generateProfileSample, PROFILE_DAYS, SAMPLE_PERSON, sampleNow } from '../src/core/sample.ts';
import { HistoryStore, memoryBackend } from '../src/core/history-store.ts';
import { SampleMode } from '../src/core/sample-mode.ts';
import { addDays, selectRange, startOfDay, totals } from '../src/core/insights.ts';
import { buildReport } from '../src/core/report.ts';
import { badSeconds, type MinuteRec } from '../src/core/minutes.ts';
import { at, minute, run } from './synthetic.ts';

const NOW = new Date(2026, 2, 5, 14, 30).getTime();
const sample = () => {
  const now = sampleNow(NOW);
  const recs = generateProfileSample(now);
  return { now, recs, p: buildProfile(recs, now) };
};
const dayPct = (recs: MinuteRec[], day: number) => totals(recs.filter((r) => r.t >= day && r.t < addDays(day, 1))).goodPct as number;

test('the sample profile spans four weeks, is deterministic and clean', () => {
  const { now, recs, p } = sample();
  assert.deepEqual(recs, generateProfileSample(now));
  assert.equal(new Set(recs.map((r) => startOfDay(r.t))).size, PROFILE_DAYS);
  assert.equal(p.weeks.length, 4);
  assert.equal(p.since, addDays(startOfDay(now), -(PROFILE_DAYS - 1)));
  assert.equal(p.daysTracked, PROFILE_DAYS);
  assert.ok(SAMPLE_PERSON.name.length > 0 && SAMPLE_PERSON.role.length > 0);
  assert.ok(Math.max(...recs.map((r) => r.t)) <= now);
});

test('the arc: week 1 poor, weeks 3 and 4 clearly better, one bad day in between', () => {
  const { now, recs, p } = sample();
  const [w1, w2, w3, w4] = p.weeks.map((w) => w.goodPct as number);
  assert.ok(w1 < 65, `week 1 ${w1}`);
  assert.ok(w3 >= w1 + 10 && w4 >= w3 + 5, `${w1} ${w2} ${w3} ${w4}`);
  const days = Array.from({ length: PROFILE_DAYS }, (_, i) => addDays(startOfDay(now), i - (PROFILE_DAYS - 1)));
  const worstLater = days.slice(14).filter((d) => ![0, 6].includes(new Date(d).getDay()) && d < startOfDay(now));
  const scores = worstLater.map((d) => dayPct(recs, d)).sort((a, b) => a - b);
  assert.ok(scores[0] <= scores[1] - 15, `one bad day stands out ${scores.slice(0, 3)}`);
  assert.ok(p.weeks.every((w) => w.top?.id === 'forward'));
});

test('summary matches Stats: this week is the 7 day range, and totals add up', () => {
  const { now, recs, p } = sample();
  const week = totals(selectRange(recs, '7d', now));
  assert.equal(p.thisWeekPct, week.goodPct);
  assert.equal(p.weeks[3].goodPct, week.goodPct);
  assert.equal(p.weeks[3].trackedS, week.trackedS);
  assert.equal(p.change, (week.goodPct as number) - (p.firstWeekPct as number));
  assert.ok(p.change! >= 15);
  assert.ok(Math.abs(p.hours - totals(recs).trackedS / 3600) < 1e-9);
  assert.equal(p.weeks.reduce((n, w) => n + w.trackedS, 0), totals(recs).trackedS);
});

test('records come from the same history', () => {
  const { now, recs, p } = sample();
  const rec = (id: string) => p.records.find((r) => r.id === id)!;
  const best = Math.max(...Array.from({ length: PROFILE_DAYS }, (_, i) => dayPct(recs, addDays(startOfDay(now), i - 27))));
  assert.equal(rec('best-day').value, `${best}%`);
  assert.ok(Number.parseInt(rec('roughest-day').value) < best - 25);
  const breaks = Math.max(...Array.from({ length: PROFILE_DAYS }, (_, i) => {
    const d = addDays(startOfDay(now), i - 27);
    return totals(recs.filter((r) => r.t >= d && r.t < addDays(d, 1))).breaks;
  }));
  assert.equal(rec('most-breaks').value, String(breaks));
  for (const id of ['best-week', 'good-run', 'best-blink', 'most-20', 'longest-sit']) assert.ok(rec(id), id);
  assert.equal(rec('best-week').value, `${Math.max(...p.weeks.map((w) => w.goodPct as number))}%`);
});

test('the best good-posture run is a real unbroken run of good minutes', () => {
  const day = new Date(2026, 2, 2);
  const recs = [
    ...run(at(9, 30, day), 20, (_, t) => minute(t)),
    ...run(at(9, 50, day), 1, (_, t) => minute(t, { forward: 40 })),
    ...run(at(9, 51, day), 45, (_, t) => minute(t)),
    ...run(at(10, 40, day), 30, (_, t) => minute(t)),
  ];
  const days = [1, 2].flatMap((i) => run(at(9, 0, new Date(2026, 2, 2 + i)), 200, (_, t) => minute(t, { forward: 30 })));
  const p = buildProfile([...recs, ...days], at(17, 0, new Date(2026, 2, 4)));
  assert.equal(p.records.find((r) => r.id === 'good-run')!.value, '45 min');
});

test('main issue: forward head falls week by week', () => {
  const { p } = sample();
  const m = p.mainIssue!;
  assert.equal(m.id, 'forward');
  assert.equal(m.weeks.length, 4);
  const v = m.weeks.map((w) => w.minPerHour);
  assert.ok(v[0] > v[1] && v[1] > v[2] && v[2] > v[3], v.join(' '));
  assert.match(m.summary, /Forward head took .* week 1 .* week 4, down \d+%/);
});

test('milestones are derived from the history and ordered by date', () => {
  const { now, recs, p } = sample();
  const ids = p.milestones.map((m) => m.id);
  for (const id of ['first', 'first-80', 'steady', 'halved', 'advice']) assert.ok(ids.includes(id), id);
  assert.deepEqual([...p.milestones].sort((a, b) => a.t - b.t), p.milestones);
  const m = (id: string) => p.milestones.find((x) => x.id === id)!;
  assert.equal(m('first').t, p.since);
  const first80 = m('first-80').t;
  assert.ok(dayPct(recs, first80) >= 80);
  for (let d = p.since!; d < first80; d = addDays(d, 1)) {
    const day = recs.filter((r) => r.t >= d && r.t < addDays(d, 1));
    if (totals(day).assessedS >= 7200) assert.ok(totals(day).goodPct! < 80, 'no earlier 80% day');
  }
  const end = m('steady').t;
  for (let i = 0; i < 5; i++) assert.ok(dayPct(recs, addDays(end, -i)) >= 70);
  assert.ok(m('halved').title.startsWith('Forward head'));
  assert.ok(m('halved').t > m('first').t && m('halved').t <= now);
});

test('a day below 70% resets the streak and no streak means no milestone', () => {
  const day = (i: number, bad: number) => run(at(9, 0, new Date(2026, 2, 1 + i)), 240, (_, t) => minute(t, { forward: bad }, { blinks: 15, observed: 60 }));
  const mk = (bads: number[]) => bads.flatMap((b, i) => day(i, b));
  const now = at(17, 0, new Date(2026, 2, 9));
  assert.equal(buildProfile(mk([10, 10, 10, 10, 30, 10, 10, 10]), now).milestones.some((m) => m.id === 'steady'), false);
  assert.equal(buildProfile(mk([10, 10, 10, 10, 10]), now).milestones.some((m) => m.id === 'steady'), true);
});

test('advice compares the 7 days up to the first recommendation with the days after it', () => {
  const { now, recs, p } = sample();
  const fwd = p.advice.find((a) => a.id === 'forward')!;
  assert.equal(fwd.verdict, 'better');
  assert.ok(fwd.after! < fwd.before * 0.85);
  const win = recs.filter((r) => r.t >= addDays(fwd.date, -6) && r.t < addDays(fwd.date, 1));
  assert.ok(buildReport(win, '7d', addDays(fwd.date, 1) - 1).issues.some((f) => f.id === 'forward'), 'the report did recommend it that day');
  for (let d = addDays(p.since!, 6); d < fwd.date; d = addDays(d, 1)) {
    const w = recs.filter((r) => r.t >= addDays(d, -6) && r.t < addDays(d, 1));
    assert.ok(!buildReport(w, '7d', addDays(d, 1) - 1).issues.some((f) => f.id === 'forward'), 'not recommended earlier');
  }
  const t = totals(win);
  assert.ok(Math.abs(fwd.before - t.byCause.forward / 60 / (t.trackedS / 3600)) < 1e-9);
  assert.match(fwd.text, /association, not proof/);
  assert.doesNotMatch(fwd.text, /\b(because|caused by|thanks to)\b/i);
  assert.ok(p.advice.every((a) => /association|too early/.test(a.text)));
  assert.ok(now > fwd.date);
});

test('advice that did not help is reported as such', () => {
  const week = (start: number, forward: number) => Array.from({ length: 7 }, (_, i) => run(at(9, 0, new Date(2026, 2, start + i)), 300, (_, t) => minute(t, { forward }, { blinks: 15, observed: 60 }))).flat();
  const now = at(17, 0, new Date(2026, 2, 14));
  const flat = buildProfile([...week(1, 25), ...week(8, 25)], now);
  assert.equal(flat.advice.find((a) => a.id === 'forward')!.verdict, 'same');
  const worse = buildProfile([...week(1, 25), ...week(8, 40)], now);
  assert.equal(worse.advice.find((a) => a.id === 'forward')!.verdict, 'worse');
});

test('advice is too early to judge with fewer than 3 days after it', () => {
  const recs = Array.from({ length: 8 }, (_, i) => run(at(9, 0, new Date(2026, 2, 1 + i)), 300, (_, t) => minute(t, { forward: 25 }, { blinks: 15, observed: 60 }))).flat();
  const p = buildProfile(recs, at(17, 0, new Date(2026, 2, 8)));
  assert.equal(p.advice.find((a) => a.id === 'forward')!.verdict, 'early');
});

test('week table covers every day and is ordered oldest first', () => {
  const { p } = sample();
  assert.deepEqual(p.weeks.map((w) => w.n), [1, 2, 3, 4]);
  assert.equal(p.weeks.filter((w) => w.latest).length, 1);
  assert.ok(p.weeks[3].latest);
  assert.ok(p.weeks.every((w) => w.days === 7));
  assert.ok(p.weeks.every((w, i) => i === 0 || w.from === addDays(p.weeks[i - 1].from, 7)));
});

test('sparse real data gives an empty profile that still reports what it has', () => {
  const recs = [...run(at(9, 0), 120, (_, t) => minute(t, { slouch: 5 })), ...run(at(9, 0, new Date(2026, 2, 4)), 120, (_, t) => minute(t))];
  const p = buildProfile(recs, at(12, 0));
  assert.equal(p.enough, false);
  assert.equal(p.daysTracked, 2);
  assert.ok(p.daysTracked < MIN_DAYS);
  assert.deepEqual([p.records, p.milestones, p.advice], [[], [], []]);
  assert.equal(p.since, startOfDay(at(9, 0, new Date(2026, 2, 4))));
  assert.equal(buildProfile([], at(12, 0)).enough, false);
  assert.equal(buildProfile([], at(12, 0)).since, null);
});

test('a real profile with three days is shown, one week has no change figure', () => {
  const recs = [3, 4, 5].flatMap((d) => run(at(9, 0, new Date(2026, 2, d)), 240, (_, t) => minute(t, { forward: 12 }, { blinks: 14, observed: 60, breaks: 0 })));
  const p = buildProfile(recs, at(14, 0));
  assert.equal(p.enough, true);
  assert.equal(p.weeks.length, 1);
  assert.equal(p.change, null);
  assert.equal(p.thisWeekPct, 80);
  assert.deepEqual(p.advice, []);
  assert.equal(p.mainIssue!.id, 'forward');
});

test('the real store is not read or written by the sample profile', async () => {
  const backend = memoryBackend();
  const store = new HistoryStore(backend);
  const real = run(at(13, 0), 30, (_, t) => minute(t, { slouch: 12 }, { blinks: 14, observed: 60 }));
  await store.addMany(real, NOW);
  const before = JSON.stringify((await backend.load()).sort((a, b) => a.t - b.t));
  const realProfile = buildProfile(store.all(), NOW);
  assert.equal(realProfile.enough, false);
  const mode = new SampleMode(store);
  await mode.enter(NOW);
  const sp = buildProfile(mode.store.all(), mode.now(NOW));
  assert.equal(sp.enough, true);
  assert.equal(sp.daysTracked, PROFILE_DAYS);
  assert.ok(mode.store.all().length > 2500 * 3);
  assert.equal(JSON.stringify((await backend.load()).sort((a, b) => a.t - b.t)), before);
  assert.equal(store.all().length, 30);
  assert.equal(buildProfile(store.all(), NOW).daysTracked, 1);
  mode.exit();
  assert.equal(buildProfile(mode.store.all(), NOW).enough, false);
});

test('the sample profile data is the same history the other views use', async () => {
  const mode = new SampleMode(new HistoryStore(memoryBackend()));
  await mode.enter(NOW);
  const all = mode.store.all();
  const now = mode.now(NOW);
  const p = buildProfile(all, now);
  assert.equal(p.thisWeekPct, totals(selectRange(all, '7d', now)).goodPct);
  const rep = buildReport(all, '7d', now);
  assert.equal(rep.issues[0].id, p.mainIssue!.id);
  assert.ok(all.every((r) => r.good + badSeconds(r) + r.unknown + r.away <= 60.0001));
});

// progress chart data
import { buildProgress, mondayTicks, rolling } from '../src/core/progress.ts';

test('rolling average uses the tracked days in the trailing 7 and skips gaps', () => {
  assert.deepEqual(rolling([10, 20, 30]), [10, 15, 20]);
  assert.deepEqual(rolling([10, null, 30]), [10, 10, 20]);
  const long = [...Array(7).fill(0), 70];
  assert.equal(rolling(long)[7], 10, 'the window drops the 8th day back');
  assert.deepEqual(rolling([null, null]), [null, null]);
});

test('progress: one dot per tracked day, line gaps on untracked days, rolling average follows', () => {
  const day = (back: number) => at(9, 0, new Date(2026, 2, 5 - back));
  const recs = [0, 1, 2, 4, 5].flatMap((b) => run(day(b), 240, (_, t) => minute(t, { forward: b === 4 ? 30 : 6 })));
  recs.push(...run(day(3), 10, (_, t) => minute(t)));
  const now = at(14, 0);
  const p = buildProfile(recs, now);
  const g = p.progress!;
  assert.equal(g.n, 6);
  assert.equal(g.days.length, 5, 'the 10 minute day is not a tracked day');
  assert.deepEqual(g.days.map((d) => d.i), [0, 1, 3, 4, 5]);
  assert.equal(g.avg[2], g.avg[1], 'the untracked day carries the average, not a dot');
  assert.equal(g.avg.length, 6);
  const dayOne = g.days[1];
  assert.equal(dayOne.goodPct, 50);
  assert.equal(g.avg[1], (g.days[0].goodPct + dayOne.goodPct) / 2);
  assert.equal(g.worst!.goodPct, 50);
  assert.equal(g.best!.goodPct, 90);
});

test('progress: Monday ticks and thinning', () => {
  const from = new Date(2026, 1, 6).getTime();
  const all = mondayTicks(from, 28);
  assert.deepEqual(all.map((m) => new Date(m.t).getDate()), [9, 16, 23, 2]);
  assert.deepEqual(all.map((m) => m.i), [3, 10, 17, 24]);
  assert.ok(all.every((m) => new Date(m.t).getDay() === 1));
  assert.deepEqual(mondayTicks(from, 28, 2).map((m) => m.i), [3, 17]);
});

test('progress: milestones, advice and weeks sit on the right days for the sample', () => {
  const { now, p } = sample();
  const g = p.progress!;
  assert.equal(g.n, PROFILE_DAYS);
  assert.equal(g.days.length, PROFILE_DAYS);
  const first = g.milestones.find((m) => m.id === 'first')!;
  assert.equal(first.i, 0);
  for (const m of p.milestones) {
    const at = g.milestones.find((x) => x.id === m.id)!;
    assert.equal(addDays(g.from, at.i), startOfDay(m.t), m.id);
  }
  assert.equal(g.milestones.length, p.milestones.length);
  const adv = g.advice.find((a) => a.id === 'forward')!;
  assert.equal(adv.short, 'sit back and tuck chin');
  assert.equal(addDays(g.from, adv.i), startOfDay(p.advice.find((a) => a.id === 'forward')!.date));
  assert.deepEqual(g.weeks.map((w) => [w.i0, w.i1]), [[0, 6], [7, 13], [14, 20], [21, 27]]);
  assert.equal(addDays(g.from, g.n - 1), startOfDay(now));
  assert.equal(g.issue!.id, 'forward');
  assert.ok(g.issueAvg[27]! < g.issueAvg[6]!, 'forward head falls');
  assert.ok(g.avg[27]! > g.avg[6]! + 10, 'rolling average rises');
  assert.equal(g.dips.length >= 1, true);
  assert.ok(g.dips.every((d) => d.t >= p.weeks[1].from));
});

test('progress: absent below 3 tracked days', () => {
  const recs = [...run(at(9, 0), 120, (_, t) => minute(t)), ...run(at(9, 0, new Date(2026, 2, 4)), 120, (_, t) => minute(t))];
  assert.equal(buildProfile(recs, at(12, 0)).progress, null);
});

test('sitting advice uses hours and minutes, not decimal minutes', () => {
  const day = (back: number) => at(9, 0, new Date(2026, 2, 5 - back));
  const recs = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((b) => run(day(b), 159, (_, t) => minute(t)));
  const p = buildProfile(recs, at(14, 0));
  const s = p.advice.find((a) => a.id === 'sitting');
  assert.ok(s, 'sitting advice present');
  assert.match(s!.text, /2 h 39 min/);
  assert.doesNotMatch(s!.text, /\d\.\d min/);
});
