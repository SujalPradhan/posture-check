import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryStore, type Backend } from '../src/core/history-store.ts';
import type { Acct } from '../src/core/history.ts';
import { breakdown, eyeSummary, hourWindow, longestStreak, rangeBounds, selectRange, streaks, totals, trend, worstWindow } from '../src/core/insights.ts';
import { legacyToMinutes, mergeMinute, minuteFromAcct, MINUTE_MS, sanitizeMinute, type MinuteRec } from '../src/core/minutes.ts';
import { CSV_HEADER, toCsv, toJson } from '../src/core/export.ts';
import { buildReport, DISCLAIMER, reportText, RULES } from '../src/core/report.ts';
import { defaultSettings } from '../src/core/settings.ts';
import { upright } from './fixtures.ts';
import { calibratedEngine, run as runEngine } from './helpers.ts';
import { afternoonSession, at, cleanRun, minute, run } from './synthetic.ts';

/** Clean time in 40 minute sittings with short breaks, so no sitting rule applies. */
const cleanBreaks = (start: number, minutes: number): MinuteRec[] =>
  Array.from({ length: Math.ceil(minutes / 40) }, (_, i) => cleanRun(start + i * 43 * MINUTE_MS, Math.min(40, minutes - i * 40))).flat();

const a0: Acct = { dtMs: 0, kind: 'good', blinks: 0, incomplete: 0, observedMs: 0, breaks: 0, touches: 0, twentyDone: 0, twentySkipped: 0 };

function memoryBackend(): Backend & { rows: Map<number, MinuteRec>; fail: boolean } {
  const rows = new Map<number, MinuteRec>();
  const b = {
    rows,
    fail: false,
    async load() {
      return [...rows.values()].map((r) => structuredClone(r));
    },
    async merge(recs: MinuteRec[]) {
      if (b.fail) throw new Error('disk full');
      for (const r of recs) rows.set(r.t, rows.has(r.t) ? mergeMinute(rows.get(r.t)!, r) : structuredClone(r));
    },
    async prune(before: number) {
      for (const k of [...rows.keys()]) if (k < before) rows.delete(k);
    },
    async clear() {
      rows.clear();
    },
  };
  return b;
}

// aggregation

test('minute record: each accounting kind lands in its own field', () => {
  const t = at(10, 7) + 12_345;
  assert.equal(minuteFromAcct(t, { ...a0, dtMs: 4000, kind: 'good' }).good, 4);
  assert.deepEqual(minuteFromAcct(t, { ...a0, dtMs: 2500, kind: 'issue', issue: 'forward' }).issue, { forward: 2.5 });
  assert.equal(minuteFromAcct(t, { ...a0, dtMs: 3000, kind: 'unknown' }).unknown, 3);
  assert.equal(minuteFromAcct(t, { ...a0, dtMs: 1000, kind: 'away' }).away, 1);
  const r = minuteFromAcct(t, { ...a0, dtMs: 1000, kind: 'good', blinks: 2, incomplete: 1, observedMs: 800, touches: 1, breaks: 1, twentyDone: 1, twentySkipped: 1 });
  assert.equal(r.t, at(10, 7));
  assert.deepEqual([r.blinks, r.incomplete, r.observed, r.touches, r.breaks, r.twentyDone, r.twentySkipped], [2, 1, 0.8, 1, 1, 1, 1]);
});

test('minute records add up per cause and keep other minutes apart', () => {
  const store = new HistoryStore(memoryBackend());
  const t = at(9, 30);
  store.addAcct(t, { ...a0, dtMs: 20_000, kind: 'issue', issue: 'slouch' });
  store.addAcct(t + 5000, { ...a0, dtMs: 10_000, kind: 'issue', issue: 'slouch' });
  store.addAcct(t + 9000, { ...a0, dtMs: 15_000, kind: 'good' });
  store.addAcct(t + 61_000, { ...a0, dtMs: 5000, kind: 'good' });
  const all = store.all().sort((a, b) => a.t - b.t);
  assert.equal(all.length, 2);
  assert.deepEqual([all[0].issue.slouch, all[0].good, all[1].good], [30, 15, 5]);
});

