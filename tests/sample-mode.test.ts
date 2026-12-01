import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryStore, memoryBackend } from '../src/core/history-store.ts';
import { SampleMode } from '../src/core/sample-mode.ts';
import { emptyMinute } from '../src/core/minutes.ts';
import { toCsv, toJson } from '../src/core/export.ts';
import { buildReport } from '../src/core/report.ts';
import { minute, run, at } from './synthetic.ts';

const NOW = new Date(2026, 2, 5, 15, 0).getTime();

async function realStore() {
  const backend = memoryBackend();
  const store = new HistoryStore(backend);
  await store.addMany(run(NOW - 30 * 60_000, 30, (_, t) => minute(t, { slouch: 12 }, { blinks: 14, observed: 60 })), NOW);
  return { backend, store };
}

test('entering and leaving sample mode leaves the real store and its backend unchanged', async () => {
  const { backend, store } = await realStore();
  const mode = new SampleMode(store);
  const cacheBefore = JSON.stringify(store.all().sort((a, b) => a.t - b.t));
  const rowsBefore = JSON.stringify((await backend.load()).sort((a, b) => a.t - b.t));
  assert.equal(mode.active, false);
  assert.equal(mode.store, store);

  await mode.enter(NOW);
  assert.equal(mode.active, true);
  assert.notEqual(mode.store, store);
  assert.ok(mode.store.all().length > 2500);
  assert.equal(JSON.stringify(store.all().sort((a, b) => a.t - b.t)), cacheBefore);
  assert.equal(JSON.stringify((await backend.load()).sort((a, b) => a.t - b.t)), rowsBefore);

  mode.exit();
  assert.equal(mode.active, false);
  assert.equal(mode.store, store);
  assert.equal(JSON.stringify(store.all().sort((a, b) => a.t - b.t)), cacheBefore);
  assert.equal(JSON.stringify((await backend.load()).sort((a, b) => a.t - b.t)), rowsBefore);
});

test('writes made while sampling go to the sample store only', async () => {
  const { backend, store } = await realStore();
  const mode = new SampleMode(store);
  const rowsBefore = (await backend.load()).length;
  await mode.enter(NOW);
  const n = mode.store.all().length;
  mode.store.add({ ...emptyMinute(mode.now()), good: 30 });
  await mode.store.flush();
  assert.equal(mode.store.all().length, n + 1);
  assert.equal((await backend.load()).length, rowsBefore);
  assert.equal(store.all().length, rowsBefore);
  mode.exit();
  assert.equal(store.all().length, rowsBefore);
});

test('a real store with a failing backend stays untouched and sample mode still works', async () => {
  const bad = { ...memoryBackend(), merge: async () => { throw new Error('no storage'); } };
  const store = new HistoryStore(bad);
  const mode = new SampleMode(store);
  await mode.enter(NOW);
  assert.ok(mode.store.all().length > 2500);
  assert.equal(store.all().length, 0);
  mode.exit();
  assert.equal(store.all().length, 0);
});

test('a second visit starts from the same sample, not from earlier changes', async () => {
  const { store } = await realStore();
  const mode = new SampleMode(store);
  await mode.enter(NOW);
  const first = JSON.stringify(mode.store.all().sort((a, b) => a.t - b.t));
  mode.store.add({ ...emptyMinute(mode.now()), good: 10 });
  mode.exit();
  await mode.enter(NOW);
  assert.equal(JSON.stringify(mode.store.all().sort((a, b) => a.t - b.t)), first);
});

test('sample time follows the sample day, and real time when off', async () => {
  const { store } = await realStore();
  const mode = new SampleMode(store);
  assert.equal(mode.now(1234), 1234);
  await mode.enter(NOW);
  const a = mode.now(NOW);
  assert.equal(mode.now(NOW + 90_000) - a, 90_000);
  assert.ok(Math.abs(a - NOW) <= 3_600_000);
  mode.exit();
  assert.equal(mode.now(5), 5);
});

test('every view of the sample works: all ranges give full reports', async () => {
  const { store } = await realStore();
  const mode = new SampleMode(store);
  await mode.enter(NOW);
  const all = mode.store.all();
  for (const r of ['1h', '4h', 'today', '7d'] as const) {
    const rep = buildReport(all, r, mode.now(NOW));
    assert.equal(rep.enough, true, r);
    assert.ok(rep.action.length > 0);
  }
  const w = buildReport(all, '7d', mode.now(NOW));
  assert.ok(w.issues.length >= 2 && w.patterns.length >= 1);
});

test('exports are labelled as sample only when asked', () => {
  const recs = run(at(9, 0), 3, (_, t) => minute(t));
  assert.equal(JSON.parse(toJson(recs, new Date(0), true)).sample, true);
  assert.equal('sample' in JSON.parse(toJson(recs, new Date(0))), false);
  assert.ok(toCsv(recs, true).startsWith('# Sample data'));
  assert.ok(toCsv(recs).startsWith('minute_start,'));
});
