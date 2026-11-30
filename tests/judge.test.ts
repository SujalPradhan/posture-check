import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS } from '../src/core/checks.ts';
import { initialCheck, stepCheck, thresholds, type CheckState } from '../src/core/judge.ts';

const def = CHECKS.tilt;

function drive(s: CheckState, from: number, ms: number, value: number | null, sigma = 0.5, sens = 1, step = 200) {
  let t = from;
  for (; t <= from + ms; t += step) s = stepCheck(s, value, t, def, sigma, sens);
  return { s, t };
}

test('dwell: alert only after about 3 s beyond the enter threshold', () => {
  let r = drive(initialCheck(), 0, 2000, 20);
  assert.equal(r.s.status, 'pending');
  r = drive(r.s, r.t, 1600, 20);
  assert.equal(r.s.status, 'alert');
});

test('a short spike never alerts and resets the dwell', () => {
  let r = drive(initialCheck(), 0, 1500, 20);
  r = drive(r.s, r.t, 3000, 0);
  assert.equal(r.s.status, 'ok');
  r = drive(r.s, r.t, 2000, 20);
  assert.equal(r.s.status, 'pending');
});

test('hysteresis: stays alert between exit and enter, clears below exit after about 1.5 s', () => {
  let r = drive(initialCheck(), 0, 5000, 20);
  assert.equal(r.s.status, 'alert');
  r = drive(r.s, r.t, 6000, 8); // between exit 6 and enter 10
  assert.equal(r.s.status, 'alert');
  r = drive(r.s, r.t, 1000, 0);
  assert.equal(r.s.status, 'alert');
  r = drive(r.s, r.t, 1000, 0);
  assert.equal(r.s.status, 'ok');
});

test('clear timer restarts if the value rebounds', () => {
  let r = drive(initialCheck(), 0, 5000, 20);
  r = drive(r.s, r.t, 1000, 0);
  r = drive(r.s, r.t, 400, 9);
  r = drive(r.s, r.t, 1000, 0);
  assert.equal(r.s.status, 'alert');
});

test('dead zone: values inside max(floor, 3 sigma) read as zero', () => {
  const r = drive(initialCheck(), 0, 4000, 2.5, 0.5);
  assert.equal(r.s.value, 0);
  const noisy = thresholds(def, 2, 1);
  assert.equal(noisy.dz, 6);
  assert.ok(noisy.enter >= noisy.dz * 1.5);
});

test('a noisy baseline raises the alert threshold', () => {
  const r = drive(initialCheck(), 0, 8000, 12, 3);
  assert.notEqual(r.s.status, 'alert');
});

test('EMA smooths a single outlier frame', () => {
  let r = drive(initialCheck(), 0, 2000, 0);
  r = drive(r.s, r.t, 0, 40);
  assert.ok(r.s.value < 40);
});

test('missing values hold briefly, then become na, and never alert', () => {
  let r = drive(initialCheck(), 0, 2000, 0);
  r = drive(r.s, r.t, 1000, null);
  assert.equal(r.s.status, 'ok');
  r = drive(r.s, r.t, 4000, null);
  assert.equal(r.s.status, 'na');
  assert.equal(r.s.value, 0);
});

test('missing values clear an alert instead of holding it forever', () => {
  let r = drive(initialCheck(), 0, 5000, 20);
  assert.equal(r.s.status, 'alert');
  r = drive(r.s, r.t, 4000, null);
  assert.equal(r.s.status, 'na');
});

test('one sided checks ignore the good direction', () => {
  const slouch = CHECKS.slouch;
  let s = initialCheck();
  for (let t = 0; t < 8000; t += 200) s = stepCheck(s, -0.4, t, slouch, 0.01, 1);
  assert.equal(s.status, 'ok');
});

test('sensitivity moves the enter threshold both ways', () => {
  assert.ok(thresholds(def, 0.1, 1.5).enter < thresholds(def, 0.1, 1).enter);
  assert.ok(thresholds(def, 0.1, 0.5).enter > thresholds(def, 0.1, 1).enter);
});