test('a record is sanitised and bad input is dropped', () => {
  assert.equal(sanitizeMinute(null), null);
  assert.equal(sanitizeMinute({ t: 'x' }), null);
  const r = sanitizeMinute({ t: at(9, 0) + 5, good: -4, issue: { forward: 3, bogus: 9, slouch: NaN }, blinks: 'many' })!;
  assert.deepEqual([r.t, r.good, r.issue, r.blinks], [at(9, 0), 0, { forward: 3 }, 0]);
});

// storage

test('store: saving twice and reloading never counts a minute twice', async () => {
  const be = memoryBackend();
  const a = new HistoryStore(be);
  a.add(minute(at(9, 0), { forward: 20 }));
  await a.flush();
  await a.flush();
  a.add(minute(at(9, 0), { forward: 10 }));
  await a.flush();
  assert.equal(be.rows.get(at(9, 0))!.issue.forward, 30);
  const b = new HistoryStore(be);
  await b.load(at(12));
  assert.equal(totals(b.all()).byCause.forward, 30);
  b.add(minute(at(9, 1), {}, { good: 60 }));
  await b.flush();
  await b.load(at(12));
  assert.equal(b.all().length, 2);
  assert.equal(totals(b.all()).byCause.forward, 30);
});

test('store: records saved by another tab are merged, not overwritten', async () => {
  const be = memoryBackend();
  const a = new HistoryStore(be);
  const b = new HistoryStore(be);
  a.add(minute(at(9, 0), { slouch: 10 }));
  b.add(minute(at(9, 0), { slouch: 5 }));
  await Promise.all([a.flush(), b.flush()]);
  assert.equal(be.rows.get(at(9, 0))!.issue.slouch, 15);
});

test('store: a failed save keeps the data and retries without losing or doubling it', async () => {
  const be = memoryBackend();
  const s = new HistoryStore(be);
  s.add(minute(at(9, 0), { lean: 12 }));
  be.fail = true;
  await s.flush();
  assert.equal(s.healthy, false);
  assert.equal(be.rows.size, 0);
  be.fail = false;
  s.add(minute(at(9, 0), { lean: 8 }));
  await s.flush();
  assert.equal(s.healthy, true);
  assert.equal(be.rows.get(at(9, 0))!.issue.lean, 20);
  assert.equal(totals(s.all()).byCause.lean, 20);
});

test('store: load keeps unsaved data and drops anything older than 90 days', async () => {
  const be = memoryBackend();
  const now = at(12);
  be.rows.set(now - 91 * 86_400_000, minute(now - 91 * 86_400_000));
  be.rows.set(now - 89 * 86_400_000, minute(now - 89 * 86_400_000));
  const s = new HistoryStore(be);
  s.add(minute(at(11, 0), { forward: 5 }));
  await s.load(now);
  assert.equal(s.all().length, 2);
  assert.equal(be.rows.size, 1);
  await s.flush();
  assert.equal(totals(s.all()).byCause.forward, 5);
});

test('store: clear removes everything', async () => {
  const be = memoryBackend();
  const s = new HistoryStore(be);
  s.add(minute(at(9, 0)));
  await s.flush();
  s.add(minute(at(9, 1)));
  await s.clear();
  await s.flush();
  assert.equal(be.rows.size, 0);
  assert.equal(s.all().length, 0);
});

test('migration: day records become minute records with the same totals', () => {
  const days = {
    '2026-03-05': {
      date: '2026-03-05', goodMs: 90_000, issueMs: 30_000, awayMs: 20_000, byCheck: { forward: 20_000, slouch: 10_000 },
      blinks: 24, incomplete: 3, observedMs: 120_000, breaks: 1, touches: 2, timeline: { 600: { g: 60_000, b: 0, a: 0 }, 601: { g: 30_000, b: 30_000, a: 20_000 } },
    },
  };
  const recs = legacyToMinutes(days as never);
  assert.equal(recs.length, 2);
  assert.equal(recs[0].t, at(10, 0));
  const t = totals(recs);
  assert.deepEqual([Math.round(t.goodS), Math.round(t.byCause.forward), Math.round(t.byCause.slouch), Math.round(t.awayS)], [90, 20, 10, 20]);
  assert.deepEqual([Math.round(t.blinks), t.breaks, Math.round(t.touches)], [24, 1, 2]);
  assert.equal(t.goodPct, 75);
  assert.deepEqual(legacyToMinutes({ junk: {} } as never), []);
});

