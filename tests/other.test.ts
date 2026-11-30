import test from 'node:test';
import assert from 'node:assert/strict';
import { handOverlapsFace } from '../src/core/touch.ts';
import { initialTouch, stepTouch, touchesLastHour } from '../src/core/touch.ts';
import { defaultSpotCfg, initialSpot, requestSpot, stepSpot } from '../src/core/spot.ts';
import { addAcct, dateKey, emptyDay, minuteOfDay, summarize } from '../src/core/history.ts';
import { sanitizeSettings, defaultSettings } from '../src/core/settings.ts';
import { estimateDistanceCm } from '../src/core/engine.ts';
import type { Lm } from '../src/core/types.ts';
import type { Box } from '../src/core/features.ts';

const box: Box = { x0: 0.4, y0: 0.2, x1: 0.6, y1: 0.5 };
const hand = (cx: number, cy: number): Lm => Array.from({ length: 21 }, (_, i) => ({ x: cx + (i % 5) * 0.01, y: cy + Math.floor(i / 5) * 0.01 }));

test('hand overlap needs several landmarks inside the face box', () => {
  assert.equal(handOverlapsFace(hand(0.5, 0.35), box), true);
  assert.equal(handOverlapsFace(hand(0.9, 0.8), box), false);
  const edge: Lm = [{ x: 0.5, y: 0.3 }, { x: 0.52, y: 0.3 }, ...Array.from({ length: 19 }, () => ({ x: 0.9, y: 0.9 }))];
  assert.equal(handOverlapsFace(edge, box), false);
  assert.equal(handOverlapsFace([null, undefined, null], box), false);
});

test('face touch: counts a touch once it persists, ignores skipped frames and passes', () => {
  let s = initialTouch();
  const step = (t: number, h: Lm[] | undefined, b: Box | null = box) => {
    const r = stepTouch(s, t, h, b);
    s = r.state;
    return r.started;
  };
  assert.equal(step(0, [hand(0.5, 0.35)]), false);
  assert.equal(step(300, undefined), false);
  assert.equal(step(600, [hand(0.5, 0.35)]), true);
  assert.equal(step(900, [hand(0.5, 0.35)]), false);
  assert.equal(s.total, 1);
  step(1200, []);
  step(1500, []);
  assert.equal(s.touching, false);
  step(1800, [hand(0.5, 0.35)]);
  assert.equal(step(2100, [hand(0.5, 0.35)]), true);
  assert.equal(s.total, 2);
  assert.equal(touchesLastHour(s, 2100), 2);
  assert.equal(touchesLastHour(s, 2100 + 3_700_000), 0);
});

test('face touch: a single stray overlap or a missing face box does nothing', () => {
  let s = initialTouch();
  s = stepTouch(s, 0, [hand(0.5, 0.35)], box).state;
  s = stepTouch(s, 300, [], box).state;
  s = stepTouch(s, 600, [hand(0.5, 0.35)], box).state;
  assert.equal(s.total, 0);
  s = initialTouch();
  for (let t = 0; t < 3000; t += 300) s = stepTouch(s, t, [hand(0.5, 0.35)], null).state;
  assert.equal(s.total, 0);
});

test('spot check: 10 s sample every N minutes, camera off in between', () => {
  const cfg = { ...defaultSpotCfg, everyMs: 15 * 60_000 };
  let s = initialSpot();
  const log: { t: number; ev: string; cam: boolean }[] = [];
  for (let t = 0; t <= 50 * 60_000; t += 1000) {
    const r = stepSpot(s, t, cfg);
    s = r.state;
    if (r.event) log.push({ t, ev: r.event, cam: r.wantCamera });
  }
  assert.deepEqual(log.map((l) => [l.t / 1000, l.ev]), [
    [0, 'start'], [10, 'end'], [900, 'start'], [910, 'end'], [1800, 'start'], [1810, 'end'], [2700, 'start'], [2710, 'end'],
  ]);
  assert.ok(log.filter((l) => l.ev === 'start').every((l) => l.cam));
  assert.ok(log.filter((l) => l.ev === 'end').every((l) => !l.cam));
});

test('spot check: camera is wanted only while sampling, and a manual check pulls the next one forward', () => {
  let s = stepSpot(initialSpot(), 0, defaultSpotCfg).state;
  assert.equal(stepSpot(s, 5000, defaultSpotCfg).wantCamera, true);
  s = stepSpot(s, 10_000, defaultSpotCfg).state;
  assert.equal(stepSpot(s, 20_000, defaultSpotCfg).wantCamera, false);
  s = requestSpot(s, 30_000);
  assert.equal(stepSpot(s, 30_000, defaultSpotCfg).event, 'start');
  const busy = stepSpot(s, 30_000, defaultSpotCfg).state;
  assert.equal(requestSpot(busy, 31_000), busy);
});

test('history: daily summary', () => {
  let d = emptyDay('2026-01-01');
  const a = { blinks: 0, incomplete: 0, observedMs: 0, breaks: 0, touches: 0 };
  d = addAcct(d, 600, { ...a, dtMs: 30_000, kind: 'good' });
  d = addAcct(d, 600, { ...a, dtMs: 10_000, kind: 'issue', issue: 'slouch' });
  d = addAcct(d, 601, { ...a, dtMs: 20_000, kind: 'away' });
  d = addAcct(d, 601, { ...a, dtMs: 60_000, kind: 'good', blinks: 14, incomplete: 2, observedMs: 60_000, touches: 1 });
  d = addAcct(d, 602, { ...a, dtMs: 1000, kind: 'unknown', breaks: 1 });
  const s = summarize(d);
  assert.equal(s.goodPct, 90);
  assert.equal(s.blinksPerMin, 14);
  assert.equal(s.breaks, 1);
  assert.equal(s.touches, 1);
  assert.equal(d.byCheck.slouch, 10_000);
  assert.deepEqual(d.timeline[600], { g: 30_000, b: 10_000, a: 0 });
  assert.equal(summarize(emptyDay('x')).goodPct, null);
  const when = new Date(2026, 2, 5, 14, 7).getTime();
  assert.equal(dateKey(when), '2026-03-05');
  assert.equal(minuteOfDay(when), 14 * 60 + 7);
});

test('settings are clamped and repaired', () => {
  const s = sanitizeSettings({ sensitivity: 9, mode: 'x', fps: -3, checks: { tilt: false, junk: true }, sounds: 'yes' });
  assert.equal(s.sensitivity, 1.5);
  assert.equal(s.mode, 'continuous');
  assert.equal(s.fps, 2);
  assert.equal(s.checks.tilt, false);
  assert.equal(s.checks.close, true);
  assert.equal(s.sounds, false);
  assert.deepEqual(sanitizeSettings(null), defaultSettings());
});

test('distance estimate is labelled approximate and monotonic', () => {
  const near = estimateDistanceCm(0.02);
  const far = estimateDistanceCm(0.01);
  assert.ok(far > near);
  assert.ok(near > 25 && near < 80, String(near));
});
