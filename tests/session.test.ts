import test from 'node:test';
import assert from 'node:assert/strict';
import { SampleSession, SESSION_MS, STEP_MS, stepLabel } from '../src/core/session.ts';
import { defaultSettings } from '../src/core/settings.ts';
import type { Snapshot } from '../src/core/engine.ts';

function play() {
  const s = new SampleSession(defaultSettings());
  const log: { at: number; snap: Snapshot }[] = [];
  for (let ms = 500; ms <= SESSION_MS + 2000; ms += 500) {
    const snaps = s.advanceTo(ms);
    snaps.forEach((snap, i) => log.push({ at: s.elapsed - (snaps.length - 1 - i) * STEP_MS, snap }));
  }
  return { s, log };
}
const first = (log: { at: number; snap: Snapshot }[], f: (s: Snapshot) => boolean, from = 0) => log.find((l) => l.at >= from && f(l.snap))?.at ?? -1;
const nudgeAt = (log: { at: number; snap: Snapshot }[], kind: string) => log.find((l) => l.snap.events.some((e) => e.type === 'nudge' && e.kind === kind))?.at ?? -1;

test('the session runs 60 to 90 seconds and then reports done', () => {
  assert.ok(SESSION_MS >= 60_000 && SESSION_MS <= 90_000);
  const { s, log } = play();
  assert.equal(s.done, true);
  assert.equal(log.length, Math.floor(SESSION_MS / STEP_MS));
  assert.equal(s.advanceTo(SESSION_MS + 10_000).length, 0);
});

test('good posture first, then forward head alerts and later clears', () => {
  const { log } = play();
  assert.equal(log[0].snap.status.kind, 'good');
  const early = log.filter((l) => l.at < 8000);
  assert.ok(early.every((l) => l.snap.status.kind === 'good'));
  const alert = first(log, (s) => s.status.kind === 'issue' && s.status.check === 'forward');
  assert.ok(alert > 8000 && alert < 20_000, `forward alert at ${alert}`);
  assert.equal(nudgeAt(log, 'posture') > 0, true);
  const nudge = log.find((l) => l.snap.events.some((e) => e.type === 'nudge' && e.kind === 'posture'))!;
  assert.match((nudge.snap.events.find((e) => e.type === 'nudge') as { message: string }).message, /drifting forward/);
  const clear = first(log, (s) => s.status.kind === 'good', alert);
  assert.ok(clear > alert + 4000 && clear < 30_000, `cleared at ${clear}`);
});

test('then a slouch alert, a low blink rate nudge and the 20-20-20 prompt, in that order', () => {
  const { log } = play();
  const slouch = first(log, (s) => s.status.kind === 'issue' && s.status.check === 'slouch');
  const clearFwd = first(log, (s) => s.status.kind === 'good', first(log, (s) => s.status.check === 'forward'));
  assert.ok(slouch > clearFwd && slouch < 40_000, `slouch ${slouch}`);
  const slouchGone = first(log, (s) => s.status.kind === 'good', slouch);
  assert.ok(slouchGone > slouch);
  const low = nudgeAt(log, 'lowBlink');
  const twenty = nudgeAt(log, 'twenty');
  assert.ok(low > slouch, `low blink ${low}`);
  assert.ok(twenty > low, `twenty ${twenty} after ${low}`);
  assert.ok(twenty > 50_000 && twenty < 70_000, `twenty at ${twenty}`);
  const done = log.find((l) => l.snap.events.some((e) => e.type === 'twentyDone'))?.at ?? -1;
  assert.ok(done > twenty && done <= SESSION_MS, `20-20-20 done at ${done}`);
  assert.equal(log.filter((l) => l.snap.events.some((e) => e.type === 'nudge' && e.kind === 'stare')).length, 0);
});

test('the session is deterministic', () => {
  const sig = () => play().log.map((l) => `${l.at}:${l.snap.status.kind}:${l.snap.events.map((e) => e.type).join('+')}`).join('|');
  assert.equal(sig(), sig());
});

test('the session calibrates itself and shares nothing with the real engine or storage', () => {
  const s = new SampleSession(defaultSettings());
  assert.ok(s.engine.baseline);
  assert.equal(s.engine.snapshot?.calibration.state, 'ready');
  const kinds = new Set<string>();
  const out = s.advanceTo(SESSION_MS);
  for (const sn of out) for (const e of sn.events) kinds.add(e.type);
  assert.equal(kinds.has('calibrated'), false);
  assert.equal(kinds.has('break'), false);
});

test('step captions follow the script', () => {
  assert.equal(stepLabel(0), 'Sitting well');
  assert.match(stepLabel(10_000), /drifting forward/);
  assert.match(stepLabel(30_000), /slouch/);
  assert.match(stepLabel(57_000), /20-20-20/);
});