// ranges

test('range selection: last hour, 4 hours, today and 7 days', () => {
  const now = at(15, 30);
  const day = (n: number) => new Date(2026, 2, 5 - n);
  const recs = [
    minute(at(14, 29)), minute(at(14, 30)), minute(at(15, 29)),
    minute(at(11, 29)), minute(at(11, 30)),
    minute(at(0, 0)),
    minute(at(23, 59, day(1))),
    minute(at(0, 0, day(6))),
    minute(at(23, 59, day(7))),
    minute(at(16, 0)),
  ];
  const n = (r: Parameters<typeof selectRange>[1]) => selectRange(recs, r, now).length;
  assert.equal(n('1h'), 2);
  assert.equal(n('4h'), 4);
  assert.equal(n('today'), 6);
  assert.equal(n('7d'), 8);
  const b = rangeBounds('7d', now);
  assert.equal(b.from, at(0, 0, day(6)));
  assert.equal(b.to, now);
});

test('trend: five-minute buckets for the day, daily buckets for 7 days', () => {
  const now = at(15, 32);
  const recs = [...run(at(14, 0), 10, (_, t) => minute(t)), ...run(at(14, 10), 5, (_, t) => minute(t, { forward: 45 })), minute(at(14, 15), {}, { away: 60, good: 0 })];
  const day = trend(recs, 'today', now);
  assert.equal(day.unit, 'five-minute');
  assert.ok(day.buckets.every((b) => b.t1 - b.t0 === 5 * MINUTE_MS));
  const get = (h: number, m: number) => day.buckets.find((b) => b.t0 === at(h, m))!;
  assert.equal(get(14, 0).pct, 100);
  assert.equal(get(14, 10).pct, 25);
  assert.equal(get(14, 15).pct, null);
  assert.equal(get(14, 15).awayS, 60);
  assert.ok(day.from <= at(13, 0) && day.to > now);
  const h4 = trend(recs, '4h', now);
  assert.equal(h4.buckets.length, 49);
  const week = trend([...recs, ...run(at(10, 0, new Date(2026, 2, 3)), 10, (_, t) => minute(t, { slouch: 60 }, { good: 0 }))], '7d', now);
  assert.equal(week.unit, 'day');
  assert.equal(week.buckets.length, 7);
  assert.equal(week.buckets[6].pct, 75);
  assert.equal(week.buckets[4].pct, 0);
  assert.equal(week.buckets[0].pct, null);
});

// breakdown

test('breakdown: shares, minutes and the worst time of day for each cause', () => {
  const recs = [
    ...run(at(10, 0), 30, (_, t) => minute(t, { slouch: 12 })),
    ...run(at(15, 0), 60, (_, t) => minute(t, { forward: 30 })),
    ...run(at(16, 0), 60, (_, t) => minute(t, { forward: 40 })),
  ];
  const b = breakdown(recs);
  assert.deepEqual(b.map((c) => c.id), ['forward', 'slouch']);
  assert.equal(b[0].minutes, 70);
  assert.equal(b[1].minutes, 6);
  assert.equal(Math.round(b[0].share + b[1].share), 100);
  assert.equal(Math.round(b[0].share), 92);
  assert.equal(b[0].worst, '3 to 5 pm');
  assert.equal(b[1].worst, '10 to 11 am');
  assert.deepEqual(breakdown(cleanRun(at(9), 30)), []);
});

test('worst window: label formats and tiny totals', () => {
  assert.equal(hourWindow(15, 17), '3 to 5 pm');
  assert.equal(hourWindow(11, 13), '11 am to 1 pm');
  assert.equal(hourWindow(23, 24), '11 pm to 12 am');
  assert.equal(hourWindow(0, 2), '12 to 2 am');
  assert.equal(worstWindow([minute(at(9, 0), { tilt: 20 })], ['tilt']), null);
  assert.equal(worstWindow(run(at(8, 0), 120, (_, t) => minute(t, { tilt: 20 })), ['tilt'])!.label, '8 to 10 am');
});

