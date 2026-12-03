import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, cleanState, cleanStats, createRoom, ISSUES, newCode, normalCode, validCode } from '../relay/room.mjs';
import { addSecond, emptyTally, goodPct, memberStats, wireStatus, type EngineKind } from '../src/group/tally.ts';
import { joinLink, readJoinCode } from '../src/group/link.ts';

class Sock {
  readyState = 1; bufferedAmount = 0; sent: any[] = []; closed: number | null = null;
  private l: Record<string, ((e: any) => void)[]> = {};
  addEventListener(t: string, f: (e: any) => void) { (this.l[t] ??= []).push(f); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code: number) { this.closed = code; this.readyState = 3; for (const f of this.l.close ?? []) f({}); }
  say(m: object | string) { for (const f of this.l.message ?? []) f({ data: typeof m === 'string' ? m : JSON.stringify({ v: 1, ...m }) }); }
  of(type: string) { return this.sent.filter((m) => m.type === type); }
}
const stats = { type: 'stats', status: 'good', goodPct: 80, trackedSec: 120 };
const clock = () => { let t = 0; return { now: () => t, step: (ms = 1000) => { t += ms; } }; };

test('names are cleaned and fall back', () => {
  assert.equal(cleanName('  <b>Ada</b> "x" & \u0007  Lovelace the great  ', 'z'), 'bAda/b x Lovelace the gr');
  assert.equal(cleanName('<>&"', 'Fallback'), 'Fallback');
  assert.equal(cleanName(null, 'F'), 'F');
  assert.equal(cleanName('   ', 'F'), 'F');
  assert.ok(cleanName('x'.repeat(100), 'F').length <= 24);
  assert.equal(cleanName('a   b', 'F'), 'a b');
});

test('stats keep only the allow-list', () => {
  assert.deepEqual(cleanStats({ ...stats, video: 'x', landmarks: [[1, 2]], image: 'data:', name: 'evil' }), { status: 'good', issue: null, goodPct: 80, trackedSec: 120 });
  assert.deepEqual(cleanStats({ ...stats, status: 'issue', issue: 'slouch' }), { status: 'issue', issue: 'slouch', goodPct: 80, trackedSec: 120 });
  assert.equal(cleanStats({ ...stats, status: 'issue', issue: '<b>' })!.issue, null);
  assert.equal(cleanStats({ ...stats, status: 'good', issue: 'slouch' })!.issue, null);
  assert.equal(cleanStats({ ...stats, goodPct: 79.6 })!.goodPct, 80);
  for (const id of ISSUES) assert.equal(cleanStats({ ...stats, status: 'issue', issue: id })!.issue, id);
  assert.equal(cleanStats({ ...stats, status: 'selfie' }), null);
  assert.equal(cleanStats({ ...stats, goodPct: 101 }), null);
  assert.equal(cleanStats({ ...stats, goodPct: -1 }), null);
  assert.equal(cleanStats({ ...stats, goodPct: NaN }), null);
  assert.equal(cleanStats({ ...stats, goodPct: '80' }), null);
  assert.equal(cleanStats({ ...stats, trackedSec: 1.5 }), null);
  assert.equal(cleanStats({ ...stats, trackedSec: 10 ** 9 }), null);
  assert.equal(cleanStats([]), null);
  assert.equal(cleanStats(null), null);
});

test('host state allows only ended', () => {
  assert.deepEqual(cleanState({ ended: true, x: 1 }), { ended: true });
  assert.equal(cleanState({ ended: false }), null);
  assert.equal(cleanState({ prompt: 1 }), null);
  assert.equal(cleanState(null), null);
});

test('group codes', () => {
  assert.ok(validCode(newCode()));
  assert.equal(normalCode(' ab-cd 2'), 'ABCD2');
  assert.ok(!validCode('ABCDO'));
  assert.ok(!validCode('ABCD'));
});

test('join gives a name, and the host sees the roster with only allowed fields', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock(), b = new Sock();
  room.connect(host, { role: 'host' });
  assert.equal(host.of('hello')[0].role, 'host');
  room.connect(a, { role: 'member', name: '<i>Ana</i>' });
  room.connect(b, { role: 'member', name: '' });
  assert.equal(a.of('welcome')[0].name, 'iAna/i');
  assert.equal(b.of('welcome')[0].name, 'Member 2');
  c.step();
  a.say({ ...stats, video: 'x', landmarks: [1] });
  const roster = host.of('roster').at(-1);
  assert.equal(roster.members.length, 2);
  assert.deepEqual(Object.keys(roster.members[0]).sort(), ['id', 'name', 'on', 'stats', 'updated']);
  assert.deepEqual(roster.members[0].stats, { status: 'good', issue: null, goodPct: 80, trackedSec: 120 });
  assert.equal(roster.members[1].stats, null);
  assert.ok(!JSON.stringify(host.sent).includes('landmarks'));
  assert.ok(!JSON.stringify(host.sent).includes('video'));
  assert.equal(room.status.members, 2);
});

