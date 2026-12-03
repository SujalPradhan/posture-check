import test from 'node:test';
import assert from 'node:assert/strict';
import { gateNudge, initialQuiet } from '../src/core/quiet.ts';
import { defaultSettings, sanitizeSettings } from '../src/core/settings.ts';

const MIN = 60_000;
const on = (quietEveryMin = 10) => ({ quiet: true, quietEveryMin });

test('quiet off passes every nudge', () => {
  let s = initialQuiet();
  for (let i = 0; i < 5; i++) {
    const r = gateNudge(s, i * 1000, { quiet: false, quietEveryMin: 10 });
    assert.equal(r.deliver, true);
    s = r.state;
  }
});

test('quiet on delivers the first nudge and drops the ones inside the interval', () => {
  let r = gateNudge(initialQuiet(), 5 * MIN, on());
  assert.equal(r.deliver, true);
  const s = r.state;
  assert.equal(gateNudge(s, 5 * MIN + 1, on()).deliver, false);
  assert.equal(gateNudge(s, 14 * MIN, on()).deliver, false);
  assert.equal(gateNudge(s, 15 * MIN - 1, on()).deliver, false);
});

test('a nudge exactly at the interval is delivered and restarts it', () => {
  const a = gateNudge(initialQuiet(), 0, on());
  const b = gateNudge(a.state, 10 * MIN, on());
  assert.equal(b.deliver, true);
  assert.equal(gateNudge(b.state, 10 * MIN + 5000, on()).deliver, false);
  assert.equal(gateNudge(b.state, 20 * MIN, on()).deliver, true);
});

test('dropped nudges do not extend the interval or queue', () => {
  const a = gateNudge(initialQuiet(), 0, on());
  const dropped = gateNudge(a.state, 9 * MIN, on());
  assert.equal(dropped.deliver, false);
  assert.equal(dropped.state.lastDelivered, 0);
  assert.equal(gateNudge(dropped.state, 10 * MIN, on()).deliver, true);
});

test('switching the interval applies to the last delivery', () => {
  const a = gateNudge(initialQuiet(), 0, on(30));
  assert.equal(gateNudge(a.state, 12 * MIN, on(30)).deliver, false);
  assert.equal(gateNudge(a.state, 12 * MIN, on(5)).deliver, true);
  assert.equal(gateNudge(a.state, 4 * MIN, on(5)).deliver, false);
});

test('turning quiet off and on again keeps the last delivery time', () => {
  const a = gateNudge(initialQuiet(), 0, on());
  const off = gateNudge(a.state, MIN, { quiet: false, quietEveryMin: 10 });
  assert.equal(off.deliver, true);
  assert.equal(off.state.lastDelivered, 0);
});

test('quiet settings default off at 10 minutes and are sanitized', () => {
  const d = defaultSettings();
  assert.equal(d.quiet, false);
  assert.equal(d.quietEveryMin, 10);
  assert.equal(sanitizeSettings({ quiet: true, quietEveryMin: 15 }).quietEveryMin, 15);
  assert.equal(sanitizeSettings({ quiet: true, quietEveryMin: 15 }).quiet, true);
  assert.equal(sanitizeSettings({ quietEveryMin: 7 }).quietEveryMin, 10);
  assert.equal(sanitizeSettings({ quietEveryMin: '5' }).quietEveryMin, 10);
  assert.equal(sanitizeSettings({ quiet: 'yes' }).quiet, false);
  assert.equal(sanitizeSettings(null).quiet, false);
});
