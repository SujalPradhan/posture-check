import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultBreakCfg, defaultStillCfg, defaultTwentyCfg, initialBreak, initialStill, initialTwenty,
  isLookingAway, snoozeTwenty, stepBreak, stepStill, stepTwenty, sittingMs, type StillObs,
} from '../src/core/timers.ts';

const MIN = 60_000;

test('break: absence of at least 2 min counts, shorter does not', () => {
  let s = initialBreak();
  let breaks = 0;
  const feed = (t: number, present: boolean) => {
    const r = stepBreak(s, t, present, defaultBreakCfg);
    s = r.state;
    if (r.event === 'break') breaks++;
    return r.event;
  };
  for (let t = 0; t < 10 * MIN; t += 1000) feed(t, true);
  for (let t = 10 * MIN; t < 10 * MIN + 100_000; t += 1000) feed(t, false);
  feed(10 * MIN + 100_000, true);
  assert.equal(breaks, 0);
  assert.equal(sittingMs(s, 10 * MIN + 100_000), 10 * MIN + 100_000);
  const start = 11 * MIN;
  for (let t = start; t <= start + 125_000; t += 1000) feed(t, false);
  assert.equal(breaks, 1);
  assert.equal(sittingMs(s, start + 125_000), 0);
  feed(start + 130_000, true);
  assert.equal(sittingMs(s, start + 135_000), 5000);
  assert.equal(s.breaks, 1);
});

test('break: one long absence is counted once', () => {
  let s = initialBreak();
  let n = 0;
  for (let t = 0; t < 20 * MIN; t += 5000) {
    const r = stepBreak(s, t, t < MIN, defaultBreakCfg);
    s = r.state;
    if (r.event === 'break') n++;
  }
  assert.equal(n, 1);
});

test('break reminder fires at 45 min, then repeats', () => {
  let s = initialBreak();
  const fired: number[] = [];
  for (let t = 0; t <= 80 * MIN; t += 5000) {
    const r = stepBreak(s, t, true, defaultBreakCfg);
    s = r.state;
    if (r.event === 'remind') fired.push(t);
  }
  assert.equal(fired[0], 45 * MIN);
  assert.equal(fired[1], 55 * MIN);
  const custom = stepBreak(stepBreak(initialBreak(), 0, true, { ...defaultBreakCfg, remindMs: 30 * MIN }).state, 30 * MIN, true, { ...defaultBreakCfg, remindMs: 30 * MIN });
  assert.equal(custom.event, 'remind');
});

test('look-away verification', () => {
  const base = { yaw: 0, pitch: 0, baseYaw: 0, basePitch: 0, closedMs: 0 };
  assert.equal(isLookingAway(base), false);
  assert.equal(isLookingAway({ ...base, yaw: 8, pitch: 5 }), false);
  assert.equal(isLookingAway({ ...base, yaw: 30 }), true);
  assert.equal(isLookingAway({ ...base, yaw: -30 }), true);
  assert.equal(isLookingAway({ ...base, pitch: -25 }), true);
  assert.equal(isLookingAway({ ...base, closedMs: 900 }), true);
  assert.equal(isLookingAway({ ...base, closedMs: 200 }), false);
  assert.equal(isLookingAway({ ...base, yaw: null, pitch: null }), false);
  assert.equal(isLookingAway({ ...base, yaw: 35, baseYaw: 30 }), false);
});

function twentyRun(awayAt: (ms: number) => boolean, cfg = defaultTwentyCfg) {
  let s = initialTwenty();
  const events: { t: number; e: string }[] = [];
  let due = -1;
  for (let t = 0; t <= 25 * MIN; t += 200) {
    const wasWaiting = s.phase === 'waiting';
    const awayNow = due >= 0 && awayAt(t - due);
    const r = stepTwenty(s, t, true, awayNow, cfg);
    s = r.state;
    if (r.event) events.push({ t, e: r.event });
    if (wasWaiting && s.phase === 'due') due = t;
  }
  return { s, events };
}

