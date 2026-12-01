import test from 'node:test';
import assert from 'node:assert/strict';
import { generateSample, sampleNow } from '../src/core/sample.ts';
import { badSeconds, sanitizeMinute, type MinuteRec } from '../src/core/minutes.ts';
import { eyeSummary, selectRange, startOfDay, totals, type RangeId } from '../src/core/insights.ts';
import { buildReport, reportText } from '../src/core/report.ts';

const THU = (h: number, m = 0) => new Date(2026, 2, 5, h, m).getTime();
const week = (h = 17, m = 0) => {
  const now = sampleNow(THU(h, m));
  return { now, recs: generateSample(now) };
};
const dayOf = (recs: MinuteRec[], now: number, back: number) => {
  const d = new Date(startOfDay(now));
  d.setDate(d.getDate() - back);
  const a = d.getTime();
  return { start: a, recs: recs.filter((r) => r.t >= a && r.t < a + 86_400_000), weekend: [0, 6].includes(d.getDay()) };
};
const minuteOfDay = (r: MinuteRec) => new Date(r.t).getHours() * 60 + new Date(r.t).getMinutes();
const pct = (recs: MinuteRec[]) => totals(recs).goodPct as number;

test('the same inputs give the same week and a different seed gives another', () => {
  const now = THU(17);
  assert.deepEqual(generateSample(now), generateSample(now));
  assert.notDeepEqual(generateSample(now), generateSample(now, 99));
});

test('every record is a clean minute that fits in 60 seconds', () => {
  const { recs } = week();
  assert.ok(recs.length > 2500);
  const seen = new Set<number>();
  for (const r of recs) {
    assert.equal(r.t % 60_000, 0);
    assert.ok(!seen.has(r.t), 'one record per minute');
    seen.add(r.t);
    assert.deepEqual(sanitizeMinute(r), r);
    assert.ok(r.good + badSeconds(r) + r.unknown + r.away <= 60.0001, `minute fits ${r.t}`);
    assert.ok(Number.isInteger(r.good) && r.good >= 0);
  }
});

test('covers 7 days and nothing is later than now', () => {
  const { now, recs } = week(14, 30);
  assert.ok(recs.every((r) => r.t <= now));
  assert.equal(selectRange(recs, '7d', now).length, recs.length);
  const days = new Set(recs.map((r) => startOfDay(r.t)));
  assert.equal(days.size, 7);
  assert.equal(Math.max(...recs.map((r) => r.t)), now);
});

test('workdays run about 9:30 to 18:00 with lunch and short breaks', () => {
  const { now, recs } = week();
  let checked = 0;
  for (let back = 1; back <= 6; back++) {
    const d = dayOf(recs, now, back);
    if (d.weekend) continue;
    checked++;
    const first = Math.min(...d.recs.map(minuteOfDay));
    const last = Math.max(...d.recs.map(minuteOfDay));
    assert.ok(first >= 9 * 60 + 25 && first <= 9 * 60 + 45, `start ${first}`);
    assert.ok(last >= 17 * 60 + 45 && last <= 18 * 60 + 10, `end ${last}`);
    const lunch = d.recs.filter((r) => r.away && minuteOfDay(r) >= 12 * 60 + 40 && minuteOfDay(r) < 14 * 60 + 15).length;
    assert.ok(lunch >= 38 && lunch <= 60, `lunch ${lunch}`);
    assert.ok(d.recs.reduce((n, r) => n + r.breaks, 0) >= 1);
  }
  assert.ok(checked >= 4);
});

test('weekends are lighter than workdays', () => {
  const { now, recs } = week();
  const mins = (back: number) => dayOf(recs, now, back).recs.filter((r) => !r.away).length;
  const weekend = [1, 2, 3, 4, 5, 6].filter((b) => dayOf(recs, now, b).weekend).map(mins);
  const work = [1, 2, 3, 4, 5, 6].filter((b) => !dayOf(recs, now, b).weekend).map(mins);
  assert.equal(weekend.length, 2);
  assert.ok(Math.max(...weekend) < 0.75 * Math.min(...work), `${weekend} vs ${work}`);
});

test('forward head is good in the morning and worsens in the afternoon, with slouch late', () => {
  const { now, recs } = week();
  const work = recs.filter((r) => !r.away);
  const am = work.filter((r) => minuteOfDay(r) < 12 * 60);
  const pm = work.filter((r) => minuteOfDay(r) >= 15 * 60);
  assert.ok(pct(am) >= 85, `morning ${pct(am)}`);
  assert.ok(pct(pm) <= pct(am) - 20, `afternoon ${pct(pm)} vs ${pct(am)}`);
  const t = totals(recs);
  const top = Object.entries(t.byCause).sort((a, b) => b[1] - a[1]);
  assert.equal(top[0][0], 'forward');
  assert.ok(t.byCause.forward > 0.5 * t.badS);
  const slouchEarly = totals(am).byCause.slouch;
  assert.equal(slouchEarly, 0);
  assert.ok(t.byCause.slouch > 0 && t.byCause.shrug + t.byCause.lean > 0);
});

