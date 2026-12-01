import test from 'node:test';
import assert from 'node:assert/strict';
import { SampleSession, SESSION_MS, STEP_MS, SESSION_GUIDE, guideAt, scriptedPose } from '../src/core/session.ts';
import { SessionStats, STRIP_CELLS } from '../src/core/session-stats.ts';
import { HistoryStore, memoryBackend } from '../src/core/history-store.ts';
import { defaultSettings } from '../src/core/settings.ts';
import { figurePoints } from '../src/core/figure.ts';
import { minute, run } from './synthetic.ts';

function playInto(stats: SessionStats, until = SESSION_MS, pcts: { at: number; pct: number | null }[] = []) {
  const s = new SampleSession(defaultSettings());
  for (let ms = 250; ms <= until; ms += 250) {
    const snaps = s.advanceTo(ms);
    snaps.forEach((sn, i) => stats.add(s.elapsed - (snaps.length - 1 - i) * STEP_MS, sn.acct, sn.timers.twentyPhase === 'looking'));
    pcts.push({ at: ms, pct: stats.pct });
  }
  return pcts;
}

test('session stats come from the session only and never touch stored history', async () => {
  const backend = memoryBackend();
  const store = new HistoryStore(backend);
  const now = new Date(2026, 2, 5, 15, 0).getTime();
  await store.addMany(run(now - 30 * 60_000, 30, (_, t) => minute(t, { forward: 20 }, { blinks: 14, observed: 60 })), now);
  const before = JSON.stringify(store.all().sort((a, b) => a.t - b.t));
  const rows = (await backend.load()).length;
  const stats = new SessionStats(SESSION_MS);
  playInto(stats);
  assert.ok(stats.good > 0 && stats.bad > 0);
  assert.equal(JSON.stringify(store.all().sort((a, b) => a.t - b.t)), before);
  assert.equal((await backend.load()).length, rows);
  assert.notEqual(stats.pct, 100 - Math.round((20 / 60) * 100));
});

test('good percent starts high and drops once issues happen, never mirrors real data', () => {
  const stats = new SessionStats(SESSION_MS);
  assert.equal(stats.pct, null);
  const pcts = playInto(stats);
  const at = (ms: number) => pcts.find((p) => p.at === ms)!.pct!;
  assert.equal(at(7_000), 100);
  assert.ok(at(22_000) < at(7_000), `${at(22_000)} after the head drifts forward`);
  assert.ok(at(36_000) < at(23_000), `${at(36_000)} after the slouch`);
  assert.ok(at(SESSION_MS) < 90 && at(SESSION_MS) > 30);
});

test('top fix is taken from the session causes', () => {
  const stats = new SessionStats(SESSION_MS);
  assert.equal(stats.topCause, null);
  playInto(stats, 20_000);
  assert.equal(stats.topCause, 'forward');
  playInto(stats);
  assert.ok(['forward', 'slouch'].includes(stats.topCause!));
  assert.ok(stats.byCause.forward! > 0 && stats.byCause.slouch! > 0);
});

test('the strip fills in good, issue and away as the session runs', () => {
  const stats = new SessionStats(SESSION_MS);
  assert.ok(stats.strip().every((c) => c === null));
  playInto(stats, 6_000);
  const early = stats.strip();
  assert.equal(early.length, STRIP_CELLS);
  assert.ok(early.slice(0, 2).every((c) => c === 'good'));
  assert.ok(early.slice(10).every((c) => c === null), 'later cells stay empty until reached');
  const full = new SessionStats(SESSION_MS);
  playInto(full);
  const all = full.strip();
  const kinds = new Set(all.filter(Boolean));
  assert.deepEqual([...kinds].sort(), ['away', 'good', 'issue']);
  const cell = (ms: number) => Math.floor((ms * STRIP_CELLS) / SESSION_MS);
  assert.equal(all[cell(20_000)], 'issue');
  assert.equal(all[cell(70_000)], 'away');
});

test('guide has 6 steps in order and the pose follows the script', () => {
  assert.equal(SESSION_GUIDE.length, 6);
  assert.deepEqual(SESSION_GUIDE.map((g) => g.at), [...SESSION_GUIDE.map((g) => g.at)].sort((a, b) => a - b));
  assert.equal(guideAt(0).index, 0);
  assert.equal(guideAt(10_000).title, 'head drifting forward');
  assert.match(guideAt(10_000).caption, /moved forward for 3 seconds/);
  assert.equal(guideAt(SESSION_MS).index, 5);
  assert.equal(guideAt(0).total, 6);
  assert.equal(scriptedPose(0).forward, 0);
  assert.equal(scriptedPose(15_000).forward, 1);
  assert.equal(scriptedPose(33_000).slouch, 1);
  assert.equal(scriptedPose(70_000).away, true);
});

test('stick figure geometry shows each posture', () => {
  const up = figurePoints({ forward: 0, slouch: 0, away: 0 });
  const fwd = figurePoints({ forward: 1, slouch: 0, away: 0 });
  const sl = figurePoints({ forward: 0, slouch: 1, away: 0 });
  const away = figurePoints({ forward: 0, slouch: 0, away: 1 });
  assert.ok(fwd.head.x - fwd.shoulder.x > up.head.x - up.shoulder.x + 10);
  assert.ok(sl.shoulder.x < up.shoulder.x - 5 && sl.head.y > up.head.y);
  assert.ok(away.gaze.y < up.gaze.y - 20);
});