test('20-20-20: prompts at 20 min and completes after 20 s of verified look-away', () => {
  const r = twentyRun((since) => since >= 5000);
  assert.equal(r.events[0].e, 'prompt');
  assert.equal(r.events[0].t, 20 * MIN);
  const done = r.events.find((e) => e.e === 'done')!;
  assert.ok(done.t - 20 * MIN >= 24_000 && done.t - 20 * MIN <= 26_000, String(done.t));
  assert.equal(r.s.completed, 1);
});

test('20-20-20: the countdown pauses while looking back', () => {
  const r = twentyRun((since) => (since >= 2000 && since < 12000) || (since >= 22000 && since < 40000));
  const done = r.events.find((e) => e.e === 'done')!;
  assert.ok(done.t - 20 * MIN >= 31_000 && done.t - 20 * MIN <= 33_000, String(done.t - 20 * MIN));
});

test('20-20-20: staring at the screen never completes it and re-prompts', () => {
  const r = twentyRun(() => false);
  assert.equal(r.events.filter((e) => e.e === 'done').length, 0);
  assert.ok(r.events.filter((e) => e.e === 'prompt').length >= 1);
  assert.equal(r.s.phase, 'due');
});

test('20-20-20: no face means no progress', () => {
  let s = initialTwenty();
  s = stepTwenty(s, 0, true, false, defaultTwentyCfg).state;
  s = stepTwenty(s, 20 * MIN, true, false, defaultTwentyCfg).state;
  assert.equal(s.phase, 'due');
  for (let t = 20 * MIN + 200; t < 20 * MIN + 60_000; t += 200) s = stepTwenty(s, t, false, true, defaultTwentyCfg).state;
  assert.equal(s.lookMs, 0);
  assert.equal(s.completed, 0);
});

test('20-20-20: snooze pushes the next prompt back', () => {
  let s = stepTwenty(stepTwenty(initialTwenty(), 0, true, false, defaultTwentyCfg).state, 20 * MIN, true, false, defaultTwentyCfg).state;
  s = snoozeTwenty(s, 20 * MIN, defaultTwentyCfg);
  assert.equal(s.phase, 'waiting');
  assert.equal(stepTwenty(s, 24 * MIN, true, false, defaultTwentyCfg).event, null);
  assert.equal(stepTwenty(s, 25 * MIN + 1, true, false, defaultTwentyCfg).event, 'prompt');
});

const obs = (x: number, y = 0.4, extra: Partial<StillObs> = {}): StillObs => ({
  eye: { x, y }, ipd: 0.09, shMid: { x: 0.6, y: 0.8 }, sw: 0.55, pitch: 0, yaw: 0, ...extra,
});

test('stillness: tiny jitter for 20 min nudges, real movement resets', () => {
  let s = initialStill();
  const nudges: number[] = [];
  for (let t = 0; t <= 45 * MIN; t += 1000) {
    const r = stepStill(s, t, obs(0.6 + 0.002 * Math.sin(t)), defaultStillCfg);
    s = r.state;
    if (r.event) nudges.push(t);
  }
  assert.equal(nudges[0], 20 * MIN);
  assert.equal(nudges[1], 40 * MIN);
  s = initialStill();
  let n = 0;
  for (let t = 0; t <= 30 * MIN; t += 1000) {
    const x = t % (10 * MIN) < 1000 ? 0.7 : 0.6;
    const r = stepStill(s, t, obs(x), defaultStillCfg);
    s = r.state;
    if (r.event) n++;
  }
  assert.equal(n, 0);
});

test('stillness: shoulder or head angle movement counts, losing the face resets', () => {
  let s = initialStill();
  s = stepStill(s, 0, obs(0.6), defaultStillCfg).state;
  s = stepStill(s, 10 * MIN, obs(0.6, 0.4, { shMid: { x: 0.8, y: 0.8 } }), defaultStillCfg).state;
  assert.equal(s.lastMove, 10 * MIN);
  s = stepStill(s, 15 * MIN, obs(0.6, 0.4, { shMid: { x: 0.8, y: 0.8 }, pitch: 15 }), defaultStillCfg).state;
  assert.equal(s.lastMove, 15 * MIN);
  s = stepStill(s, 20 * MIN, null, defaultStillCfg).state;
  const r = stepStill(s, 20 * MIN + 1000, obs(0.6), defaultStillCfg);
  assert.equal(r.event, null);
});
