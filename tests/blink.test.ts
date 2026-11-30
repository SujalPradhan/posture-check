import test from 'node:test';
import assert from 'node:assert/strict';
import { blinkCfg, initialBlink, stepBlink, type BlinkState } from '../src/core/blink.ts';

const cfg = blinkCfg(0.1);

type Sig = (ms: number) => number | null;

function drive(sig: Sig, seconds: number, fps = 5, s: BlinkState = initialBlink(), t0 = 0) {
  let st = s;
  let view = stepBlink(st, t0, null, cfg).view;
  const blinks: { dur: number; incomplete: boolean }[] = [];
  const dt = 1000 / fps;
  for (let ms = 0; ms <= seconds * 1000; ms += dt) {
    const v = sig(ms);
    const r = stepBlink(st, t0 + ms, v === null ? null : { l: v, r: v }, cfg);
    st = r.state;
    view = r.view;
    if (r.blink) blinks.push(r.blink);
  }
  return { st, view, blinks, end: t0 + seconds * 1000 };
}

/** One deep blink every periodMs, closed for one sample at 5 fps. */
const periodic = (periodMs: number, peak = 0.9): Sig => (ms) => (ms % periodMs < 200 && ms >= 200 ? peak : 0.1);

test('rate over a rolling 60 s window', () => {
  const r = drive(periodic(4000), 70);
  assert.ok(r.view.rate !== null);
  assert.ok(Math.abs(r.view.rate! - 15) <= 1.5, String(r.view.rate));
  assert.ok(r.blinks.every((b) => !b.incomplete));
});

test('rate is unknown until enough time has been observed', () => {
  const r = drive(periodic(4000), 10);
  assert.equal(r.view.rate, null);
});

test('incomplete blinks never reach a deep close', () => {
  const r = drive(periodic(3000, 0.45), 60);
  assert.ok(r.blinks.length > 10);
  assert.ok(r.blinks.every((b) => b.incomplete));
  assert.equal(r.view.incompleteShare, 1);
  const mixed = drive((ms) => (ms % 6000 < 200 && ms >= 200 ? 0.9 : ms % 6000 >= 3000 && ms % 6000 < 3200 ? 0.45 : 0.1), 60);
  assert.ok(Math.abs(mixed.view.incompleteShare! - 0.5) < 0.1);
});

test('a long eye closure is not a blink', () => {
  const r = drive((ms) => (ms >= 1000 && ms < 3000 ? 0.95 : 0.1), 6);
  assert.equal(r.blinks.length, 0);
  assert.equal(r.st.total, 0);
});

test('a brief closure counts as a blink and 30 to 700 ms bounds apply', () => {
  const r = drive((ms) => (ms >= 1000 && ms < 1400 ? 0.9 : 0.1), 4);
  assert.equal(r.blinks.length, 1);
  const longer = drive((ms) => (ms >= 1000 && ms < 1900 ? 0.9 : 0.1), 4);
  assert.equal(longer.blinks.length, 0);
});

test('losing the face while eyes are closed is not a blink and not closed eyes', () => {
  const r = drive((ms) => (ms < 1000 ? 0.1 : ms < 1400 ? 0.9 : ms < 3000 ? null : 0.1), 5);
  assert.equal(r.blinks.length, 0);
  const gone = drive((ms) => (ms < 1000 ? 0.1 : null), 5);
  assert.equal(gone.view.closedMs, 0);
  assert.equal(gone.view.sinceBlinkMs, null);
  assert.equal(gone.blinks.length, 0);
});

test('no face time is not counted as observed time', () => {
  const r = drive((ms) => (ms < 30000 ? periodic(4000)(ms) : null), 60);
  assert.ok(r.view.observedMs <= 31000);
});

test('hidden tab sampling at 1 fps is not counted as observed', () => {
  const r = drive(periodic(4000), 60, 1);
  assert.equal(r.view.rate, null);
});

test('per-user thresholds follow the open-eye level', () => {
  const heavy = blinkCfg(0.4);
  assert.ok(heavy.enter > cfg.enter && heavy.exit > cfg.exit);
  let s = initialBlink();
  let n = 0;
  for (let ms = 0; ms < 2000; ms += 200) {
    const v = ms >= 1000 && ms < 1200 ? 0.9 : 0.4;
    const r = stepBlink(s, ms, { l: v, r: v }, heavy);
    s = r.state;
    if (r.blink) n++;
  }
  assert.equal(n, 1);
});

test('time since the last blink and the stare flag', () => {
  const r = drive((ms) => (ms >= 1000 && ms < 1200 ? 0.9 : 0.1), 14);
  assert.ok(r.view.sinceBlinkMs! > 11000);
  assert.equal(r.view.stare, true);
  const fresh = drive((ms) => (ms >= 1000 && ms < 1200 ? 0.9 : 0.1), 5);
  assert.equal(fresh.view.stare, false);
});

test('low blink rate flags only when sustained', () => {
  const slow = drive(periodic(10_000), 150);
  assert.equal(slow.view.rate !== null && slow.view.rate < 8, true);
  assert.equal(slow.st.lowRate, true);
  const brief = drive(periodic(10_000), 40);
  assert.equal(brief.st.lowRate, false);
  const normal = drive(periodic(4000), 150);
  assert.equal(normal.st.lowRate, false);
});
