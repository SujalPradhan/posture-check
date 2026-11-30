import test from 'node:test';
import assert from 'node:assert/strict';
import { mad, median, robustSigma } from '../src/core/stats.ts';
import { calibrate } from '../src/core/calibration.ts';
import { extractFeatures } from '../src/core/features.ts';
import { frame, jitter, rng, upright } from './fixtures.ts';
import { calibratedEngine } from './helpers.ts';

test('median and MAD', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(mad([1, 2, 3, 4, 100]), 1);
  assert.ok(Math.abs(robustSigma([1, 2, 3, 4, 100]) - 1.4826) < 1e-9);
});

function samples(n: number, withPose = true) {
  const r = rng(5);
  return Array.from({ length: n }, (_, i) => extractFeatures(frame(i * 200, jitter(upright(), r), { noPose: !withPose }))!);
}

test('calibration stores medians and robust sigma', () => {
  const s = samples(50);
  s[3] = extractFeatures(frame(0, { ...upright(), ipd: 0.2 }))!;
  const res = calibrate(s, 1);
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.ok(Math.abs(res.baseline.f.ipd - 0.09) < 0.002, 'median ignores the outlier');
  assert.ok(res.baseline.sigma.close! > 0 && res.baseline.sigma.close! < 0.05);
  assert.ok(res.baseline.f.dn! > 0.5 && res.baseline.f.dn! < 0.7);
});

test('calibration needs at least 35 valid samples', () => {
  assert.equal(calibrate(samples(34), 1).ok, false);
  assert.equal(calibrate(samples(35), 1).ok, true);
});

test('shoulder features are left out when shoulders were hidden', () => {
  const res = calibrate(samples(50, false), 1);
  assert.ok(res.ok);
  if (res.ok) {
    assert.equal(res.baseline.f.ipdRatio, null);
    assert.equal(res.baseline.sigma.slouch, null);
    assert.ok(res.baseline.sigma.close !== null);
  }
});

test('engine calibration fails with too few face frames and succeeds otherwise', () => {
  const { engine } = calibratedEngine();
  assert.equal(engine.snapshot!.calibration.state, 'ready');
  assert.ok(engine.baseline!.n >= 35);

  const e2 = new (engine.constructor as new () => typeof engine)();
  e2.startCalibration(0);
  let last;
  const events = [];
  for (let i = 0; i <= 52; i++) {
    last = e2.step(frame(i * 200, upright(), { noFace: i % 2 === 0 }));
    events.push(...last.events);
  }
  assert.equal(last!.calibration.state, 'failed');
  assert.ok(events.some((e) => e.type === 'calibrationFailed'));
});

test('pitch sign: head down is positive', () => {
  const down = extractFeatures(frame(0, { ...upright(), pitch: 20 }))!;
  const up = extractFeatures(frame(0, { ...upright(), pitch: -20 }))!;
  assert.ok(Math.abs(down.pitch! - 20) < 0.01);
  assert.ok(Math.abs(up.pitch! + 20) < 0.01);
  const turn = extractFeatures(frame(0, { ...upright(), yaw: 30, pitch: 10 }))!;
  assert.ok(Math.abs(turn.yaw! - 30) < 0.01 && Math.abs(turn.pitch! - 10) < 0.01);
});