test('invalid stats are ignored, oversize messages close the socket', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member' });
  c.step();
  a.say({ ...stats, goodPct: 500 });
  c.step();
  room.connect(new Sock(), { role: 'member' });
  assert.equal(host.of('roster').at(-1).members[0].stats, null);
  a.say('x'.repeat(2000));
  assert.equal(a.closed, 1009);
  const b = new Sock();
  room.connect(b, { role: 'member' });
  b.say('not json');
  assert.equal(b.closed, 1007);
});

test('stats closer than the minimum gap are ignored', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member' });
  c.step();
  a.say({ ...stats, goodPct: 10 });
  c.step(100);
  a.say({ ...stats, goodPct: 20 });
  c.step(2000);
  room.connect(new Sock(), { role: 'member' });
  assert.equal(host.of('roster').at(-1).members[0].stats.goodPct, 10);
  a.say({ ...stats, goodPct: 30 });
  c.step(2000);
  room.connect(new Sock(), { role: 'member' });
  assert.equal(host.of('roster').at(-1).members[0].stats.goodPct, 30);
});

test('a burst of messages is bounded by the token bucket', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member' });
  const seen = new Set<number>();
  for (let i = 0; i < 40; i++) {
    c.step(500);
    a.say({ ...stats, goodPct: i });
    a.say({ type: 'ping' });
  }
  for (const r of host.of('roster')) if (r.members[0]?.stats) seen.add(r.members[0].stats.goodPct);
  assert.ok(seen.size >= 6 && seen.size <= 27, String(seen.size));
  assert.equal(a.of('pong').length, 40);
});

test('roster updates are batched', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock();
  room.connect(host, { role: 'host' });
  const before = host.of('roster').length;
  for (let i = 0; i < 20; i++) room.connect(new Sock(), { role: 'member' });
  assert.ok(host.of('roster').length - before <= 1);
  room.close();
});

test('only the host can end the group, and members get notified', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member' });
  a.say({ type: 'state', state: { ended: true } });
  assert.equal(a.closed, null);
  host.say({ type: 'state', state: { prompt: 1 } });
  assert.equal(a.closed, null);
  host.say({ type: 'state', state: { ended: true } });
  assert.equal(a.of('state')[0].state.ended, true);
  assert.equal(a.closed, 4002);
  const late = new Sock();
  room.connect(late, { role: 'member' });
  assert.equal(late.closed, 4002);
  assert.equal(room.status.ended, true);
});

test('a second host replaces the first, members hear about host presence', () => {
  const room = createRoom();
  const h1 = new Sock(), a = new Sock(), h2 = new Sock();
  room.connect(h1, { role: 'host' });
  room.connect(a, { role: 'member' });
  assert.equal(a.of('welcome')[0].host, true);
  h1.close(1006);
  assert.equal(a.of('host').at(-1).on, false);
  room.connect(h2, { role: 'host' });
  assert.equal(a.of('host').at(-1).on, true);
  assert.equal(h2.of('roster').at(-1).members.length, 1);
  room.close();
});

test('an explicit leave removes the member from the roster, a dropped socket does not', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock(), b = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member', name: 'Ana' });
  room.connect(b, { role: 'member', name: 'Bo' });
  c.step();
  a.say({ type: 'leave' });
  assert.equal(a.closed, 1000);
  c.step();
  b.say(stats);
  assert.deepEqual(host.of('roster').at(-1).members.map((m: any) => m.name), ['Bo']);
  assert.equal(room.status.members, 1);
  const a2 = new Sock();
  room.connect(a2, { role: 'member', name: 'Ana' });
  c.step();
  b.say({ ...stats, goodPct: 50 });
  assert.deepEqual(host.of('roster').at(-1).members.map((m: any) => m.name), ['Bo', 'Ana']);
  const key = a2.of('welcome')[0].resume;
  a2.close(1000);
  const a3 = new Sock();
  room.connect(a3, { role: 'member', resume: key });
  assert.equal(room.status.members, 2, 'resume after a dropped socket keeps one row');
});