test('eye summary: average rate, time under 8 per minute, incomplete share, 20-20-20', () => {
  const recs = [
    ...run(at(9, 0), 10, (_, t) => minute(t, {}, { blinks: 4, observed: 60, incomplete: 1 })),
    ...run(at(9, 10), 10, (_, t) => minute(t, {}, { blinks: 16, observed: 60, twentyDone: t === at(9, 12) ? 1 : 0, twentySkipped: t === at(9, 15) ? 1 : 0 })),
  ];
  const e = eyeSummary(recs);
  assert.equal(e.avgRate, 10);
  assert.equal(e.underShare, 50);
  assert.equal(e.incompleteShare, 10 / 200 * 100);
  assert.deepEqual([e.twentyDone, e.twentySkipped], [1, 1]);
  assert.equal(eyeSummary([minute(at(9, 0), {}, { blinks: 3, observed: 20 })]).avgRate, null);
});

test('streaks: a gap of two minutes or more ends a sitting stretch', () => {
  const recs = [...cleanRun(at(9, 0), 50), ...cleanRun(at(9, 51), 20), ...cleanRun(at(10, 55), 80)];
  const s = streaks(recs);
  assert.deepEqual(s.map((x) => x.minutes), [71, 80]);
  assert.equal(longestStreak(recs)!.minutes, 80);
  const gap = [...cleanRun(at(9, 0), 10), ...cleanRun(at(9, 11), 10)];
  assert.deepEqual(streaks(gap).map((x) => x.minutes), [21]);
  assert.deepEqual(streaks([...cleanRun(at(9, 0), 10), ...cleanRun(at(9, 13), 10)]).map((x) => x.minutes), [10, 10]);
  assert.equal(longestStreak([]), null);
});

// advice rules

const now = at(18, 0);
const ids = (recs: MinuteRec[], range: 'today' | '7d' = 'today') => buildReport(recs, range, now).issues.map((f) => f.id);
const withCause = (cause: Partial<Record<string, number>>, bad = 30) => [...cleanRun(at(12, 0), 40), ...run(at(12, 43), bad, (_, t) => minute(t, cause as never, { blinks: 15, observed: 60 }))];

const CAUSE_CASES: [string, Partial<Record<string, number>>, string][] = [
  ['forward head', { forward: 40 }, 'forward'],
  ['head down', { pitch: 40 }, 'pitch'],
  ['slouch', { slouch: 40 }, 'slouch'],
  ['shoulders raised', { shrug: 40 }, 'shrug'],
  ['head tilt', { tilt: 40 }, 'asymmetry'],
  ['lean', { lean: 40 }, 'asymmetry'],
  ['shoulder tilt', { shoulderTilt: 40 }, 'asymmetry'],
  ['too close', { close: 40 }, 'close'],
];
for (const [name, cause, id] of CAUSE_CASES) {
  test(`advice: ${name} fires on its pattern, with the numbers`, () => {
    const r = buildReport(withCause(cause), 'today', now);
    assert.equal(r.enough, true);
    assert.deepEqual(r.issues.map((f) => f.id), [id]);
    assert.match(r.issues[0].evidence, /was 100% of your bad-posture time \(20 min of 20 min\)/);
    assert.match(r.issues[0].evidence, /mostly 12 to 1 pm|mostly 1 to 2 pm|mostly 12 to 2 pm/);
    assert.ok(r.issues[0].actions.length >= 2);
    assert.match(r.detail, /^Main finding:/);
    assert.match(r.headline, /good \d+% of the time today/);
  });
}

test('advice: no posture rule fires on clean data', () => {
  const r = buildReport(cleanBreaks(at(12, 0), 120), 'today', now);
  assert.equal(r.enough, true);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.patterns, []);
  assert.match(r.headline, /good 100% of the time today/);
  assert.match(r.detail, /Nothing stood out/);
});

test('advice: small or rare causes do not fire', () => {
  assert.deepEqual(ids([...cleanRun(at(12, 0), 40), ...run(at(12, 43), 2, (_, t) => minute(t, { forward: 60 }, { good: 0 }))]), []);
  const mixed = [...cleanBreaks(at(12, 0), 90), ...run(at(14, 30), 4, (_, t) => minute(t, { forward: 30, slouch: 8, close: 8, pitch: 8, tilt: 6 }))];
  assert.equal(ids(mixed).includes('forward'), false, 'good posture above 90% gives no posture advice');
});

