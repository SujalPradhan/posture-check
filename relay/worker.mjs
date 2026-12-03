import { createRoom, newCode, newSecret, normalCode, validCode } from './room.mjs';

const json = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const error = (message, status = 400) => json({ error: message }, status);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (n) => n.toString(16).padStart(2, '0')).join('');

// A group often shares one IP, so joining is generous and creating a group is tight.
async function rate(env, request, kind) {
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const digest = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip)));
  const gate = await env.ROOMS.get(env.ROOMS.idFromName('rate:' + digest)).fetch('https://internal/rate', { method: 'POST', body: kind });
  return gate.ok;
}

async function route(request, env, url) {
  if (url.pathname === '/rooms') {
    if (request.method !== 'POST') return error('Not found.', 404);
    if (!(await rate(env, request, 'create'))) return error('Too many groups started. Please wait a bit.', 429);
    let response;
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = newCode(), stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      response = await stub.fetch('https://internal/init', { method: 'POST', body: JSON.stringify({ code, host: newSecret() }) });
      if (response.status !== 409) break;
    }
    return response;
  }
  const match = url.pathname.match(/^\/rooms\/([^/]+)\/(status|stream)$/);
  const code = normalCode(match?.[1]);
  if (!match || !validCode(code)) return error('That group code is not valid.', 404);
  const upgrade = request.headers.get('Upgrade') === 'websocket';
  if (match[2] === 'status' && request.method !== 'GET') return error('Not found.', 404);
  if (match[2] === 'stream' && !upgrade) return error('Expected a WebSocket.', 426);
  if (match[2] === 'stream' && url.searchParams.get('role') === 'member' && !(await rate(env, request, 'join'))) return error('Too many people joining at once. Try again in a moment.', 429);
  return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(new Request('https://internal/' + match[2] + url.search, request));
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = env.ALLOWED_ORIGINS.split(',');
    if (request.method === 'OPTIONS') {
      if (!allowed.includes(origin)) return error('This origin is not allowed.', 403);
      return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '3600', Vary: 'Origin' } });
    }
    if (!allowed.includes(origin)) return error('This origin is not allowed.', 403);
    let response;
    try { response = await route(request, env, new URL(request.url)); } catch { response = error('The connection service is temporarily unavailable.', 503); }
    if (response.status === 101) return response;
    const headers = new Headers(response.headers);
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
    return new Response(response.body, { status: response.status, headers });
  },
};

export class Room {
  constructor(state) {
    this.state = state;
    this.meta = null;
    this.room = createRoom();
    state.blockConcurrencyWhile(async () => { this.meta = (await state.storage.get('meta')) || null; });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/rate' && request.method === 'POST') {
      const kind = await request.text(), create = kind === 'create', windowMs = create ? 3600000 : 60000, limit = create ? 60 : 1200;
      const key = kind + ':' + Math.floor(Date.now() / windowMs);
      const allowed = await this.state.storage.transaction(async (tx) => {
        const n = (await tx.get(key)) || 0;
        if (n >= limit) return false;
        await tx.put(key, n + 1);
        return true;
      });
      await this.state.storage.setAlarm(Date.now() + 3700000);
      return json({ ok: allowed }, allowed ? 200 : 429);
    }
    if (url.pathname === '/init' && request.method === 'POST') {
      return this.state.blockConcurrencyWhile(async () => {
        if (this.meta) return error('Code already allocated.', 409);
        const input = await request.json();
        this.meta = { code: input.code, host: input.host, expiresAt: Date.now() + 6 * 3600000 };
        await this.state.storage.put('meta', this.meta);
        await this.state.storage.setAlarm(this.meta.expiresAt);
        return json({ code: this.meta.code, token: this.meta.host, expiresAt: this.meta.expiresAt });
      });
    }
    if (!this.meta || Date.now() >= this.meta.expiresAt) {
      if (url.pathname === '/stream' && request.headers.get('Upgrade') === 'websocket') return this.closedSocket(4001, 'Group ended');
      return error('That group is not running. Check the code with the host.', 404);
    }
    if (url.pathname === '/status' && request.method === 'GET') return json({ ...this.room.status, expiresAt: this.meta.expiresAt });
    if (url.pathname === '/stream' && request.headers.get('Upgrade') === 'websocket') {
      const role = url.searchParams.get('role');
      if (role === 'host') {
        if (url.searchParams.get('token') !== this.meta.host) return this.closedSocket(4001, 'Invalid connection');
      } else if (role !== 'member') return this.closedSocket(4001, 'Invalid connection');
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      this.room.connect(server, { role, name: url.searchParams.get('name'), team: url.searchParams.get('team'), resume: url.searchParams.get('resume') });
      return new Response(null, { status: 101, webSocket: client });
    }
    return error('Not found.', 404);
  }

  closedSocket(code, reason) {
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.close(code, reason);
    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm() {
    this.room.close(4001, 'Group expired');
    await this.state.storage.deleteAll();
    this.meta = null;
  }
}
