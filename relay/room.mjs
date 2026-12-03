export const MAX_MEMBERS = 200, MAX_MESSAGE = 512, MAX_NAME = 24, MAX_TRACKED_SEC = 172800;
const ROSTER_GAP_MS = 500, BUCKET_BURST = 6, BUCKET_PER_SEC = 1, STATS_GAP_MS = 500;
export const STATUSES = ['good', 'issue', 'away', 'calibrating', 'paused', 'unknown'];
export const ISSUES = ['close', 'forward', 'pitch', 'tilt', 'slouch', 'shoulderTilt', 'shrug', 'lean'];
const STATUS_SET = new Set(STATUSES), ISSUE_SET = new Set(ISSUES);

export function cleanName(value, fallback) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f<>&"']/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
  return name || fallback;
}

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Only a status code, an optional check id, a whole percentage and tracked seconds survive. */
export function cleanStats(p) {
  if (!isObject(p) || !STATUS_SET.has(p.status)) return null;
  if (typeof p.goodPct !== 'number' || !Number.isFinite(p.goodPct) || p.goodPct < 0 || p.goodPct > 100) return null;
  if (!Number.isInteger(p.trackedSec) || p.trackedSec < 0 || p.trackedSec > MAX_TRACKED_SEC) return null;
  const issue = p.status === 'issue' && ISSUE_SET.has(p.issue) ? p.issue : null;
  return { status: p.status, issue, goodPct: Math.round(p.goodPct), trackedSec: p.trackedSec };
}

/** The only thing a host may broadcast: the group has ended. */
export function cleanState(s) {
  if (!isObject(s) || s.ended !== true) return null;
  return { ended: true };
}

const randomKey = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');

/**
 * Fan-in only: members send aggregate status, the host receives a roster.
 * Works with Node ws sockets and Cloudflare WebSockets.
 */