test('advice: head tilt, lean and shoulder tilt are reported together with their parts', () => {
  const recs = [...cleanRun(at(12, 0), 30), ...run(at(12, 30), 20, (_, t) => minute(t, { tilt: 20, lean: 10, shoulderTilt: 5 }))];
  const f = buildReport(recs, 'today', now).issues[0];
  assert.equal(f.id, 'asymmetry');
  assert.match(f.evidence, /head tilt 7 min, lean 3 min, shoulder tilt 2 min/);
});

test('advice: low blink rate fires on its pattern and not on a normal rate', () => {
  const low = [...run(at(12, 0), 40, (_, t) => minute(t, {}, { blinks: 5, observed: 60, twentyDone: t === at(12, 20) ? 1 : 0, twentySkipped: t === at(12, 30) ? 1 : 0 }))];
  const r = buildReport(low, 'today', now);
  assert.deepEqual(r.issues.map((f) => f.id), ['blink']);
  assert.match(r.issues[0].evidence, /average blink rate was 5\.0 per minute/);
  assert.match(r.issues[0].evidence, /100% of the time was under 8 blinks per minute/);
  assert.match(r.issues[0].evidence, /done 1 time and missed 1/);
  assert.deepEqual(ids(cleanBreaks(at(12, 0), 40)), []);
  const short = run(at(12, 0), 40, (_, t) => minute(t, {}, { blinks: 5, observed: t < at(12, 3) ? 60 : 0 }));
  assert.deepEqual(ids(short), [], 'under 5 minutes watched is not enough');
  const dips = run(at(12, 0), 40, (i, t) => minute(t, {}, { blinks: i < 20 ? 4 : 30, observed: 60 }));
  assert.deepEqual(ids(dips), ['blink'], 'half the time under 8 per minute fires even with a fine average');
});

test('advice: long sitting fires after an hour without a break and not with breaks', () => {
  const long = cleanRun(at(9, 0), 75);
  const r = buildReport(long, 'today', now);
  assert.deepEqual(r.issues.map((f) => f.id), ['sitting']);
  assert.match(r.issues[0].evidence, /longest unbroken sitting stretch was 75 min, from 9:00 am to 10:15 am/);
  assert.match(r.issues[0].actions.join(' '), /2 minutes every 45 minutes/);
  const broken = [...cleanRun(at(9, 0), 40), ...cleanRun(at(9, 45), 40)];
  assert.deepEqual(ids(broken), []);
});

test('advice: posture that drops in the afternoon is called out with both percentages', () => {
  const recs = [...cleanRun(at(9, 0), 60), ...run(at(15, 0), 60, (_, t) => minute(t, { forward: 36 }))];
  const r = buildReport(recs, 'today', now);
  const p = r.patterns.find((x) => x.id === 'drop')!;
  assert.ok(p, 'pattern found');
  assert.match(p.title, /^Your posture drops after (10|11|12|1|2|3) (am|pm)$/);
  assert.match(p.evidence, /100% good before .* and 40% good after/);
  assert.equal(buildReport(cleanBreaks(at(9, 0), 120), 'today', now).patterns.length, 0);
  assert.equal(buildReport([...cleanRun(at(9, 0), 60), ...run(at(15, 0), 60, (_, t) => minute(t, { forward: 6 }))], 'today', now).patterns.some((x) => x.id === 'drop'), false);
});

test('advice: posture that slips in the last hour of a long sitting streak is called out', () => {
  const recs = [...cleanRun(at(9, 0), 60), ...run(at(10, 0), 60, (_, t) => minute(t, { slouch: 30 }))];
  const p = buildReport(recs, 'today', now).patterns.find((x) => x.id === 'late-streak')!;
  assert.ok(p);
  assert.match(p.evidence, /1 sitting stretch of 90 minutes or more, posture was 50% good in the last hour and 100% good before that/);
  const short = [...cleanRun(at(9, 0), 30), ...run(at(9, 30), 30, (_, t) => minute(t, { slouch: 30 }))];
  assert.equal(buildReport(short, 'today', now).patterns.some((x) => x.id === 'late-streak'), false);
  const even = run(at(9, 0), 120, (_, t) => minute(t, { slouch: 12 }));
  assert.equal(buildReport(even, 'today', now).patterns.some((x) => x.id === 'late-streak'), false);
});

