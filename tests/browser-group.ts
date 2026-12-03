import { createServer, type Server } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import assert from 'node:assert/strict';
import type { Frame } from '../src/core/types.ts';
import { frame, jitter, rng, upright, type FrameOpts, type Person } from './fixtures.ts';
import WebSocket from 'ws';
import { startRelay } from '../relay/local.mjs';

const DIST = join(import.meta.dirname, '..', 'dist');
const SHOTS = resolve(process.env.POSTURE_GROUP_SHOTS ?? './test-output/group');
mkdirSync(SHOTS, { recursive: true });

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

function serve(): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    const file = join(DIST, path === '/' ? 'index.html' : path);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, port: (server.address() as { port: number }).port })));
}

const STUBS = `
  window.__speech = 0; window.__notes = []; window.__audio = 0;
  try { Object.defineProperty(window, 'speechSynthesis', { value: { speak() { window.__speech++; }, cancel() {}, getVoices() { return []; }, addEventListener() {} }, configurable: true }); } catch {}
  class N { constructor(t, o) { window.__notes.push({ t, o }); } static requestPermission() { return Promise.resolve('granted'); } }
  N.permission = 'granted';
  window.Notification = N;
  window.AudioContext = class { constructor() { window.__audio++; } };
`;

let failures = 0;
let checks = 0;
const results: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  checks++;
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    failures++;
    results.push(`FAIL ${name}\n     ${String((e as Error).message).split('\n').slice(0, 6).join('\n     ')}`);
  }
}

async function until(fn: () => Promise<boolean>, ms: number, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`${what} not met within ${ms} ms`);
}

interface Tab { ctx: BrowserContext; page: Page; errors: string[]; sent: string[]; sockets: string[]; requests: string[] }

async function open(browser: Browser, url: string, w: number, h: number): Promise<Tab> {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, permissions: ['clipboard-read', 'clipboard-write'] });
  await ctx.addInitScript(STUBS);
  const page = await ctx.newPage();
  const tab: Tab = { ctx, page, errors: [], sent: [], sockets: [], requests: [] };
  page.on('pageerror', (e) => tab.errors.push(String(e)));
  page.on('request', (r) => tab.requests.push(r.url()));
  page.on('websocket', (ws) => {
    tab.sockets.push(ws.url());
    ws.on('framesent', (f) => tab.sent.push(String(f.payload)));
  });
  await page.goto(url);
  return tab;
}

async function inject(page: Page, frames: Frame[]) {
  return page.evaluate((fs) => {
    let kind = '';
    for (const f of fs) kind = (window as any).__pc.inject(f).status.kind;
    return kind;
  }, frames);
}

class Clock {
  t = 1000;
  seq(seconds: number, fps: number, at: (ms: number) => Person | [Person, FrameOpts], seed = 11): Frame[] {
    const r = rng(seed);
    const out: Frame[] = [];
    const dt = 1000 / fps;
    for (let ms = dt; ms <= seconds * 1000 + 1; ms += dt) {
      const v = at(ms);
      const [p, o] = Array.isArray(v) ? v : [v, {}];
      out.push(frame(this.t + ms, jitter(p, r), o));
    }
    this.t += seconds * 1000;
    return out;
  }
}

const ALLOWED_KEYS = new Set(['v', 'type', 'status', 'issue', 'goodPct', 'trackedSec']);
const STATUSES = new Set(['good', 'issue', 'away', 'calibrating', 'paused', 'unknown']);

const board = (page: Page) => page.$$eval('#board .member', (els) => els.map((e) => ({
  name: e.querySelector('.m-name')!.textContent!,
  pill: e.querySelector('.m-pill')!.textContent!.trim(),
  pct: e.querySelector('.m-pct strong')!.textContent!,
  time: e.querySelector('.m-time strong')!.textContent!,
  on: (e as HTMLElement).dataset.on,
})));

async function calibrate(tab: Tab, clk: Clock) {
  await inject(tab.page, clk.seq(0.4, 5, () => upright()));
  await tab.page.click('#btn-calibrate');
  await inject(tab.page, clk.seq(11, 5, () => upright()));
  assert.equal(await inject(tab.page, clk.seq(1, 5, () => upright())), 'good');
}