test('one day is clearly better and one clearly worse', () => {
  const { now, recs } = week();
  const scores = [0, 1, 2, 3, 4, 5, 6].map((b) => ({ b, ...dayOf(recs, now, b) })).filter((d) => !d.weekend).map((d) => pct(d.recs));
  const sorted = [...scores].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.ok(sorted[sorted.length - 1] >= median + 10, `best ${sorted} `);
  assert.ok(sorted[0] <= median - 10, `worst ${sorted}`);
  assert.ok(sorted[sorted.length - 1] - sorted[0] >= 30);
});

test('blink rate falls during long stretches and 20-20-20 is done and missed', () => {
  const { recs } = week();
  const rate = (rs: MinuteRec[]) => eyeSummary(rs).avgRate as number;
  const sorted = [...recs].sort((a, b) => a.t - b.t);
  const early: MinuteRec[] = [];
  const late: MinuteRec[] = [];
  let since = 0;
  for (const r of sorted) {
    if (r.away) {
      since = 0;
      continue;
    }
    if (since < 15) early.push(r);
    else if (since >= 60) late.push(r);
    since++;
  }
  assert.ok(late.length > 200);
  assert.ok(rate(early) - rate(late) >= 4, `early ${rate(early)} late ${rate(late)}`);
  const t = totals(recs);
  assert.ok(t.twentyDone >= 10 && t.twentySkipped >= 10, `${t.twentyDone} done ${t.twentySkipped} missed`);
  assert.ok(t.touches >= 30);
  assert.ok(t.breaks >= 8);
});

test('today holds data up to the current time', () => {
  const now = sampleNow(THU(14, 30));
  assert.equal(now, THU(14, 30));
  const recs = generateSample(now);
  const today = recs.filter((r) => r.t >= startOfDay(now));
  assert.equal(Math.max(...today.map((r) => r.t)), now);
  assert.ok(today.length > 150);
});

test('opened before the workday starts, today is a full day', () => {
  for (const [h, m] of [[0, 5], [7, 0], [9, 30], [10, 0]]) {
    const now = sampleNow(THU(h, m));
    assert.ok(now < startOfDay(THU(h, m)), `${h}:${m} uses the day before`);
    const recs = generateSample(now);
    const last = recs.filter((r) => r.t >= startOfDay(now));
    assert.ok(Math.max(...last.map((r) => r.t)) >= startOfDay(now) + 17 * 3_600_000 + 45 * 60_000);
    assert.equal(buildReport(recs, 'today', now).enough, true);
  }
});

test('opened in the evening, today is the full workday', () => {
  const now = sampleNow(THU(22));
  assert.ok(now > startOfDay(THU(22)) + 17 * 3_600_000);
  assert.ok(now <= THU(22));
});

test('in the middle of lunch the clock steps back so the last hour has data', () => {
  const now = sampleNow(THU(13, 30));
  assert.ok(now < THU(13, 30));
  assert.equal(buildReport(generateSample(now), '1h', now).enough, true);
});

test('every range gives a real report at many times of day, and the week has issues and patterns', () => {
  const ranges: RangeId[] = ['1h', '4h', 'today', '7d'];
  for (const [h, m] of [[6, 0], [10, 20], [11, 0], [12, 30], [13, 10], [13, 55], [14, 30], [15, 45], [17, 0], [18, 30], [23, 0]]) {
    const { now, recs } = week(h, m);
    for (const r of ranges) {
      const rep = buildReport(recs, r, now);
      assert.equal(rep.enough, true, `${h}:${m} ${r} ${rep.detail}`);
      assert.ok(rep.action.length > 10);
    }
    const w = buildReport(recs, '7d', now);
    assert.ok(w.issues.length >= 2, `${h}:${m} issues`);
    assert.equal(w.issues[0].id, 'forward');
    assert.ok(w.issues.some((i) => i.id === 'blink'), 'low blink rate is reported');
    assert.ok(w.patterns.length >= 1, `${h}:${m} patterns`);
    assert.equal(w.action, w.issues[0].first);
    assert.match(reportText(w), /Do this first:/);
  }
});

test('on a weekend the week still holds a full report', () => {
  const sat = new Date(2026, 2, 7, 15, 0).getTime();
  const now = sampleNow(sat);
  const recs = generateSample(now);
  for (const r of ['4h', 'today', '7d'] as RangeId[]) assert.equal(buildReport(recs, r, now).enough, true, r);
  assert.ok(buildReport(recs, '7d', now).issues.length >= 2);
});