test('advice: too little data gives the not-enough-data message and no advice', () => {
  const r = buildReport(run(at(12, 0), 15, (_, t) => minute(t, { forward: 50 })), 'today', now);
  assert.equal(r.enough, false);
  assert.equal(r.headline, 'Not enough data yet to give advice.');
  assert.match(r.detail, /Only 15 min tracked today/);
  assert.deepEqual([r.issues, r.patterns], [[], []]);
  assert.match(reportText(r), /not a medical diagnosis/);
  assert.equal(buildReport([], '7d', now).enough, false);
  const justEnough = buildReport(run(at(12, 0), RULES.minTrackedMin, (_, t) => minute(t, { forward: 50 })), 'today', now);
  assert.equal(justEnough.enough, true);
  const mostlyUnknown = buildReport(run(at(12, 0), 30, (_, t) => minute(t, {}, { good: 5, unknown: 55 })), 'today', now);
  assert.equal(mostlyUnknown.enough, false, 'mostly unassessable time is not enough');
});

test('report: at most three issues, ranked by how much time they affect, with the disclaimer', () => {
  const recs = afternoonSession(at(13, 0), 4);
  const r = buildReport(recs, 'today', at(17, 5));
  assert.equal(r.enough, true);
  assert.ok(r.issues.length >= 2 && r.issues.length <= 3);
  assert.equal(r.issues[0].id, 'forward');
  assert.match(r.issues[0].evidence, /^Forward head was \d+% of your bad-posture time \(\d+ min of \d+ min\), mostly [\d: ]+(am|pm)? ?to \d+ pm\.$/);
  assert.ok(r.patterns.some((p) => p.id === 'drop'));
  assert.equal(r.disclaimer, DISCLAIMER);
  const text = reportText(r);
  assert.match(text, /physiotherapist/);
  assert.match(text, /Chin tucks|chin tucks/);
  assert.match(text, /Numbers: Forward head was/);
  for (const f of r.issues) assert.match(f.evidence, /\d/);
});

test('report: the range decides which minutes count', () => {
  const recs = [...cleanRun(at(9, 0), 60), ...run(at(16, 0), 60, (_, t) => minute(t, { forward: 40 }))];
  const last = buildReport(recs, '1h', at(17, 0));
  const all = buildReport(recs, 'today', at(17, 0));
  assert.match(last.headline, /good 33% of the time the last hour/);
  assert.match(all.headline, /good 67% of the time today/);
});

// export

test('export: CSV has one row per minute with a fixed set of columns, JSON round trips', () => {
  const recs = [minute(at(9, 1), { forward: 12.5 }, { blinks: 3 }), minute(at(9, 0), { slouch: 5 }, { away: 10, good: 45, breaks: 1 })];
  const rows = toCsv(recs).trim().split('\n');
  assert.equal(rows.length, 3);
  assert.ok(rows.every((r) => r.split(',').length === CSV_HEADER.length));
  assert.ok(rows[1].startsWith(new Date(at(9, 0)).toISOString()));
  assert.match(rows[0], /issue_forward_s.*issue_shoulderTilt_s/);
  const j = JSON.parse(toJson(recs, new Date(0)));
  assert.equal(j.minutes.length, 2);
  assert.deepEqual(j.minutes.map((m: MinuteRec) => sanitizeMinute(m)), j.minutes);
});

// engine events behind the 20-20-20 counts

test('engine: a missed 20-20-20 prompt is counted once and a completed one is counted as done', () => {
  const { engine, t } = calibratedEngine(defaultSettings(), 7, 0);
  let skipped = 0, done = 0;
  const feed = (t0: number, seconds: number, fps: number, away = false) => {
    const r = runEngine(engine, t0, seconds, () => ({ ...upright(), yaw: away ? 35 : 0 }), fps, 9);
    return r;
  };
  let clock = t;
  const spans: [number, number, boolean][] = [[21 * 60, 1, false], [8 * 60, 1, false]];
  for (const [secs, fps, away] of spans) {
    const r = feed(clock, secs, fps, away);
    clock = r.t;
    skipped += r.events.filter((e) => e.type === 'twentySkipped').length;
    done += r.events.filter((e) => e.type === 'twentyDone').length;
  }
  assert.equal(skipped, 1);
  assert.equal(done, 0);
  const r = feed(clock, 30, 5, true);
  assert.equal(r.events.filter((e) => e.type === 'twentyDone').length, 1);
});