async function main() {
  const { server, port } = await serve();
  const relay = await startRelay({ port: 0 });
  const url = `http://127.0.0.1:${port}/`;
  const relayBase = `http://127.0.0.1:${relay.port}`;
  const viaRelay = (extra = '') => `${url}?relay=${encodeURIComponent(relayBase)}${extra}`;
  const browser = await chromium.launch({
    headless: true,
    args: ['--mute-audio', '--host-resolver-rules=MAP posture.test 127.0.0.1', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const tabs: Tab[] = [];
  const track = (t: Tab) => (tabs.push(t), t);
  try {
    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      const size = `${w}x${h}`;
      const shot = (tab: Tab, name: string, full = false) => tab.page.waitForTimeout(700).then(() => tab.page.screenshot({ path: `${SHOTS}/${name}-${size}.png`, fullPage: full }));
      const noOverflow = async (tab: Tab, what: string) => assert.ok(await tab.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${what} fits ${size}`);
      let host!: Tab, ada!: Tab, ben!: Tab;
      let code = '';
      const clkA = new Clock(), clkB = new Clock();

      await step(`${size} host starts a group and sees QR, code and link`, async () => {
        host = track(await open(browser, viaRelay('#group'), w, h));
        await host.page.waitForSelector('#group-start');
        assert.equal(await host.page.locator('#group-start').innerText(), 'Start a group');
        await host.page.click('#group-start');
        await host.page.waitForSelector('#group-host:visible');
        code = (await host.page.locator('#group-code').innerText()).trim();
        assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
        await host.page.waitForSelector('#group-qr svg');
        assert.equal(await host.page.locator('#group-link').innerText(), `${url}?join=${code}`);
        assert.match(await host.page.locator('#board-empty').innerText(), /Waiting for members/);
        await host.page.click('#group-copy');
        await host.page.waitForFunction(() => document.getElementById('group-copy')!.textContent === 'Copied');
        assert.equal(await host.page.evaluate(() => navigator.clipboard.readText()), `${url}?join=${code}`);
        await noOverflow(host, 'host');
        await shot(host, 'host-empty', true);
      });

      await step(`${size} member sees the join card and must give a name`, async () => {
        ada = track(await open(browser, viaRelay(`&join=${code}`), w, h));
        await ada.page.waitForSelector('#group-join:visible');
        assert.equal((await ada.page.locator('#group-join-title').innerText()).replace(/\s+/g, ' '), `Join group ${code}`);
        assert.match(await ada.page.locator('#group-join').innerText(), /Only your name, your posture status and % good are shared\. Your video never leaves this device\./);
        assert.equal(await ada.page.locator('#group-join-go').isDisabled(), true);
        assert.equal(await ada.page.evaluate(() => new URLSearchParams(location.search).has('join')), false, 'join code leaves the address bar');
        await noOverflow(ada, 'join card');
        await shot(ada, 'member-join-card', true);
        assert.deepEqual(ada.sent, [], 'nothing is sent before joining');
      });

      await step(`${size} members join and land on the first-run flow with a group bar`, async () => {
        await ada.page.fill('#group-name', 'Ada');
        await ada.page.click('#group-join-go');
        await ada.page.waitForSelector('#view-live:visible');
        await ada.page.waitForFunction((c) => /In group/.test(document.getElementById('group-bar-main')!.textContent!) && document.getElementById('group-bar-state')!.textContent === 'Connected' && document.getElementById('group-bar-main')!.textContent!.includes(c), code);
        assert.equal((await ada.page.locator('#group-bar').innerText()).replace(/\s+/g, ' ').includes(`In group ${code} as Ada`), true);
        assert.equal(await ada.page.locator('#guide').isVisible(), true, 'first-run guide shows');
        await noOverflow(ada, 'group bar');
        ben = track(await open(browser, viaRelay(`&join=${code}`), w, h));
        await ben.page.waitForSelector('#group-join:visible');
        await ben.page.fill('#group-name', 'Ben');
        await ben.page.press('#group-name', 'Enter');
        await ben.page.waitForSelector('#group-bar-state:text("Connected")');
        await calibrate(ada, clkA);
        await calibrate(ben, clkB);
        await ada.page.click('#guide-done');
        await ada.page.click('#banner-close').catch(() => undefined);
        await shot(ada, 'member-live');
      });

      await step(`${size} board shows both names, statuses and percentages, slouching first`, async () => {
        assert.equal(await inject(ben.page, clkB.seq(8, 5, () => ({ ...upright(), earDrop: 0.16 }))), 'issue');
        await ada.page.waitForTimeout(4500);
        await until(async () => {
          const rows = await board(host.page);
          return rows.length === 2 && rows[0].pill === 'Slouching' && rows[1].pill === 'Good' && /%/.test(rows[0].pct) && /%/.test(rows[1].pct);
        }, 20_000, 'board rows');
        const rows = await board(host.page);
        assert.deepEqual(rows.map((r) => r.name), ['Ben', 'Ada']);
        assert.equal(rows[1].pct, '100%');
        assert.ok(parseInt(rows[0].pct) <= 40, `slouching member has a low percentage, got ${rows[0].pct}`);
        assert.match(rows[1].time, /^\d+ s$/);
        assert.deepEqual(rows.map((r) => r.on), ['true', 'true']);
        const sum = await host.page.locator('#board-sum').innerText();
        assert.match(sum, /^2 of 2 online, group \d+% good$/);
        await noOverflow(host, 'host board');
        await shot(host, 'host-board', true);
      });

      await step(`${size} full screen board`, async () => {
        await host.page.click('#group-full');
        await host.page.waitForSelector('#group-stage.full');
        assert.equal(await host.page.locator('#group-full-text').innerText(), 'Exit full screen');
        assert.equal(await host.page.locator('#board .member').first().isVisible(), true);
        await shot(host, 'host-fullscreen');
        await host.page.keyboard.press('Escape');
        await host.page.waitForSelector('#group-stage:not(.full)');
      });

      await step(`${size} members send only allowed keys`, async () => {
        for (const t of [ada, ben]) {
          const frames = t.sent.map((p) => JSON.parse(p));
          assert.ok(frames.some((f) => f.type === 'stats'), 'stats were sent');
          for (const f of frames) {
            assert.ok(['stats', 'ping'].includes(f.type), `message type ${f.type}`);
            assert.deepEqual(Object.keys(f).filter((k) => !ALLOWED_KEYS.has(k)), [], 'extra keys');
            if (f.type === 'stats') {
              assert.ok(STATUSES.has(f.status));
              assert.ok(Number.isInteger(f.goodPct) && Number.isInteger(f.trackedSec));
              assert.ok(f.issue === undefined || typeof f.issue === 'string');
            }
          }
          assert.deepEqual(t.sockets.filter((u) => !u.startsWith(`ws://127.0.0.1:${relay.port}/rooms/`)), []);
        }
      });

      await step(`${size} member reload rejoins as the same member`, async () => {
        await ada.page.reload();
        await ada.page.waitForFunction(() => document.getElementById('group-bar-state')?.textContent === 'Connected');
        assert.equal((await ada.page.locator('#group-bar').innerText()).replace(/\s+/g, ' ').includes(`In group ${code} as Ada`), true);
        await until(async () => {
          const rows = await board(host.page);
          return rows.length === 2 && rows.every((r) => r.on === 'true');
        }, 15_000, 'both members online after reload');
        assert.deepEqual((await board(host.page)).map((r) => r.name).sort(), ['Ada', 'Ben']);
      });

      await step(`${size} host reload keeps the group`, async () => {
        await host.page.reload();
        await host.page.waitForSelector('.tab[data-view="group"]');
        await host.page.click('.tab[data-view="group"]');
        await host.page.waitForSelector('#group-host:visible');
        assert.equal((await host.page.locator('#group-code').innerText()).trim(), code);
        await until(async () => (await board(host.page)).length === 2, 15_000, 'roster after host reload');
      });

      await step(`${size} End group asks first, then reaches members`, async () => {
        await host.page.click('#group-end');
        await host.page.waitForSelector('#group-confirm:visible');
        await host.page.click('#group-end-no');
        assert.equal(await host.page.locator('#group-confirm').isVisible(), false);
        assert.equal(await host.page.locator('#group-host').isVisible(), true);
        await host.page.click('#group-end');
        await host.page.click('#group-end-yes');
        await host.page.waitForSelector('#group-home:visible');
        for (const t of [ada, ben]) {
          await t.page.waitForFunction(() => /ended/.test(document.getElementById('group-bar-state')?.textContent ?? ''), null, { timeout: 15_000 });
        }
        await ada.page.click('#group-leave');
        await ada.page.waitForSelector('#group-bar', { state: 'hidden' });
        await host.page.reload();
        await host.page.waitForSelector('#group-start:visible');
        assert.equal(await host.page.locator('#group-host').isVisible(), false, 'an ended group is not restored');
      });

      for (const t of tabs.splice(0)) await t.ctx.close();
    }

    await step('member sees Host offline, and Leave drops the membership for good', async () => {
      const hostTab = track(await open(browser, viaRelay('#group'), 1280, 800));
      await hostTab.page.click('#group-start');
      await hostTab.page.waitForSelector('#group-host:visible');
      const code = (await hostTab.page.locator('#group-code').innerText()).trim();
      const hostToken = JSON.parse(await hostTab.page.evaluate(() => sessionStorage.getItem('posture-group-host')!)).token as string;
      let host2!: Tab;
      const cy = track(await open(browser, viaRelay(`&join=${code}`), 390, 844));
      await cy.page.fill('#group-name', 'Cy');
      await cy.page.click('#group-join-go');
      await cy.page.waitForSelector('#group-bar-state:text("Connected")');
      await hostTab.ctx.close();
      await cy.page.waitForSelector('#group-bar-state:text("Host offline")', { timeout: 15_000 });
      await cy.page.screenshot({ path: `${SHOTS}/member-host-offline-390x844.png` });
      await cy.page.click('#group-leave');
      await cy.page.waitForSelector('#group-bar', { state: 'hidden' });
      host2 = track(await open(browser, viaRelay('#group'), 1280, 800));
      await host2.page.evaluate(([c, t]) => sessionStorage.setItem('posture-group-host', JSON.stringify({ code: c, token: t, expiresAt: Date.now() + 3600000 })), [code, hostToken]);
      await host2.page.reload();
      await until(async () => (await board(host2.page)).length === 0, 10_000, 'roster empty after Leave');
      const again = track(await open(browser, viaRelay(`&join=${code}`), 390, 844));
      await again.page.fill('#group-name', 'Cy');
      await again.page.click('#group-join-go');
      await again.page.waitForSelector('#group-bar-state:text("Connected")');
      await until(async () => (await board(host2.page)).length === 1, 10_000, 'one row for Cy after rejoin');
      assert.deepEqual((await board(host2.page)).map((r) => r.name), ['Cy']);
      await again.ctx.close();
      await host2.ctx.close();
      await cy.page.waitForSelector('#group-home:visible');
      await cy.page.reload();
      await cy.page.waitForSelector('#group-home:visible', { state: 'attached' }).catch(() => undefined);
      assert.equal(await cy.page.locator('#group-bar').isVisible(), false, 'a reload does not rejoin after Leave');
      const sockets = cy.sockets.length;
      await cy.page.waitForTimeout(1500);
      assert.equal(cy.sockets.length, sockets, 'no reconnect after Leave');
      await cy.ctx.close();
    });

    await step('a full group says so on the join card', async () => {
      const made = await fetch(`${relayBase}/rooms`, { method: 'POST', headers: { Origin: 'http://127.0.0.1' } }).then((r) => r.json()) as { code: string };
      const socks: WebSocket[] = [];
      let welcomed = 0;
      for (let i = 0; i < 200; i++) {
        const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/rooms/${made.code}/stream?role=member&name=m${i}`, { headers: { Origin: 'http://127.0.0.1' } });
        ws.on('message', (d) => { if (String(d).includes('"welcome"')) welcomed++; });
        ws.on('error', () => undefined);
        socks.push(ws);
      }
      try {
        await until(async () => welcomed === 200, 20_000, '200 members joined');
        const late = track(await open(browser, viaRelay(`&join=${made.code}`), 390, 844));
        await late.page.waitForFunction(() => /full/.test(document.getElementById('group-join-msg')!.textContent!), null, { timeout: 15_000 });
        await late.page.fill('#group-name', 'Late');
        await late.page.click('#group-join-go');
        await late.page.waitForFunction(() => /full/.test(document.getElementById('group-bar-state')?.textContent ?? '') || /full/.test(document.getElementById('group-home-msg')?.textContent ?? '') || /full/.test(document.getElementById('group-join-msg')?.textContent ?? ''), null, { timeout: 15_000 });
        await late.page.screenshot({ path: `${SHOTS}/group-full-390x844.png` });
        await late.ctx.close();
      } finally {
        for (const ws of socks) ws.terminate();
      }
    });

    await step('solo page makes no relay requests, even with the relay running', async () => {
      const solo = track(await open(browser, viaRelay(), 1280, 800));
      const clk = new Clock();
      await solo.page.waitForFunction(() => !!(window as any).__pc);
      await calibrate(solo, clk);
      await solo.page.click('.tab[data-view="group"]');
      await solo.page.waitForSelector('#group-home:visible');
      await solo.page.waitForTimeout(3500);
      await solo.page.click('.tab[data-view="live"]');
      await solo.page.waitForTimeout(1500);
      const toRelay = solo.requests.filter((u) => u.includes(`:${relay.port}`) || u.includes(':8788') || u.includes('/rooms'));
      assert.deepEqual(toRelay, []);
      assert.deepEqual(solo.sockets, []);
      assert.deepEqual(solo.errors, []);
      await solo.ctx.close();
    });

    await step('typed codes: bad shape, unknown code and unreachable relay give plain errors', async () => {
      const t = track(await open(browser, viaRelay('#group'), 390, 844));
      await t.page.fill('#group-code-input', 'AB');
      await t.page.click('#group-code-go');
      assert.match(await t.page.locator('#group-home-msg').innerText(), /group code did not work/);
      await t.page.fill('#group-code-input', 'zzzzz');
      await t.page.click('#group-code-go');
      await t.page.waitForSelector('#group-join:visible');
      await t.page.waitForFunction(() => /did not work/.test(document.getElementById('group-join-msg')!.textContent!));
      assert.equal(await t.page.locator('#group-join-go').isDisabled(), true);
      await t.ctx.close();
      const u = track(await open(browser, `${url}?relay=${encodeURIComponent('http://127.0.0.1:1')}#group`, 390, 844));
      await u.page.fill('#group-code-input', 'ABCDE');
      await u.page.click('#group-code-go');
      await u.page.waitForFunction(() => /Could not reach the group service/.test(document.getElementById('group-join-msg')!.textContent!));
      await u.ctx.close();
    });

    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`groups unavailable ${w}x${h}`, async () => {
        const t = track(await open(browser, `http://posture.test:${port}/#group`, w, h));
        await t.page.waitForSelector('#group-off:visible');
        assert.match(await t.page.locator('#group-off').innerText(), /Group sessions are not available on this site yet\./);
        for (const id of ['group-start', 'group-home', 'group-join', 'group-host']) assert.equal(await t.page.locator(`#${id}`).isVisible(), false, id);
        await t.page.click('.tab[data-view="live"]');
        assert.equal(await t.page.locator('#view-live').isVisible(), true);
        await t.page.click('.tab[data-view="group"]');
        await t.page.waitForTimeout(800);
        assert.deepEqual(t.requests.filter((r) => !r.startsWith(`http://posture.test:${port}/`)), []);
        assert.deepEqual(t.sockets, []);
        await t.page.screenshot({ path: `${SHOTS}/groups-unavailable-${w}x${h}.png`, fullPage: true });
        await t.ctx.close();
      });
    }

    await step('no page errors', async () => {
      assert.deepEqual(tabs.flatMap((t) => t.errors), []);
    });
  } finally {
    await browser.close();
    relay.close();
    server.close();
  }
  console.log(results.join('\n'));
  console.log(failures ? `\n${failures} of ${checks} group check(s) failed` : `\nall ${checks} group checks passed`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
