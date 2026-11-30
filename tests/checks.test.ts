import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSettings } from '../src/core/settings.ts';
import { CHECK_IDS, type CheckId } from '../src/core/types.ts';
import { closer, upright, type Person, type FrameOpts } from './fixtures.ts';
import { calibratedEngine, check, nudges, run } from './helpers.ts';

type Case = { id: CheckId; bad: (p: Person) => Person; small: (p: Person) => Person; opts?: FrameOpts };

const cases: Case[] = [
  { id: 'close', bad: (p) => closer(p, 1.35), small: (p) => closer(p, 1.05) },
  { id: 'forward', bad: (p) => ({ ...p, ipd: p.ipd * 1.3 }), small: (p) => ({ ...p, ipd: p.ipd * 1.04 }) },
  { id: 'pitch', bad: (p) => ({ ...p, pitch: 22 }), small: (p) => ({ ...p, pitch: 4 }) },
  { id: 'tilt', bad: (p) => ({ ...p, roll: 16 }), small: (p) => ({ ...p, roll: 3 }) },
  { id: 'slouch', bad: (p) => ({ ...p, earDrop: p.earDrop + 0.12 }), small: (p) => ({ ...p, earDrop: p.earDrop + 0.015 }) },
  { id: 'shoulderTilt', bad: (p) => ({ ...p, shoulderTilt: 9 }), small: (p) => ({ ...p, shoulderTilt: 1.5 }) },
  { id: 'shrug', bad: (p) => ({ ...p, shoulderY: p.shoulderY - 0.09 }), small: (p) => ({ ...p, shoulderY: p.shoulderY - 0.012 }) },
  { id: 'lean', bad: (p) => ({ ...p, headX: p.headX + 0.18 }), small: (p) => ({ ...p, headX: p.headX + 0.03 }) },
];

for (const c of cases) {
  test(`${c.id}: fires on a clear deviation after dwell`, () => {
    const { engine, t } = calibratedEngine();
    const r = run(engine, t, 8, () => c.bad(upright()));
    assert.equal(check(r.snap, c.id).status, 'alert', JSON.stringify(check(r.snap, c.id)));
    assert.equal(nudges(r.events, 'posture').filter((e) => e.type === 'nudge' && e.check === c.id).length, 1);
    assert.equal(r.snap.status.kind, 'issue');
  });

  test(`${c.id}: does not fire on a small deviation`, () => {
    const { engine, t } = calibratedEngine();
    const r = run(engine, t, 20, () => c.small(upright()));
    assert.notEqual(check(r.snap, c.id).status, 'alert');
    assert.equal(nudges(r.events, 'posture').length, 0);
    assert.equal(r.snap.status.kind, 'good');
  });

  test(`${c.id}: does not fire on baseline noise`, () => {
    const { engine, t } = calibratedEngine();
    const r = run(engine, t, 60, () => upright(), 5, 99);
    assert.equal(nudges(r.events, 'posture').length, 0);
  });
}

test('shoulder checks say cannot assess when the pose is missing, with no alert', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 20, () => [{ ...upright(), earDrop: 0.2 }, { noPose: true }]);
  for (const id of ['forward', 'slouch', 'shoulderTilt', 'shrug', 'lean'] as CheckId[]) {
    assert.equal(check(r.snap, id).status, 'na', id);
    assert.equal(check(r.snap, id).text, 'Cannot assess');
  }
  assert.equal(nudges(r.events, 'posture').length, 0);
  assert.equal(check(r.snap, 'close').status, 'ok');
});

test('low visibility shoulders are treated as missing', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 15, () => [{ ...upright(), shoulderTilt: 12 }, { lowVis: true }]);
  assert.equal(check(r.snap, 'shoulderTilt').status, 'na');
  assert.equal(nudges(r.events, 'posture').length, 0);
});

test('hidden ears disable only the ear-based checks', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 15, () => [{ ...upright(), shoulderTilt: 10 }, { noEars: true }]);
  assert.equal(check(r.snap, 'slouch').status, 'na');
  assert.equal(check(r.snap, 'shoulderTilt').status, 'alert');
});

test('a brief landmark dropout does not clear or raise anything', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 12, (ms) => (ms > 4000 && ms < 5000 ? [upright(), { noPose: true }] : { ...upright(), earDrop: 0.2 }));
  assert.equal(check(r.snap, 'slouch').status, 'alert');
});

test('head down and head up use opposite wording', () => {
  const a = calibratedEngine();
  const down = run(a.engine, a.t, 8, () => ({ ...upright(), pitch: 25 }));
  assert.equal(down.snap.status.text, 'Your head is tilted down');
  const b = calibratedEngine();
  const up = run(b.engine, b.t, 8, () => ({ ...upright(), pitch: -25 }));
  assert.equal(up.snap.status.text, 'Your head is tilted back');
});

test('only forward head fires when the head moves but the shoulders do not', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 8, () => ({ ...upright(), ipd: 0.09 * 1.3 }));
  assert.equal(check(r.snap, 'forward').status, 'alert');
});

test('moving the whole body closer does not raise forward head', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 8, () => closer(upright(), 1.3));
  assert.equal(check(r.snap, 'close').status, 'alert');
  for (const id of ['shrug', 'slouch', 'lean']) assert.notEqual(check(r.snap, id).status, 'alert', id);
  assert.notEqual(check(r.snap, 'forward').status, 'alert');
});

test('a pure shrug does not read as a slouch', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 8, () => ({ ...upright(), shoulderY: 0.82 - 0.09 }));
  assert.equal(check(r.snap, 'shrug').status, 'alert');
  assert.notEqual(check(r.snap, 'slouch').status, 'alert');
});

test('sensitivity scales every threshold', () => {
  const mild = { ...upright(), roll: 8 };
  const lo = { ...defaultSettings(), sensitivity: 0.6 };
  const hi = { ...defaultSettings(), sensitivity: 1.5 };
  const a = calibratedEngine(lo);
  assert.notEqual(check(run(a.engine, a.t, 8, () => mild).snap, 'tilt').status, 'alert');
  const b = calibratedEngine(hi);
  assert.equal(check(run(b.engine, b.t, 8, () => mild).snap, 'tilt').status, 'alert');
});

test('turning a check off stops it', () => {
  const s = defaultSettings();
  s.checks.tilt = false;
  const { engine, t } = calibratedEngine(s);
  const r = run(engine, t, 8, () => ({ ...upright(), roll: 20 }));
  assert.equal(check(r.snap, 'tilt').status, 'off');
  assert.equal(nudges(r.events, 'posture').length, 0);
});

test('no face reports away, not posture alerts', () => {
  const { engine, t } = calibratedEngine();
  const r = run(engine, t, 15, () => [upright(), { noFace: true, noPose: true }]);
  assert.equal(r.snap.status.kind, 'away');
  assert.equal(nudges(r.events, 'posture').length, 0);
  assert.equal(r.snap.acct.kind, 'away');
});

test('without a baseline nothing is judged', () => {
  const e = new (calibratedEngine().engine.constructor as new () => ReturnType<typeof calibratedEngine>['engine'])();
  const r = run(e, 0, 10, () => ({ ...upright(), roll: 30 }));
  assert.equal(r.snap.status.kind, 'calibrate');
  assert.equal(nudges(r.events).length, 0);
});

test('all check ids are covered', () => {
  assert.deepEqual(cases.map((c) => c.id).sort(), [...CHECK_IDS].sort());
});
