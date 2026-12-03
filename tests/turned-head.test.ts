import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '../src/core/engine.ts';
import { defaultSettings } from '../src/core/settings.ts';
import { isBaseline } from '../src/core/calibration.ts';
import { closer, frames, jitter, rng, upright, type Person } from './fixtures.ts';
import { check, nudges, run } from './helpers.ts';

const YAW = 35;
const cosYaw = Math.cos((YAW * Math.PI) / 180);

/** Sitting with the head turned toward a second screen: the image interpupil distance shrinks with cos(yaw). */
const turned = (p: Person = upright()): Person => ({ ...p, yaw: YAW, ipd: p.ipd * cosYaw });

function turnedEngine() {
  const engine = new Engine(defaultSettings());
  engine.startCalibration(0);
  const r = rng(7);
  let t = 0;
  for (const f of frames(0, 10.2, 5, () => jitter(turned(), r))) {
    engine.step(f);
    t = f.t;
  }
  assert.equal(engine.snapshot?.calibration.state, 'ready');
  return { engine, t };
}

test('a turned baseline stores a frontal-equivalent interpupil distance', () => {
  const { engine } = turnedEngine();
  assert.equal(engine.baseline!.v, 2);
  assert.ok(Math.abs(engine.baseline!.f.ipd - 0.09) < 0.002);
  assert.ok(Math.abs(engine.baseline!.f.yaw! - YAW) < 1);
});

test('sitting upright and turned stays good with no posture alerts', () => {
  const { engine, t } = turnedEngine();
  const r = run(engine, t, 60, () => turned(), 5, 11);
  assert.equal(r.snap.status.kind, 'good');
  assert.equal(nudges(r.events, 'posture').length, 0);
});

test('slouching while turned raises a slouch alert', () => {
  const { engine, t } = turnedEngine();
  const r = run(engine, t, 8, () => turned({ ...upright(), earDrop: upright().earDrop + 0.12 }));
  assert.equal(check(r.snap, 'slouch').status, 'alert');
  assert.equal(nudges(r.events, 'posture').filter((e) => e.type === 'nudge' && e.check === 'slouch').length, 1);
});

test('facing the camera after a turned calibration raises no close or forward alert', () => {
  const { engine, t } = turnedEngine();
  const r = run(engine, t, 60, () => upright(), 5, 12);
  assert.notEqual(check(r.snap, 'close').status, 'alert');
  assert.notEqual(check(r.snap, 'forward').status, 'alert');
  assert.ok(Math.abs(check(r.snap, 'close').value!) < 0.05);
  assert.ok(Math.abs(check(r.snap, 'forward').value!) < 0.05);
  assert.equal(nudges(r.events, 'posture').length, 0);
});

test('leaning toward the screen while turned still raises a close alert', () => {
  const { engine, t } = turnedEngine();
  const r = run(engine, t, 8, () => turned(closer(upright(), 1.35)));
  assert.equal(check(r.snap, 'close').status, 'alert');
});

test('leaning toward the camera after a turned calibration is still caught', () => {
  const { engine, t } = turnedEngine();
  const r = run(engine, t, 8, () => closer(upright(), 1.35));
  assert.equal(check(r.snap, 'close').status, 'alert');
});

test('20-20-20 does not count the calibrated turned direction as looking away', () => {
  const { engine, t } = turnedEngine();
  const blink = (ms: number) => (ms % 4000 < 200 ? 0.9 : 0.08);
  const wait = run(engine, t, 20 * 60 + 5, (ms) => ({ ...turned(), blink: blink(ms) }), 1);
  assert.equal(wait.snap.timers.twentyPhase, 'due');
  const sit = run(engine, wait.t, 30, (ms) => ({ ...turned(), blink: blink(ms) }));
  assert.equal(sit.snap.timers.twentyLookMs, 0);
  assert.equal(sit.snap.timers.twentyDone, 0);
  const away = run(engine, sit.t, 25, (ms) => ({ ...upright(), blink: blink(ms) }));
  assert.equal(away.snap.timers.twentyDone, 1);
});

test('baselines saved before the yaw correction are kept only when they were taken facing the camera', () => {
  const { engine } = turnedEngine();
  const b = engine.baseline!;
  assert.equal(isBaseline(b), true);
  assert.equal(isBaseline({ ...b, v: 1 }), false);
  assert.equal(isBaseline({ ...b, v: 1, f: { ...b.f, yaw: 3 } }), true);
  assert.equal(isBaseline({ ...b, v: 1, f: { ...b.f, yaw: null } }), true);
  assert.equal(isBaseline({ ...b, v: 3 }), false);
});