export function createRoom({ maxMembers = MAX_MEMBERS, now = () => Date.now() } = {}) {
  const members = new Map(), bySocket = new Map();
  let host = null, counter = 0, ended = false, rosterTimer = null, rosterAt = -Infinity, rosterDirty = false;
  const send = (ws, p) => {
    if (ws?.readyState === 1 && (ws.bufferedAmount ?? 0) < 256 * 1024) ws.send(JSON.stringify({ v: 1, ...p }));
  };
  const roster = () => ({ type: 'roster', members: [...members.values()].map((m) => ({ id: m.id, name: m.name, on: !!m.ws, stats: m.stats, updated: m.updated })) });
  const pushRoster = () => {
    rosterDirty = false;
    rosterAt = now();
    send(host, roster());
  };
  // Bursts of joins and stats collapse into one roster message.
  const touchRoster = () => {
    if (!host) return;
    if (now() - rosterAt >= ROSTER_GAP_MS) { pushRoster(); return; }
    rosterDirty = true;
    if (!rosterTimer) rosterTimer = setTimeout(() => { rosterTimer = null; if (rosterDirty) pushRoster(); }, ROSTER_GAP_MS);
  };
  const hostPresence = (on) => { for (const m of members.values()) send(m.ws, { type: 'host', on }); };
  const evictOffline = () => {
    let oldest = null;
    for (const m of members.values()) if (!m.ws && (!oldest || m.seen < oldest.seen)) oldest = m;
    if (oldest) { members.delete(oldest.id); return true; }
    return false;
  };
  function parse(ws, raw) {
    const text = String(raw);
    if (text.length > MAX_MESSAGE) { ws.close(1009, 'Message too large'); return null; }
    let p;
    try { p = JSON.parse(text); } catch { ws.close(1007, 'Invalid JSON'); return null; }
    if (!isObject(p) || p.v !== 1 || typeof p.type !== 'string') return null;
    return p;
  }
  function endGroup() {
    ended = true;
    for (const m of members.values()) {
      send(m.ws, { type: 'state', state: { ended: true } });
      m.ws?.close(4002, 'Group ended');
    }
  }
  function connectHost(ws) {
    if (host && host !== ws) host.close(4010, 'Another host took over');
    host = ws;
    send(ws, { type: 'hello', role: 'host', ended });
    pushRoster();
    hostPresence(true);
    ws.addEventListener('message', ({ data }) => {
      if (host !== ws) return;
      const p = parse(ws, data);
      if (!p) return;
      if (p.type === 'ping') { send(ws, { type: 'pong' }); return; }
      if (p.type === 'state' && cleanState(p.state)) { endGroup(); pushRoster(); }
    });
    ws.addEventListener('close', () => { if (host === ws) { host = null; hostPresence(false); } });
    return true;
  }
  function connectMember(ws, { name, resume } = {}) {
    if (ended) { ws.close(4002, 'Group ended'); return false; }
    let member = null;
    if (typeof resume === 'string' && resume) for (const m of members.values()) if (m.key === resume) { member = m; break; }
    if (member) {
      if (member.ws && member.ws !== ws) { bySocket.delete(member.ws); member.ws.close(4010, 'Joined from another tab'); }
    } else {
      if (members.size >= maxMembers && !evictOffline()) { ws.close(4008, 'The group is full'); return false; }
      const n = counter++;
      member = { id: String(n + 1), name: cleanName(name, `Member ${n + 1}`), key: randomKey(), tokens: BUCKET_BURST, refill: now(), statsAt: -Infinity, seen: now(), updated: null, stats: null, ws: null };
      members.set(member.id, member);
    }
    member.ws = ws;
    member.seen = now();
    bySocket.set(ws, member);
    send(ws, { type: 'welcome', id: member.id, name: member.name, resume: member.key, host: !!host });
    touchRoster();
    ws.addEventListener('message', ({ data }) => {
      if (bySocket.get(ws) !== member) return;
      if (typeof data === 'string' && data.length <= 64 && /"type":\s*"leave"/.test(data)) {
        const p = parse(ws, data);
        if (p?.type === 'leave') {
          bySocket.delete(ws);
          members.delete(member.id);
          member.ws = null;
          ws.close(1000, 'Left');
          touchRoster();
          return;
        }
      }
      const t = now();
      member.tokens = Math.min(BUCKET_BURST, member.tokens + ((t - member.refill) / 1000) * BUCKET_PER_SEC);
      member.refill = t;
      const p = parse(ws, data);
      if (!p) return;
      if (p.type === 'ping') { send(ws, { type: 'pong' }); return; }
      if (p.type !== 'stats' || t - member.statsAt < STATS_GAP_MS || member.tokens < 1) return;
      const stats = cleanStats(p);
      if (!stats) return;
      member.tokens--;
      member.statsAt = t;
      member.seen = t;
      member.updated = t;
      member.stats = stats;
      touchRoster();
    });
    ws.addEventListener('close', () => {
      if (bySocket.get(ws) === member) { bySocket.delete(ws); member.ws = null; member.seen = now(); touchRoster(); }
    });
    return true;
  }
  function connect(ws, { role, name, resume } = {}) {
    if (role === 'host') return connectHost(ws);
    if (role === 'member') return connectMember(ws, { name, resume });
    ws.close(4001, 'Invalid connection');
    return false;
  }
  return {
    connect,
    get status() {
      let online = 0;
      for (const m of members.values()) if (m.ws) online++;
      return { members: members.size, online, host: !!host, full: members.size >= maxMembers, ended };
    },
    close(code = 1001, reason = 'Group closed') {
      if (rosterTimer) { clearTimeout(rosterTimer); rosterTimer = null; }
      for (const ws of [host, ...[...members.values()].map((m) => m.ws)]) ws?.close(code, reason);
    },
  };
}

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normalCode = (value) => String(value ?? '').toUpperCase().replace(/[-\s]/g, '');
export const validCode = (value) => /^[A-HJ-NP-Z2-9]{5}$/.test(value);
export const newCode = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(5)), (n) => CODE_ALPHABET[n & 31]).join('');
export const newSecret = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (n) => n.toString(16).padStart(2, '0')).join('');
