import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { WebSocketServer } from 'ws';
import { createRoom, newCode, newSecret, normalCode, validCode } from './room.mjs';

export const LOCAL_PORT = 8788;
const EXPIRY_MS = 6 * 3600000;
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

/** Node twin of the Cloudflare relay: same room module, same routes, local origins only. */
export function startRelay({ port = LOCAL_PORT, host = '127.0.0.1' } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 }), rooms = new Map();
  const reply = (res, status, data, origin) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
    res.end(JSON.stringify(data));
  };
  const find = (code) => {
    const name = normalCode(code), room = validCode(name) ? rooms.get(name) : null;
    if (room && Date.now() >= room.expiresAt) { room.room.close(4001, 'Group ended'); rooms.delete(name); return null; }
    return room ?? null;
  };
  const server = createServer((req, res) => {
    const origin = req.headers.origin ?? '';
    if (!LOCAL_ORIGIN.test(origin)) { res.writeHead(403); res.end('{"error":"This origin is not allowed."}'); return; }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' });
      res.end();
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/rooms' && req.method === 'POST') {
      let code;
      do code = newCode(); while (rooms.has(code));
      const room = { code, token: newSecret(), room: createRoom(), expiresAt: Date.now() + EXPIRY_MS };
      rooms.set(code, room);
      reply(res, 200, { code, token: room.token, expiresAt: room.expiresAt }, origin);
      return;
    }
    const match = url.pathname.match(/^\/rooms\/([^/]+)\/status$/);
    if (match && req.method === 'GET') {
      const room = find(match[1]);
      if (!room) reply(res, 404, { error: 'That group is not running. Check the code with the host.' }, origin);
      else reply(res, 200, { ...room.room.status, expiresAt: room.expiresAt }, origin);
      return;
    }
    reply(res, 404, { error: 'Not found.' }, origin);
  });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost'), match = url.pathname.match(/^\/rooms\/([^/]+)\/stream$/);
    if (!match || !LOCAL_ORIGIN.test(req.headers.origin ?? '')) { socket.destroy(); return; }
    const role = url.searchParams.get('role'), room = find(match[1]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!room || !['host', 'member'].includes(role) || (role === 'host' && url.searchParams.get('token') !== room.token)) { ws.close(4001, 'Invalid connection'); return; }
      room.room.connect(ws, { role, name: url.searchParams.get('name'), resume: url.searchParams.get('resume') });
    });
  });
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        close() { for (const r of rooms.values()) r.room.close(); wss.close(); server.close(); server.closeAllConnections(); },
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const relay = await startRelay({ port: Number(process.env.RELAY_PORT ?? LOCAL_PORT) });
  console.log(`group relay listening http://localhost:${relay.port}`);
  const stop = () => { relay.close(); setTimeout(() => process.exit(0), 500).unref(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
