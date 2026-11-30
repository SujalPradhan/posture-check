import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../src/core/settings.ts';
import { frame, upright } from './fixtures.ts';
import { calibratedEngine, nudges, run } from './helpers.ts';

const MIN = 60_000;

test('blinks flow through the engine and low blink rate raises one nudge', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 150, (ms) => ({ ...upright(), blink: ms % 10_000 < 200 ? 0.9 : 0.08 }));
  assert.ok(r.snap.eyes.rate !== null && r.snap.eyes.rate < 8);
  assert.equal(nudges(r.events, 'lowBlink').length, 1);
  assert.equal(r.snap.eyes.lowRate, true);
});

test('staring raises a nudge once and a blink re-arms it', () => {
  const { engine, t } = calibratedEngine();
  const a = run(engine, t, 20, () => upright());
  assert.equal(nudges(a.events, 'stare').length, 1);
  const b = run(engine, a.t, 14, (ms) => ({ ...upright(), blink: ms > 500 && ms < 700 ? 0.9 : 0.08 }));
  assert.equal(nudges(b.events, 'stare').length, 1);
});

test('20-20-20 through the engine: prompt, verified look-away, completion', () => {
  const { engine, t } = calibratedEngine();
  const wait = run(engine, t, 20 * 60 + 5, (ms) => ({ ...upright(), blink: ms % 4000 < 200 ? 0.9 : 0.08 }), 1);
  assert.equal(nudges(wait.events, 'twenty').length, 1);
  assert.equal(wait.snap.timers.twentyPhase, 'due');
  const stare = run(engine, wait.t, 10, () => upright());
  assert.equal(stare.snap.timers.twentyLookMs, 0);
  const away = run(engine, stare.t, 12, () => ({ ...upright(), yaw: 35 }));
  assert.ok(away.snap.timers.twentyLookMs > 9000 && away.snap.timers.twentyLookMs < 13000);
  const back = run(engine, away.t, 5, () => upright());
  assert.equal(back.snap.timers.twentyLookMs, away.snap.timers.twentyLookMs);
  const done = run(engine, back.t, 12, () => ({ ...upright(), yaw: -35 }));
  assert.equal(done.snap.timers.twentyDone, 1);
  assert.equal(done.snap.timers.twentyPhase, 'waiting');
  assert.ok(done.snap.timers.nextTwentyMs > 19 * MIN);
});

test('20-20-20 accepts closed eyes as a look-away', () => {
  const { engine, t } = calibratedEngine();
  run(engine, t, 20 * 60 + 5, (ms) => ({ ...upright(), blink: ms % 4000 < 200 ? 0.9 : 0.08 }), 1);
  const r = run(engine, t + 20 * 60_000 + 6000, 30, () => ({ ...upright(), blink: 0.95 }));
  assert.equal(r.snap.timers.twentyDone, 1);
});

test('breaks through the engine reset sitting time and the 20-20-20 cycle', () => {
  const { engine, t } = calibratedEngine();
  const a = run(engine, t, 10 * 60, () => upright(), 1);
  assert.ok(a.snap.timers.sittingMs > 9.9 * MIN);
  const gone = run(engine, a.t, 150, () => [upright(), { noFace: true, noPose: true }], 1);
  assert.equal(gone.snap.timers.breaks, 1);
  assert.equal(gone.snap.acct.kind, 'away');
  assert.equal(gone.events.filter((e) => e.type === 'break').length, 1);
  assert.equal(gone.events.map((e) => e).length > 0, true);
  const back = run(engine, gone.t, 10, () => upright(), 1);
  assert.ok(back.snap.timers.sittingMs < 12_000);
  assert.ok(back.snap.timers.nextTwentyMs > 19 * MIN);
});

test('break reminder nudge uses the configured interval', () => {
  const s = { ...defaultSettings(), breakEveryMin: 10 };
  const { engine, t } = calibratedEngine(s);
  const r = run(engine, t, 11 * 60, () => upright(), 1);
  assert.equal(nudges(r.events, 'break').length, 1);
});

test('stillness nudge after a long time without moving', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 21 * 60, () => upright(), 1);
  assert.equal(nudges(r.events, 'still').length, 1);
});

test('face touch through the engine', () => {
  const { engine, t } = calibratedEngine();
  const hand = Array.from({ length: 21 }, (_, i) => ({ x: 0.5 + (i % 5) * 0.005, y: 0.45 + Math.floor(i / 5) * 0.005 }));
  let n = 0;
  let snap;
  for (let i = 1; i <= 6; i++) {
    snap = engine.step(frame(t + i * 600, upright(), { hands: i >= 2 && i <= 4 ? [hand] : [] }));
    n += snap.events.filter((e) => e.type === 'touch').length;
  }
  assert.equal(n, 1);
  assert.equal(snap!.timers.touchesTotal, 1);
  assert.equal(snap!.timers.touchesPerHour, 1);
});

test('spot check mode only tracks posture and sitting', () => {
  const s = { ...defaultSettings(), mode: 'spot' as const };
  const { engine, t } = calibratedEngine(s);
  const r = run(engine, t, 30, () => ({ ...upright(), roll: 20 }));
  assert.equal(r.snap.status.kind, 'issue');
  assert.equal(r.snap.eyes.enabled, false);
  assert.equal(r.snap.eyes.rate, null);
});

test('accounting does not count long gaps between frames', () => {
  const { engine, t } = calibratedEngine();
  engine.step(frame(t + 200, upright()));
  const s = engine.step(frame(t + 15 * MIN, upright()));
  assert.ok(s.acct.dtMs <= 2000);
});

test('recalibrating clears alerts and judges against the new baseline', () => {
  const { engine, t } = calibratedEngine();
  const bad = run(engine, t, 8, () => ({ ...upright(), roll: 16 }));
  assert.equal(bad.snap.status.kind, 'issue');
  engine.startCalibration(bad.t + 200);
  const during = engine.step(frame(bad.t + 400, { ...upright(), roll: 16 }));
  assert.equal(during.status.kind, 'calibrate');
  assert.equal(during.acct.dtMs, 0);
  const after = run(engine, bad.t + 400, 10.5, () => ({ ...upright(), roll: 16 }));
  assert.equal(after.snap.calibration.state, 'ready');
  const ok = run(engine, after.t, 8, () => ({ ...upright(), roll: 16 }));
  assert.equal(ok.snap.status.kind, 'good');
});