test('a member who leaves stays on the roster as offline and can resume', () => {
  const c = clock();
  const room = createRoom({ now: c.now });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member', name: 'Ana' });
  const key = a.of('welcome')[0].resume;
  c.step();
  a.say(stats);
  a.close(1000);
  c.step();
  room.connect(new Sock(), { role: 'member', name: 'Bo' });
  const roster = host.of('roster').at(-1);
  assert.equal(roster.members[0].on, false);
  assert.equal(roster.members[0].stats.goodPct, 80);
  const a2 = new Sock();
  room.connect(a2, { role: 'member', resume: key, name: 'Other' });
  assert.equal(a2.of('welcome')[0].id, a.of('welcome')[0].id);
  assert.equal(a2.of('welcome')[0].name, 'Ana');
  assert.equal(room.status.members, 2);
  const stale = new Sock();
  room.connect(stale, { role: 'member', resume: 'nope', name: 'New' });
  assert.equal(room.status.members, 3);
});

test('resuming from another tab replaces the old socket', () => {
  const room = createRoom();
  const a = new Sock(), a2 = new Sock();
  room.connect(a, { role: 'member' });
  room.connect(a2, { role: 'member', resume: a.of('welcome')[0].resume });
  assert.equal(a.closed, 4010);
  assert.equal(room.status.members, 1);
});

test('member limit, with offline members evicted first', () => {
  const room = createRoom({ maxMembers: 2 });
  const a = new Sock(), b = new Sock(), c = new Sock(), d = new Sock();
  room.connect(a, { role: 'member' });
  room.connect(b, { role: 'member' });
  room.connect(c, { role: 'member' });
  assert.equal(c.closed, 4008);
  a.close(1000);
  room.connect(d, { role: 'member' });
  assert.equal(d.closed, null);
  assert.equal(room.status.members, 2);
  assert.equal(room.status.full, true);
});

test('expiry closes everyone', () => {
  const room = createRoom();
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'member' });
  room.close(4001, 'Group expired');
  assert.equal(host.closed, 4001);
  assert.equal(a.closed, 4001);
});

test('unknown roles are refused', () => {
  const room = createRoom();
  const s = new Sock();
  assert.equal(room.connect(s, { role: 'player' }), false);
  assert.equal(s.closed, 4001);
});

test('goodPct counts good over judged seconds only', () => {
  const run = (kinds: EngineKind[]) => kinds.reduce(addSecond, emptyTally());
  assert.equal(goodPct(emptyTally()), 0);
  assert.equal(goodPct(run(['good', 'good', 'issue'])), 67);
  assert.equal(goodPct(run(['good', 'issue', 'issue'])), 33);
  assert.equal(goodPct(run(['good', 'away', 'unknown', 'calibrate', 'idle'])), 100);
  assert.equal(goodPct(run(['away', 'unknown'])), 0);
  assert.equal(goodPct(run(['issue'])), 0);
  const long = Array<EngineKind>(1000).fill('good').concat(Array<EngineKind>(1).fill('issue'));
  assert.equal(goodPct(run(long)), 100);
  assert.equal(run(['good', 'idle', 'away']).tracked, 2);
});

test('memberStats maps to the wire set and survives the room filter', () => {
  const t = ['good', 'issue', 'issue'].reduce((a, k) => addSecond(a, k as EngineKind), emptyTally());
  assert.deepEqual(memberStats(t, 'issue', 'forward'), { status: 'issue', issue: 'forward', goodPct: 33, trackedSec: 3 });
  assert.equal(memberStats(t, 'good', 'forward').issue, undefined);
  assert.equal(wireStatus('calibrate'), 'calibrating');
  assert.equal(wireStatus('idle'), 'paused');
  for (const k of ['calibrate', 'away', 'good', 'issue', 'unknown', 'idle'] as EngineKind[]) {
    assert.ok(cleanStats({ type: 'stats', ...memberStats(t, k, 'close') }), k);
  }
});

test('join links', () => {
  assert.equal(joinLink('ABCDE', { origin: 'https://x.test', pathname: '/app/' }), 'https://x.test/app/?join=ABCDE');
  assert.equal(readJoinCode({ search: '?join=abcde', hash: '' }), 'ABCDE');
  assert.equal(readJoinCode({ search: '', hash: '#join=ab-cde' }), 'ABCDE');
  assert.equal(readJoinCode({ search: '?join=ABCDO', hash: '' }), null);
  assert.equal(readJoinCode({ search: '', hash: '' }), null);
});
