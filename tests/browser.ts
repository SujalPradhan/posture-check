import { createServer, type Server } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import assert from 'node:assert/strict';
import type { Frame } from '../src/core/types.ts';
import { closer, frame, jitter, rng, upright, type FrameOpts, type Person } from './fixtures.ts';
import { afternoonSession, at, minute, run } from './synthetic.ts';

const DIST = join(import.meta.dirname, '..', 'dist');
const SHOTS = resolve(process.env.POSTURE_SHOTS ?? './test-output');
const REPORT_SHOTS = resolve(process.env.POSTURE_REPORT_SHOTS ?? join(SHOTS, 'report'));
const CHART_SHOTS = resolve(process.env.POSTURE_CHART_SHOTS ?? join(SHOTS, 'chart'));
const PROFILE_SHOTS = resolve(process.env.POSTURE_PROFILE_SHOTS ?? join(SHOTS, 'profile'));
const DEMO_SHOTS = resolve(process.env.POSTURE_DEMO_SHOTS ?? join(SHOTS, 'demo'));
mkdirSync(SHOTS, { recursive: true });
mkdirSync(REPORT_SHOTS, { recursive: true });
mkdirSync(DEMO_SHOTS, { recursive: true });
mkdirSync(PROFILE_SHOTS, { recursive: true });
mkdirSync(CHART_SHOTS, { recursive: true });

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff',
};

function serve(): Promise<{ server: Server; url: string; hits: string[] }> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    let file = join(DIST, path === '/' ? 'index.html' : path);
    if (!existsSync(file) || statSync(file).isDirectory()) {
      res.statusCode = 404;
      res.end('not found');
      return;
    }
    hits.push(path);
    res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
    createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/`, hits })));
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
const results: string[] = [];
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    failures++;
    results.push(`FAIL ${name}\n     ${String((e as Error).message).split('\n').slice(0, 6).join('\n     ')}`);
  }
}

async function until(fn: () => Promise<boolean>, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`condition not met within ${ms} ms`);
}

const text = (p: Page, sel: string) => p.locator(sel).first().innerText();
const heroText = (p: Page) => text(p, '#hero-text');
const openSettings = async (p: Page) => {
  if ((await p.locator('#settings-sheet').getAttribute('data-open')) !== 'true') await p.click('#btn-settings');
  await p.waitForSelector('#settings-sheet[data-open="true"]');
};
const closeSettings = async (p: Page) => {
  if ((await p.locator('#settings-sheet').getAttribute('data-open')) === 'true') await p.click('#settings-close');
  await p.waitForSelector('#settings-sheet[data-open="false"]', { state: 'attached' });
  await p.waitForSelector('#settings-sheet', { state: 'hidden' });
};
const startCam = (p: Page) => p.locator('#guide-start:visible, #btn-camera:visible').first().click();
const seg = (id: string, v: string) => `#${id} [data-value="${v}"]`;
const segOn = (p: Page, id: string) => p.locator(`#${id} [aria-checked="true"]`).getAttribute('data-value');

async function ctxFor(browser: Browser, url: string, opts: { camera?: boolean; width?: number; height?: number; now?: Date; init?: string } = {}) {
  const ctx = await browser.newContext({
    viewport: { width: opts.width ?? 1280, height: opts.height ?? 900 },
    permissions: opts.camera ? ['camera'] : ['clipboard-read', 'clipboard-write'],
    acceptDownloads: true,
  });
  if (opts.camera) ctx.setDefaultTimeout(90_000);
  await ctx.addInitScript(STUBS);
  if (opts.init) await ctx.addInitScript(opts.init);
  if (opts.now) await ctx.clock.setFixedTime(opts.now);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => void d.accept());
  await page.goto(url);
  return { ctx, page, errors };
}

/** Feeds frames to the page hook and returns the last snapshot summary. */
async function inject(page: Page, frames: Frame[]) {
  return page.evaluate((fs) => {
    let s: any;
    const events: any[] = [];
    for (const f of fs) {
      s = (window as any).__pc.inject(f);
      events.push(...s.events);
    }
    return { events, kind: s.status.kind, text: s.status.text, timers: s.timers, eyes: s.eyes, calibration: s.calibration, checks: s.checks.map((c: any) => [c.id, c.status]) };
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

async function main() {
  const { server, url, hits } = await serve();
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    // 1. Page load and static structure
    await step('page loads with privacy note, 8 check cards and defaults', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url);
      assert.equal(await page.title(), 'Posture check');
      assert.match(await text(page, '#privacy'), /never leaves|stays on this device/i);
      assert.equal(await page.locator('.check').count(), 8);
      assert.equal(await heroText(page), 'Camera is off');
      for (const id of ['guide-sample', 'guide-play']) assert.equal(await page.locator(`#${id}`).isVisible(), true, `${id} shows in the stepper`);
      for (const id of ['btn-sample', 'btn-play-session']) assert.equal(await page.evaluate((i) => !document.getElementById(i)!.hidden, id), true, `${id} is offered before calibration`);
      assert.equal(await page.locator('#opt-overlay').isChecked(), false);
      assert.equal(await page.locator('#set-sounds').isChecked(), false);
      assert.equal(await page.locator('#set-sens').inputValue(), '1');
      assert.equal(await segOn(page, 'set-fps'), '5');
      assert.deepEqual(errors, []);
      await page.screenshot({ path: `${SHOTS}/01-idle.png`, fullPage: true });
      await ctx.close();
    });

    // 2. Real fake-camera frames through the models
    await step('camera permission flow, models load, detection runs on real frames', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url, { camera: true });
      hits.length = 0;
      await startCam(page);
      await page.waitForFunction(() => (window as any).__pc.state().camState === 'on', null, { timeout: 90_000 });
      await page.waitForFunction(() => (window as any).__pc.state().frames >= 5, null, { timeout: 90_000 });
      const st = await page.evaluate(() => (window as any).__pc.state());
      assert.ok(['GPU', 'CPU'].includes(st.delegate), st.delegate);
      for (const m of ['face_landmarker.task', 'pose_landmarker_lite.task', 'hand_landmarker.task']) assert.ok(hits.some((h) => h.endsWith(m)), `${m} not requested`);
      assert.ok(hits.some((h) => h.includes('vision_wasm')));
      assert.equal(await page.locator('#video-wrap.live').count(), 1);
      assert.match(await text(page, '#btn-camera'), /Stop camera/);
      assert.match(await text(page, '#cam-info'), /(GPU|CPU), \d+ fps/);
      const hero = await heroText(page);
      assert.ok(['Calibrate to start', 'Away'].includes(hero), hero);
      // frame rate is around 5 per second
      const mark = () => page.evaluate(() => [(window as any).__pc.state().frames, performance.now()]);
      const a = await mark();
      await page.waitForTimeout(4000);
      const b = await mark();
      const fps = ((b[0] - a[0]) * 1000) / (b[1] - a[1]);
      assert.ok(fps > 2 && fps < 9, `fps ${fps}`);
      results.push(`     real-frame rate ${fps.toFixed(1)} fps, delegate ${st.delegate}, hero "${hero}"`);

      // hidden tab keeps sampling at about 1 fps
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(1500);
      const h0 = await mark();
      await page.waitForTimeout(5000);
      const h1 = await mark();
      const hfps = ((h1[0] - h0[0]) * 1000) / (h1[1] - h0[1]);
      assert.ok(hfps >= 0.5 && hfps <= 1.6, `hidden fps ${hfps}`);
      results.push(`     hidden-tab rate ${hfps.toFixed(1)} fps`);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });

      await page.click('#btn-camera');
      assert.equal(await heroText(page), 'Camera is off');
      assert.equal(await page.evaluate(() => (document.getElementById('video') as HTMLVideoElement).srcObject), null);
      await page.screenshot({ path: `${SHOTS}/02-camera-stopped.png`, fullPage: true });
      assert.deepEqual(errors, []);
      assert.equal(await page.evaluate(() => (window as any).__audio), 0);
      await ctx.close();
    });

    await step('denied camera permission shows a clear message', async () => {
      const { ctx, page } = await ctxFor(browser, url);
      await page.evaluate(() => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('no', 'NotAllowedError'));
      });
      await startCam(page);
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Camera blocked');
      assert.match(await text(page, '#hero-sub'), /Allow camera access/);
      assert.match(await text(page, '#btn-camera'), /Start camera/);
      await ctx.close();
    });

    await step('spot check mode samples briefly and turns the camera off', async () => {
      const { ctx, page } = await ctxFor(browser, url, { camera: true });
      await openSettings(page);
      await page.click(seg('set-mode', 'spot'));
      await closeSettings(page);
      await startCam(page);
      await page.waitForFunction(() => (window as any).__pc.state().camState === 'on' && !!(document.getElementById('video') as HTMLVideoElement).srcObject, null, { timeout: 90_000 });
      await page.waitForFunction(() => (window as any).__pc.state().camState === 'sleeping', null, { timeout: 30_000 });
      assert.equal(await page.evaluate(() => (document.getElementById('video') as HTMLVideoElement).srcObject), null);
      assert.match(await text(page, '#cam-info'), /Next check in \d+:\d\d/);
      const n = await page.evaluate(() => (window as any).__pc.state().frames);
      assert.ok(n >= 10 && n <= 70, `sample frames ${n}`);
      await page.screenshot({ path: `${SHOTS}/03-spot-check.png`, fullPage: true });
      await ctx.close();
    });

    // 3. Injected landmark frames, full journey
    const { ctx, page, errors } = await ctxFor(browser, url);
    const clk = new Clock();
    const shot = (name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

    await step('calibration through the UI', async () => {
      await inject(page, clk.seq(0.2, 5, () => upright()));
      assert.equal(await page.locator('#btn-calibrate').isEnabled(), true);
      await page.click('#btn-calibrate');
      const mid = await inject(page, clk.seq(5, 5, () => upright()));
      assert.equal(mid.kind, 'calibrate');
      assert.equal(await heroText(page), 'Calibrating');
      assert.equal(await page.locator('#guide-ring').isVisible(), true);
      assert.equal(await text(page, '#calib-hint'), 'Calibrate while looking at the screen you use most.');
      await shot('04-calibrating');
      const end = await inject(page, clk.seq(6, 5, () => upright()));
      assert.equal(end.calibration.state, 'ready');
      assert.equal(end.kind, 'good');
      assert.equal(await heroText(page), 'Looking good');
      const base = await page.evaluate(() => localStorage.getItem('pc.baseline.v1'));
      assert.ok(base && JSON.parse(base).n >= 35);
      assert.equal(await page.locator('#btn-calibrate').innerText(), 'Recalibrate');
      for (const id of ['btn-sample', 'btn-play-session']) assert.equal(await page.locator(`#${id}`).isVisible(), false, `${id} hidden once calibrated`);
      await inject(page, clk.seq(4, 5, () => upright()));
      await shot('05-good');
    });

    await step('slouch raises an alert and a banner', async () => {
      const s = await inject(page, clk.seq(8, 5, () => ({ ...upright(), earDrop: 0.16 })));
      assert.equal(s.kind, 'issue');
      assert.equal(await heroText(page), 'You are slouching');
      assert.equal(await page.locator('#banner').isVisible(), true);
      assert.match(await text(page, '#banner-text'), /slouching/);
      assert.equal(await page.locator('#check-slouch').getAttribute('data-status'), 'alert');
      assert.equal(await page.locator('#check-tilt').getAttribute('data-status'), 'ok');
      const lay = await page.evaluate(() => {
        const b = document.getElementById('banner')!.getBoundingClientRect();
        const main = document.getElementById('main')!.getBoundingClientRect();
        return { pos: getComputedStyle(document.getElementById('bars')!).position, bannerBottom: b.bottom, mainTop: main.top };
      });
      assert.equal(lay.pos, 'sticky');
      assert.ok(lay.mainTop >= lay.bannerBottom - 1, `banner covers content: main ${lay.mainTop} banner ${lay.bannerBottom}`);
      await shot('06-slouch');
      const g = await inject(page, clk.seq(6, 5, () => upright()));
      assert.equal(g.kind, 'good');
      await page.click('#banner-close').catch(() => undefined);
    });

    await step('too close raises an alert and shows an approximate distance', async () => {
      const s = await inject(page, clk.seq(8, 5, () => closer(upright(), 1.4)));
      assert.equal(s.kind, 'issue');
      assert.equal(await heroText(page), 'You are sitting too close to the screen');
      assert.equal(await page.locator('#check-close').getAttribute('data-status'), 'alert');
      assert.notEqual(await page.locator('#check-shrug').getAttribute('data-status'), 'alert');
      assert.notEqual(await page.locator('#check-slouch').getAttribute('data-status'), 'alert');
      assert.match(await text(page, '#eye-stats'), /about \d+ cm/);
      assert.match(await text(page, '#eye-stats'), /Approximate/);
      await shot('07-too-close');
      await inject(page, clk.seq(6, 5, () => upright()));
    });

    await step('landmarks hidden shows Cannot assess and no alert', async () => {
      const s = await inject(page, clk.seq(10, 5, () => [{ ...upright(), earDrop: 0.2 }, { noPose: true }]));
      assert.notEqual(s.kind, 'issue');
      assert.equal(await page.locator('#check-slouch .check-value').innerText(), 'Cannot assess');
      assert.equal(await page.locator('#check-slouch').getAttribute('data-status'), 'na');
      await shot('08-cannot-assess');
      await inject(page, clk.seq(6, 5, () => upright()));
    });

    await step('blinks, rate, stare nudge', async () => {
      const s = await inject(page, clk.seq(70, 5, (ms) => ({ ...upright(), blink: ms % 4000 < 230 ? 0.9 : 0.08 })));
      assert.ok(s.eyes.rate !== null && Math.abs(s.eyes.rate - 15) < 2.5, String(s.eyes.rate));
      assert.match(await text(page, '#eye-stats'), /Blinks per minute\s*1[3-7]/);
      const stare = await inject(page, clk.seq(14, 5, () => upright()));
      assert.ok(stare.eyes.stare);
      assert.ok(stare.events.some((e: any) => e.kind === 'stare'));
      await shot('09-eyes');
      await inject(page, clk.seq(2, 5, (ms) => ({ ...upright(), blink: ms < 250 ? 0.9 : 0.08 })));
    });

    await step('a break resets sitting time and is counted', async () => {
      const away: [Person, FrameOpts] = [upright(), { noFace: true, noPose: true }];
      const s = await inject(page, [...clk.seq(1, 1, () => away), ...clk.seq(60, 1, () => away), ...clk.seq(70, 1, () => away)]);
      assert.equal(s.kind, 'away');
      assert.equal(await heroText(page), 'Away');
      assert.equal(s.timers.breaks, 1);
      const back = await inject(page, clk.seq(5, 5, () => upright()));
      assert.ok(back.timers.sittingMs < 10_000);
      assert.equal((await page.evaluate(() => (window as any).__pc.state().today)).reduce((n: number, r: any) => n + r.breaks, 0), 1);
      await shot('10-break');
    });

    await step('overlay toggle draws landmarks', async () => {
      await openSettings(page);
      await page.check('#opt-overlay');
      await closeSettings(page);
      await inject(page, clk.seq(2, 5, () => upright()));
      const painted = await page.evaluate(() => {
        const c = document.getElementById('overlay') as HTMLCanvasElement;
        const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
        return n;
      });
      assert.ok(painted > 50, `painted ${painted}`);
      await shot('11-overlay');
      await openSettings(page);
      await page.uncheck('#opt-overlay');
      await closeSettings(page);
      await inject(page, clk.seq(1, 5, () => upright()));
      const after = await page.evaluate(() => {
        const c = document.getElementById('overlay') as HTMLCanvasElement;
        return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
      });
      assert.equal(after, false, 'overlay is cleared when switched off');
    });

    await step('20-20-20 prompts, verifies the look-away and completes', async () => {
      await inject(page, clk.seq(0.2, 5, () => upright()));
      clk.t += 20 * 60_000;
      const due = await inject(page, clk.seq(2, 5, () => upright()));
      assert.equal(due.timers.twentyPhase, 'due');
      assert.ok(due.events.some((e: any) => e.type === 'nudge' && e.kind === 'twenty' && /6 m away/.test(e.message)));
      assert.equal(await page.locator('#banner').isVisible(), true);
      assert.match(await text(page, '#timer-stats'), /Look away/);
      const part = await inject(page, clk.seq(8, 5, () => ({ ...upright(), yaw: 35 })));
      assert.ok(part.timers.twentyLookMs > 6000);
      assert.match(await text(page, '#timer-stats'), /s left/);
      const paused = await inject(page, clk.seq(5, 5, () => upright()));
      assert.equal(Math.round(paused.timers.twentyLookMs / 1000), Math.round(part.timers.twentyLookMs / 1000));
      await shot('12-twenty-countdown');
      const done = await inject(page, clk.seq(14, 5, () => ({ ...upright(), yaw: -35 })));
      assert.equal(done.timers.twentyDone, 1);
      assert.equal(done.timers.twentyPhase, 'waiting');
      assert.match(await text(page, '#timer-stats'), /1\d:\d\d/);
    });

    await step('sitting-time reminder uses the configured interval', async () => {
      await openSettings(page);
      await page.fill('#set-break', '30');
      await page.dispatchEvent('#set-break', 'change');
      await closeSettings(page);
      await inject(page, clk.seq(0.2, 5, () => upright()));
      clk.t += 31 * 60_000;
      const r = await inject(page, clk.seq(0.4, 5, () => upright()));
      assert.ok(r.events.some((e: any) => e.type === 'nudge' && e.kind === 'break' && /sitting for \d+ minutes/.test(e.message)), JSON.stringify(r.events));
    });

    await step('history, stats view, export and timeline', async () => {
      const today = await page.evaluate(() => (window as any).__pc.state().today);
      const sum = (k: string) => today.reduce((n: number, r: any) => n + r[k], 0);
      assert.ok(sum('good') > 0 && today.some((r: any) => Object.keys(r.issue).length) && sum('blinks') > 10 && sum('breaks') === 1);
      assert.ok(today.every((r: any) => r.t % 60000 === 0));
      const painted = await page.evaluate(() => {
        const c = document.getElementById('timeline') as HTMLCanvasElement;
        return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
      });
      assert.equal(painted, true);
      await page.click('.tab[data-view="stats"]');
      assert.equal(await page.locator('#hero').isVisible(), false);
      assert.match(await text(page, '#score-num'), /^\d+%$/);
      assert.ok((await page.locator('#trend-chart svg rect[class^="bar-"]').count()) >= 1);
      assert.match(await text(page, '#cause-list'), /Slouch/);
      assert.match(await text(page, '#cause-list'), /Worst \d+|Too little time/);
      assert.match(await text(page, '#eye-summary'), /Blinks per minute/);
      assert.ok((await page.locator('#history-table tbody tr').count()) >= 1);
      await page.click('#btn-open-data');
      await page.waitForSelector('#settings-sheet[data-open="true"]');
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
      const body = JSON.parse(await readFile((await dl.path())!, 'utf8'));
      assert.ok(body.minutes.length >= 1 && body.minutes[0].issue !== undefined);
      const [dc] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-csv')]);
      const csv = (await readFile((await dc.path())!, 'utf8')).trim().split('\n');
      assert.equal(csv.length, body.minutes.length + 1);
      assert.match(csv[0], /^minute_start,good_s,issue_close_s/);
      await closeSettings(page);
      await shot('13-stats');
      await page.click('.tab[data-view="live"]');
    });

    await step('settings sheet opens and closes, every setting persists across a reload, with the baseline and history', async () => {
      assert.equal(await page.locator('#btn-settings').isVisible(), true, 'gear is always in the header');
      assert.equal(await page.locator('#settings-sheet').isVisible(), false);
      await page.click('#btn-settings');
      await page.waitForSelector('#settings-sheet[data-open="true"]');
      assert.equal(await page.locator('#btn-settings').getAttribute('aria-expanded'), 'true');
      for (const g of ['Nudges', 'Checks', 'Mode', 'Camera', 'Data']) assert.equal(await page.locator('#settings-sheet h3', { hasText: g }).count(), 1, g);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#settings-sheet', { state: 'hidden' });
      await openSettings(page);
      await page.click('#sheet-scrim', { position: { x: 20, y: 300 } });
      await page.waitForSelector('#settings-sheet[data-open="false"]', { state: 'attached' });
      await openSettings(page);
      await page.fill('#set-sens', '1.3');
      await page.dispatchEvent('#set-sens', 'input');
      await page.uncheck('#check-toggles input[data-key="tilt"]');
      await page.check('#set-sounds');
      await page.check('#set-notify');
      await page.click(seg('set-fps', '10'));
      await page.click(seg('set-mode', 'spot'));
      await page.fill('#set-spot', '20');
      await page.dispatchEvent('#set-spot', 'change');
      await page.check('#set-quiet');
      await page.click(seg('set-quiet-every', '15'));
      assert.equal(await text(page, '#quiet-copy'), 'At most one nudge every 15 min');
      await closeSettings(page);
      await page.reload();
      await openSettings(page);
      assert.equal(await page.locator('#set-sens').inputValue(), '1.3');
      assert.equal(await page.locator('#check-toggles input[data-key="tilt"]').isChecked(), false);
      assert.equal(await page.locator('#check-toggles input[data-key="slouch"]').isChecked(), true);
      assert.equal(await page.locator('#set-sounds').isChecked(), true);
      assert.equal(await page.locator('#set-notify').isChecked(), true);
      assert.equal(await segOn(page, 'set-fps'), '10');
      assert.equal(await segOn(page, 'set-mode'), 'spot');
      assert.equal(await page.locator('#set-spot').inputValue(), '20');
      assert.equal(await page.locator('#set-break').inputValue(), '30');
      assert.equal(await page.locator('#set-quiet').isChecked(), true);
      assert.equal(await segOn(page, 'set-quiet-every'), '15');
      assert.equal(await text(page, '#quiet-copy'), 'At most one nudge every 15 min');
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('pc.settings.v1')!));
      assert.equal(saved.quiet, true);
      assert.equal(saved.quietEveryMin, 15);
      await shot('14-settings-after-reload');
      await closeSettings(page);
      assert.ok(await page.evaluate(() => localStorage.getItem('pc.baseline.v1')));
      for (const id of ['btn-sample', 'btn-play-session']) assert.equal(await page.locator(`#${id}`).isVisible(), false, `${id} stays hidden after a reload with a baseline`);
      assert.ok((await page.evaluate(() => (window as any).__pc.ready().then(() => (window as any).__pc.stored()))).length > 0, 'history survives the reload in IndexedDB');
    });

    await step('notifications fire only when the page is not in front, sounds only when enabled', async () => {
      await inject(page, [frame(clk.t + 100, upright())]);
      await page.evaluate(() => { document.hasFocus = () => false; });
      const t0 = clk.t + 200;
      const before = await page.evaluate(() => (window as any).__notes.length);
      await inject(page, [frame(t0, upright()), ...Array.from({ length: 40 }, (_, i) => frame(t0 + 200 * (i + 1), { ...upright(), pitch: 25 }))]);
      const notes = await page.evaluate(() => (window as any).__notes);
      assert.ok(notes.length > before, 'notification sent');
      assert.match(notes.at(-1).o.body, /tilted down/);
      assert.equal(notes.at(-1).o.silent, true);
      assert.ok((await page.evaluate(() => (window as any).__audio)) >= 1, 'tone only because sounds were turned on');
    });

    await step('clear all removes stored data', async () => {
      await page.click('.tab[data-view="stats"]');
      await openSettings(page);
      await page.click('#btn-clear');
      await page.waitForLoadState('load');
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Camera is off');
      const left = await page.evaluate(async () => [localStorage.getItem('pc.baseline.v1'), localStorage.getItem('pc.history.v1'), localStorage.getItem('pc.settings.v1'), (await (window as any).__pc.ready().then(() => (window as any).__pc.stored())).length]);
      assert.deepEqual(left, [null, null, null, 0]);
      assert.equal(await page.locator('#set-sens').inputValue(), '1');
      assert.equal(await page.evaluate(() => localStorage.getItem('pc.guide.v1')), null);
    });
    assert.deepEqual(errors, []);
    await ctx.close();

    await step('narrow layout has no horizontal scroll', async () => {
      const { ctx, page } = await ctxFor(browser, url, { width: 390, height: 844 });
      const c = new Clock();
      await inject(page, c.seq(0.2, 5, () => upright()));
      await page.click('#btn-calibrate');
      await inject(page, c.seq(11, 5, () => upright()));
      await inject(page, c.seq(8, 5, () => ({ ...upright(), roll: 18 })));
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(overflow <= 0, `overflow ${overflow}`);
      await page.screenshot({ path: `${SHOTS}/15-narrow.png`, fullPage: true });
      await ctx.close();
    });

    await step('laptop size shows the guide and preview side by side', async () => {
      const { ctx, page } = await ctxFor(browser, url, { width: 1366, height: 768 });
      const a = await page.locator('#guide').boundingBox();
      const b = await page.locator('.preview').boundingBox();
      assert.ok(a && b && Math.abs(a.y - b.y) < 4 && b.x > a.x);
      await page.screenshot({ path: `${SHOTS}/16-laptop.png` });
      await ctx.close();
    });

    const seedPage = (page: Page, recs: unknown[]) => page.evaluate((r) => (window as any).__pc.ready().then(() => (window as any).__pc.seed(r)), recs as never);
    const sums = (page: Page) =>
      page.evaluate(() => {
        const m = (window as any).__pc.minutes() as any[];
        return { n: m.length, good: Math.round(m.reduce((a, r) => a + r.good, 0)), bad: Math.round(m.reduce((a, r) => a + Object.values<number>(r.issue).reduce((x, y) => x + y, 0), 0)), unknown: Math.round(m.reduce((a, r) => a + r.unknown, 0) * 10) / 10 };
      });

    await step('IndexedDB: seeded hours of history survive a reload and tracking continues without double counting', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url);
      const recs = afternoonSession(Date.now() - 5 * 3_600_000, 4);
      await seedPage(page, recs);
      const first = await sums(page);
      assert.equal(first.n, 240);
      await page.click('.tab[data-view="stats"]');
      await page.click('.seg-btn[data-range="7d"]');
      const score = await text(page, '#score-num');
      assert.match(score, /^\d+%$/);
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      assert.deepEqual(await sums(page), first);
      assert.equal(await page.evaluate(() => (window as any).__pc.stored().then((r: unknown[]) => r.length)), 240);
      await page.click('.tab[data-view="live"]');
      assert.match(await text(page, '#resumed'), /Tracking resumed\. Your stats continue from/);
      assert.equal(await page.locator('#resumed').isVisible(), true);
      assert.match(await text(page, '#background-note'), /only happens while this page is open/);
      await page.click('.tab[data-view="stats"]');
      await page.click('.seg-btn[data-range="7d"]');
      assert.equal(await text(page, '#score-num'), score);
      // new tracking continues on top, and a close without waiting loses nothing
      const c = new Clock();
      await inject(page, c.seq(6, 5, () => upright()));
      const live = await sums(page);
      assert.ok(live.unknown >= 5 && live.good === first.good && live.bad === first.bad, JSON.stringify(live));
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      const after = await sums(page);
      assert.deepEqual(after, live);
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      assert.deepEqual(await sums(page), live, 'a second reload adds nothing');
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step('IndexedDB: data is flushed within a minute without a reload, and a second tab adds to it', async () => {
      const { ctx, page } = await ctxFor(browser, url);
      await page.evaluate(() => (window as any).__pc.ready());
      const c = new Clock();
      const stored = () => page.evaluate(() => (window as any).__pc.stored().then((m: any[]) => Math.round(m.reduce((a, r) => a + r.unknown, 0) * 10) / 10));
      await inject(page, c.seq(3, 5, () => upright()));
      await until(async () => (await stored()) > 0, 10_000);
      await inject(page, c.seq(5, 5, () => upright()));
      const mem = await sums(page);
      const early = await stored();
      assert.ok(early > 0 && early < mem.unknown, `first save ${early} of ${mem.unknown}`);
      await until(async () => Math.abs((await stored()) - (await sums(page)).unknown) < 0.01, 45_000);
      const other = await ctx.newPage();
      await other.goto(url);
      await other.evaluate(() => (window as any).__pc.ready());
      assert.equal((await sums(other)).unknown, mem.unknown, 'second tab sees the saved data');
      await inject(other, new Clock().seq(4, 5, () => upright()));
      await other.evaluate(() => (window as any).__pc.flush());
      await page.evaluate(() => (window as any).__pc.flush());
      const total = await stored();
      assert.ok(total > mem.unknown + 2, `both tabs recorded: ${total}`);
      await ctx.close();
    });

    await step('first-format localStorage history is migrated once into IndexedDB', async () => {
      const day = new Date();
      const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
      const legacy = { [key]: { date: key, goodMs: 600_000, issueMs: 300_000, awayMs: 0, byCheck: { slouch: 200_000, forward: 100_000 }, blinks: 90, incomplete: 9, observedMs: 600_000, breaks: 2, touches: 4, timeline: Object.fromEntries(Array.from({ length: 15 }, (_, i) => [600 + i, { g: 40_000, b: 20_000, a: 0 }])) } };
      const init = `if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('pc.history.v1', ${JSON.stringify(JSON.stringify(legacy))}); }`;
      const { ctx, page } = await ctxFor(browser, url, { init });
      await page.evaluate(() => (window as any).__pc.ready());
      const m = await sums(page);
      assert.deepEqual([m.n, m.good, m.bad], [15, 600, 300]);
      assert.equal(await page.evaluate(() => localStorage.getItem('pc.history.v1')), null);
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      assert.deepEqual(await sums(page), m);
      await page.click('.tab[data-view="stats"]');
      await page.click('.seg-btn[data-range="7d"]');
      assert.equal(await text(page, '#score-num'), '67%');
      assert.match(await text(page, '#cause-list'), /Slouch\s*67%/);
      await ctx.close();
    });

    const reportNow = new Date(2026, 2, 5, 17, 5);
    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`report view with a 4 hour session where forward head worsens, ${w}x${h}`, async () => {
        const { ctx, page, errors } = await ctxFor(browser, url, { width: w, height: h, now: reportNow });
        await seedPage(page, afternoonSession(at(13, 0), 4));
        await page.click('.tab[data-view="stats"]');
        await page.click('.seg-btn[data-range="4h"]');
        assert.match(await text(page, '#score-num'), /^\d+%$/);
        assert.ok((await page.locator('#trend-chart svg rect.bar-poor').count()) > 3, 'poor stretches are drawn');
        assert.ok((await page.locator('#trend-chart svg rect.bar-good').count()) > 3, 'good stretches are drawn');
        assert.equal(await page.locator('#cause-list .cause').first().locator('.cause-name').innerText(), 'Forward head');
        assert.match(await text(page, '#cause-list .cause'), /Worst \d+( (am|pm))? to \d+ pm/);
        const overflowStats = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflowStats <= 0, `stats overflow ${overflowStats}`);
        await page.screenshot({ path: `${REPORT_SHOTS}/stats-${w}x${h}.png`, fullPage: true });
        await page.click('.tab[data-view="report"]');
        await page.click('.seg-btn[data-range="today"]');
        const head = await text(page, '.report-headline');
        assert.match(head, /^Your posture was good \d+% of the time today \(\d+ h( \d+ min)? tracked\)\.$/);
        assert.match(await text(page, '.report-detail'), /^Main finding: forward head\. Forward head was \d+% of your bad-posture time/);
        const n = await page.locator('.finding:not(.pattern)').count();
        assert.ok(n >= 2 && n <= 3, `issues ${n}`);
        for (const e of await page.locator('.finding .evidence').allInnerTexts()) assert.match(e, /\d/);
        assert.match(await text(page, '#report-body'), /chin tucks/i);
        assert.match(await text(page, '#report-body'), /Your posture drops after \d+ pm/);
        assert.match(await text(page, '.disclaimer'), /not a medical diagnosis.*physiotherapist/);
        assert.match(await text(page, '#background-note'), /only happens while this page is open/);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(overflow <= 0, `report overflow ${overflow}`);
        await page.screenshot({ path: `${REPORT_SHOTS}/report-${w}x${h}.png`, fullPage: true });
        if (w === 1280) {
          await page.click('#btn-copy-report');
          await page.waitForFunction(() => document.getElementById('btn-copy-report')!.textContent === 'Copied');
          const clip = await page.evaluate(() => navigator.clipboard.readText());
          assert.match(clip, /^Posture report\n\nYour posture was good \d+%/);
          assert.match(clip, /Numbers: Forward head was \d+%/);
          assert.match(clip, /not a medical diagnosis/);
          await page.emulateMedia({ media: 'print' });
          assert.equal(await page.locator('#report').isVisible(), true);
          for (const sel of ['.top', '.tabs', '#btn-copy-report', '#trend-chart']) assert.equal(await page.locator(sel).first().isVisible(), false, `${sel} hidden in print`);
          await page.screenshot({ path: `${REPORT_SHOTS}/report-print.png`, fullPage: true });
          await page.emulateMedia({ media: 'screen' });
        }
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }

    await step('report says there is not enough data instead of inventing advice', async () => {
      const { ctx, page } = await ctxFor(browser, url, { now: reportNow });
      await seedPage(page, run(at(16, 40), 12, (_, t) => minute(t, { forward: 50 })));
      await page.click('.tab[data-view="report"]');
      assert.equal(await text(page, '.report-headline'), 'Not enough data yet to give advice.');
      assert.match(await text(page, '.report-detail'), /Only 12 min tracked today/);
      assert.equal(await page.locator('.finding').count(), 0);
      assert.match(await text(page, '.disclaimer'), /not a medical diagnosis/);
      await page.click('.tab[data-view="stats"]');
      await page.screenshot({ path: `${REPORT_SHOTS}/stats-sparse.png`, fullPage: true });
      await ctx.close();
    });

    await step('empty history shows empty states in stats and report', async () => {
      const { ctx, page } = await ctxFor(browser, url, { now: reportNow });
      await page.evaluate(() => (window as any).__pc.ready());
      assert.equal(await page.locator('#resumed').isVisible(), false);
      await page.click('.tab[data-view="stats"]');
      assert.equal(await text(page, '#score-num'), '-');
      assert.match(await text(page, '#trend-chart'), /No posture data/);
      assert.match(await text(page, '#cause-list'), /No bad-posture time/);
      await page.click('.tab[data-view="report"]');
      assert.equal(await text(page, '.report-headline'), 'Not enough data yet to give advice.');
      await ctx.close();
    });

    const SAMPLE_NOW = new Date(2026, 2, 5, 14, 30);
    const FAST = `(() => { const o = performance.now.bind(performance); const t0 = o(); performance.now = () => t0 + (o() - t0) * 5; })();`;
    const logHero = (page: Page) =>
      page.evaluate(`(() => {
        const w = window;
        w.__hero = [];
        const note = () => {
          const t = document.getElementById('hero-text').textContent;
          if (w.__hero[w.__hero.length - 1] !== t) w.__hero.push(t);
        };
        note();
        new MutationObserver(note).observe(document.getElementById('hero-text'), { childList: true, characterData: true, subtree: true });
        const b = document.getElementById('banner-text');
        w.__banners = [];
        new MutationObserver(() => w.__banners.push(b.textContent)).observe(b, { childList: true, characterData: true, subtree: true });
      })()`);

    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`first-run stepper goes 1 to Done, keeps the sample options, offers notifications, history and quiet mode, ${w}x${h}`, async () => {
        const { ctx, page, errors } = await ctxFor(browser, url, { width: w, height: h, now: SAMPLE_NOW });
        const states = () => page.evaluate(() => [...document.querySelectorAll('#guide-steps li')].map((l) => (l as HTMLElement).dataset.state).join(','));
        assert.equal(await page.locator('#guide').isVisible(), true);
        assert.equal(await page.locator('#guide-steps li').count(), 4);
        const g = await text(page, '#guide');
        assert.match(g, /Start camera/);
        assert.match(g, /Video stays on this device/);
        assert.equal(await states(), 'now,next,next,next');
        assert.equal(await page.locator('#guide-sample').isVisible(), true);
        assert.match(await text(page, '#guide-sample'), /See a sample profile/);
        assert.equal(await page.locator('#guide-play').isVisible(), true);
        assert.equal(await page.locator('#check-cards').isVisible(), false, 'metric cards are behind Details');
        assert.equal(await page.locator('#hero-today').isVisible(), false);
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 0, `overflow ${over}`);
        if (w === 1280) {
          const clk = new Clock();
          await inject(page, clk.seq(0.4, 5, () => upright()));
          assert.equal(await states(), 'done,now,next,next');
          assert.match(await text(page, '#guide'), /Sit normally/);
          await page.click('#guide-ready');
          await inject(page, clk.seq(5, 5, () => upright()));
          assert.equal(await states(), 'done,done,now,next');
          assert.equal(await page.locator('#guide-ring').isVisible(), true);
          assert.equal(await text(page, '#calib-hint'), 'Calibrate while looking at the screen you use most.');
          assert.match(await text(page, '#calib-note'), /turning your head toward a second screen is fine/i);
          assert.ok(Number(await page.locator('#guide-ring').getAttribute('aria-valuenow')) > 30);
          const end = await inject(page, clk.seq(6, 5, () => upright()));
          assert.equal(end.calibration.state, 'ready');
          assert.equal(await states(), 'done,done,done,now');
          assert.equal(await page.locator('#guide').isVisible(), true, 'Done stays until it is acknowledged');
          assert.match(await text(page, '#guide'), /saved on this device by the minute/);
          await page.click('#fr-enable-notify');
          await page.waitForFunction(() => JSON.parse(localStorage.getItem('pc.settings.v1') ?? '{}').notifications === true);
          assert.match(await text(page, '#fr-notify-state'), /on/);
          await page.check('#fr-quiet');
          await page.click(seg('fr-quiet-every', '30'));
          assert.equal(await text(page, '#guide .quiet-copy'), 'At most one nudge every 30 min');
          await page.reload();
          assert.equal(await page.locator('#guide').isVisible(), true, 'Done survives a reload until acknowledged');
          assert.equal(await page.locator('#fr-quiet').isChecked(), true);
          assert.equal(await segOn(page, 'fr-quiet-every'), '30');
          await openSettings(page);
          assert.equal(await page.locator('#set-notify').isChecked(), true, 'enable button turned the setting on');
          assert.equal(await page.locator('#set-quiet').isChecked(), true);
          assert.equal(await segOn(page, 'set-quiet-every'), '30');
          await closeSettings(page);
          await page.click('#fr-stats');
          assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'stats');
          await page.click('.tab[data-view="live"]');
          await page.click('#guide-done');
          assert.equal(await page.locator('#guide').isVisible(), false);
          await page.reload();
          assert.equal(await page.locator('#guide').isVisible(), false, 'stays hidden after a reload');
          await page.click('#btn-help');
          assert.equal(await page.locator('#guide').isVisible(), true, 'help re-opens the guide');
          await page.click('#guide-close');
          assert.equal(await page.locator('#guide').isVisible(), false);
        }
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }

    await step('live view leads with one plain status, the fix, today and a Details toggle', async () => {
      const { ctx, page } = await ctxFor(browser, url, { now: SAMPLE_NOW });
      await seedPage(page, afternoonSession(at(13, 0), 1.5));
      const clk = new Clock();
      await inject(page, clk.seq(0.2, 5, () => upright()));
      await page.click('#btn-calibrate');
      await inject(page, clk.seq(11, 5, () => upright()));
      assert.equal(await heroText(page), 'Looking good');
      await page.click('#guide-done');
      assert.match(await text(page, '#hero-sub'), /on track/);
      await inject(page, clk.seq(8, 5, () => ({ ...upright(), ipd: upright().ipd * 1.145 })));
      assert.equal(await heroText(page), 'Your head is drifting forward');
      assert.equal(await text(page, '#hero-sub'), 'Sit back and tuck your chin.');
      assert.equal(await page.locator('#hero-today').isVisible(), true);
      assert.match(await text(page, '#today-pct'), /^\d+%$/);
      assert.ok((await text(page, '#today-fix')).length > 10);
      assert.equal(await page.locator('#check-cards').isVisible(), false);
      await page.click('#btn-details');
      assert.equal(await page.locator('#check-cards').isVisible(), true);
      assert.equal(await page.locator('.check').count(), 8);
      assert.equal(await page.locator('#check-forward').getAttribute('data-status'), 'alert');
      assert.equal(await text(page, '#btn-details'), 'Hide details');
      await page.reload();
      assert.equal(await page.locator('#check-cards').isVisible(), true, 'the choice is remembered');
      await ctx.close();
    });

    await step('sample day: loads 7 days, every tab and range gives a full report, exports are labelled, exit restores the real view', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url, { now: SAMPLE_NOW });
      await seedPage(page, run(at(13, 0), 25, (_, t) => minute(t, { slouch: 10 }, { blinks: 15, observed: 60 })));
      const realBefore = await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)]));
      await page.click('.tab[data-view="stats"]');
      await page.click('.seg-btn[data-range="today"]');
      assert.equal(await page.locator('#stats-cta').isVisible(), false, '25 minutes of real data is enough to hide the prompt only at 20 min');
      await page.click('.tab[data-view="live"]');
      await page.click('#guide-sample');
      assert.equal(await page.locator('#sample-bar').isVisible(), true);
      assert.match(await text(page, '#sample-bar'), /Showing sample data/);
      assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'profile');
      await page.click('.tab[data-view="stats"]');
      assert.equal(await page.locator('.seg-btn[aria-pressed="true"]').getAttribute('data-range'), '7d');
      assert.match(await text(page, '#score-num'), /^\d+%$/);
      assert.equal(await page.locator('#history-table tbody tr').count(), 7);
      assert.ok((await page.locator('#trend-chart svg rect').count()) >= 7);
      assert.equal(await page.locator('#cause-list .cause').first().locator('.cause-name').innerText(), 'Forward head');
      await openSettings(page);
      assert.equal(await page.locator('#btn-clear').isVisible(), false, 'clear all is not offered for sample data');
      await closeSettings(page);
      await page.screenshot({ path: `${DEMO_SHOTS}/stats-7days-1280x800.png`, fullPage: true });
      for (const r of ['1h', '4h', 'today', '7d']) {
        await page.click(`.seg-btn[data-range="${r}"]`);
        assert.match(await text(page, '#score-num'), /^\d+%$/, `stats ${r}`);
        await page.click('.tab[data-view="report"]');
        assert.notEqual(await text(page, '.report-headline'), 'Not enough data yet to give advice.', `report ${r}`);
        assert.match(await text(page, '.report-action'), /^Do this first: .{10,}\.$/, `action ${r}`);
        assert.match(await text(page, '.report-meta'), /Sample data/);
        assert.ok((await page.locator('.finding:not(.pattern)').count()) >= 1, `issues ${r}`);
        await page.click('.tab[data-view="stats"]');
      }
      await page.click('.seg-btn[data-range="7d"]');
      await page.click('.tab[data-view="report"]');
      assert.ok((await page.locator('.finding:not(.pattern)').count()) >= 2);
      assert.ok((await page.locator('.finding.pattern').count()) >= 1);
      assert.equal(await page.locator('#report > .report-head + #report-body .report-action').count(), 1);
      const order = await page.evaluate(() => [...document.querySelectorAll('#report-body > *')].slice(0, 4).map((e) => e.className));
      assert.deepEqual(order, ['report-meta', 'report-headline', 'report-action', 'report-detail']);
      await page.screenshot({ path: `${DEMO_SHOTS}/report-1280x800.png`, fullPage: true });
      await page.click('#btn-copy-report');
      await page.waitForFunction(() => document.getElementById('btn-copy-report')!.textContent === 'Copied');
      assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^SAMPLE DATA/);
      await page.click('.tab[data-view="stats"]');
      await openSettings(page);
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
      assert.match(dl.suggestedFilename(), /^posture-sample-.*\.json$/);
      const body = JSON.parse(await readFile((await dl.path())!, 'utf8'));
      assert.equal(body.sample, true);
      assert.ok(body.minutes.length > 2500);
      const [dc] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-csv')]);
      assert.match(dc.suggestedFilename(), /^posture-sample-.*\.csv$/);
      assert.match(await readFile((await dc.path())!, 'utf8'), /^# Sample data/);
      await closeSettings(page);
      await page.click('.tab[data-view="live"]');
      await page.click('#guide-close');
      assert.equal(await page.locator('#hero-today').isVisible(), true);
      assert.match(await text(page, '#today-pct'), /^\d+%$/);
      const mid = await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)]));
      assert.equal(mid, realBefore, 'real history is untouched while sampling');
      await page.click('.tab[data-view="stats"]');
      await page.click('#btn-exit-sample');
      assert.equal(await page.locator('#sample-bar').isVisible(), false);
      assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'live', 'back to the view it was opened from');
      await page.click('.tab[data-view="stats"]');
      assert.equal(await page.locator('.seg-btn[aria-pressed="true"]').getAttribute('data-range'), 'today');
      await openSettings(page);
      assert.equal(await page.locator('#btn-clear').isVisible(), true);
      await closeSettings(page);
      assert.equal(await page.locator('#history-table tbody tr').count(), 1);
      assert.equal(await page.evaluate(() => (window as any).__pc.state().sample), false);
      const after = await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)]));
      assert.equal(after, realBefore, 'real history is the same after exiting');
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      assert.equal(await page.locator('#sample-bar').isVisible(), false, 'sample mode does not survive a reload');
      assert.equal(await page.evaluate(() => (window as any).__pc.minutes().length), 25);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    await step('stats and report offer the sample when there is not enough data', async () => {
      const { ctx, page } = await ctxFor(browser, url, { now: SAMPLE_NOW });
      await page.evaluate(() => (window as any).__pc.ready());
      await page.click('.tab[data-view="stats"]');
      assert.equal(await page.locator('#stats-sample').isVisible(), true);
      await page.click('.tab[data-view="report"]');
      assert.equal(await page.locator('#report-sample').isVisible(), true);
      await page.click('#report-sample');
      assert.equal(await page.locator('#sample-bar').isVisible(), true);
      assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'report');
      assert.equal(await page.locator('#report-sample').isVisible(), false);
      assert.ok((await page.locator('.finding').count()) >= 3);
      await page.click('#btn-exit-sample');
      assert.equal(await text(page, '.report-headline'), 'Not enough data yet to give advice.');
      assert.equal(await page.locator('#report-sample').isVisible(), true);
      await ctx.close();
    });

    await step('sample day before 10 am is a full day and views work at 390x844', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url, { width: 390, height: 844, now: new Date(2026, 2, 5, 7, 30) });
      await page.click('#guide-sample');
      await page.click('.tab[data-view="stats"]');
      assert.match(await text(page, '#score-num'), /^\d+%$/);
      await page.click('.seg-btn[data-range="today"]');
      assert.match(await text(page, '#score-num'), /^\d+%$/);
      assert.match(await text(page, '#score-side'), /\d+ h/);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(over <= 0, `overflow ${over}`);
      await page.click('.seg-btn[data-range="7d"]');
      await page.screenshot({ path: `${DEMO_SHOTS}/stats-7days-390x844.png`, fullPage: true });
      await page.click('.tab[data-view="report"]');
      assert.ok((await page.locator('.finding.pattern').count()) >= 1);
      await page.screenshot({ path: `${DEMO_SHOTS}/report-390x844.png`, fullPage: true });
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`sample profile walkthrough: Profile, Stats, Report agree, nothing real is touched, ${w}x${h}`, async () => {
        const { ctx, page, errors } = await ctxFor(browser, url, { width: w, height: h, now: SAMPLE_NOW });
        await seedPage(page, run(at(13, 0), 25, (_, t) => minute(t, { slouch: 10 }, { blinks: 15, observed: 60 })));
        const realBefore = await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)]));
        await page.click('#guide-sample');
        assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'profile');
        assert.equal(await page.locator('#sample-bar').isVisible(), true);
        assert.equal(await page.locator('#btn-exit-sample').isVisible(), true);
        assert.equal(await page.locator('#range-bar').isVisible(), false);
        assert.equal(await page.locator('#profile-badge').isVisible(), true);
        assert.equal(await page.locator('#profile-name').isVisible(), false, 'the sample name is not editable');
        assert.equal(await page.locator('#profile-title').textContent(), 'Jamie');
        assert.equal(await text(page, '#profile-avatar'), 'J');
        assert.equal(await text(page, '#profile-role'), 'Designer, works at a laptop 9:30 to 6');
        assert.match(await text(page, '#profile-since'), /^Using the app since .*\b(Feb 6|6 Feb)$/);
        const stats = await text(page, '#profile-stats');
        const pct = Number(/Good posture this week\s+(\d+)%/.exec(stats)![1]);
        assert.match(stats, /Change vs first week\s+\+\d+ pts/);
        assert.match(stats, /Days tracked\s+28/);
        assert.match(stats, /Total hours\s+\d+/);
        assert.ok((await page.locator('#profile-records .stat').count()) >= 6);
        assert.match(await text(page, '#profile-records'), /Best day[\s\S]*Longest good-posture run[\s\S]*Most breaks in a day[\s\S]*Best blink rate/);
        assert.match(await text(page, '#profile-issue'), /Forward head took .* week 1 .* week 4, down \d+%/);
        assert.equal(await page.locator('#profile-issue .wk').count(), 0, 'week bars are replaced by the chart');
        const cap = await text(page, '#profile-progress-caption');
        assert.match(cap, /^Jamie's good posture rose from about \d+% in week 1 to about \d+% this week/);
        assert.equal(await page.locator('#progress-svg circle.pdot').count(), 28, 'a dot per tracked day');
        assert.equal(await page.locator('#issue-svg circle.pdot').count(), 28);
        assert.equal(await page.locator('#progress-svg .week-t').count(), 4);
        assert.equal(await page.locator('#progress-svg .ms-mark').count(), 5);
        assert.ok((await page.locator('#progress-svg .advice-line').count()) >= 2);
        assert.match((await page.locator('#progress-svg .advice-t').first().textContent())!, /Advice: sit back and tuck chin/);
        assert.match((await page.locator('#progress-svg circle.pdot title').first().textContent())!, /% good, .* tracked, top cause/);
        await page.locator('#progress-svg circle.pdot').nth(5).dispatchEvent('click');
        assert.match(await text(page, '#profile-progress-readout'), /% good/);
        for (const id of ['#progress-svg', '#issue-svg']) {
          const bw = await page.evaluate((sel) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return [r.left, r.right, innerWidth]; }, id);
          assert.ok(bw[0] >= 0 && bw[1] <= bw[2], `${id} inside viewport ${bw}`);
        }
        assert.equal(await page.locator('#profile-weeks-details').evaluate((d: HTMLDetailsElement) => d.open), false);
        assert.match(await text(page, '#profile-advice'), /\d h \d+ min/);
        assert.doesNotMatch(await text(page, '#profile-advice'), /\d\.\d min,? average/);
        await page.screenshot({ path: `${CHART_SHOTS}/profile-chart-${w}x${h}.png`, fullPage: true });
        await page.locator('#profile-weeks-details summary').click();
        await page.screenshot({ path: `${CHART_SHOTS}/profile-chart-table-open-${w}x${h}.png`, fullPage: true });
        const ms = await text(page, '#profile-milestones');
        for (const t of ['First calibration', 'First 80% day', '5-day streak above 70%', 'Forward head halved']) assert.match(ms, new RegExp(t));
        assert.ok((await page.locator('#profile-advice .advice').count()) >= 2);
        assert.match(await text(page, '#profile-advice'), /association, not proof/);
        assert.equal(await page.locator('#profile-weeks tbody tr').count(), 4);
        assert.match(await text(page, '#profile-weeks tbody tr:last-child'), new RegExp(`this week[\\s\\S]*${pct}%`));
        const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(over <= 0, `overflow ${over}`);
        await page.screenshot({ path: `${PROFILE_SHOTS}/profile-${w}x${h}.png`, fullPage: true });

        await page.click('.tab[data-view="stats"]');
        assert.equal(await page.locator('.seg-btn[aria-pressed="true"]').getAttribute('data-range'), '7d');
        assert.equal(await text(page, '#score-num'), `${pct}%`, 'Stats 7 days equals the profile week');
        assert.equal(await text(page, '#cause-list .cause-name'), 'Forward head');
        await page.screenshot({ path: `${PROFILE_SHOTS}/stats-${w}x${h}.png`, fullPage: true });
        await page.click('.seg-btn[data-range="today"]');
        assert.match(await text(page, '#score-num'), /^\d+%$/);
        await page.click('.tab[data-view="report"]');
        await page.click('.seg-btn[data-range="7d"]');
        assert.match(await text(page, '.report-headline'), new RegExp(`good ${pct}% of the time`));
        await page.click('.tab[data-view="profile"]');
        assert.equal(await page.locator('#profile-title').textContent(), 'Jamie');

        const mid = await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)]));
        assert.equal(mid, realBefore, 'real history is untouched while the sample profile is open');
        await page.click('#btn-exit-sample');
        assert.equal(await page.locator('#sample-bar').isVisible(), false);
        assert.equal(await page.locator('.tab[aria-pressed="true"]').getAttribute('data-view'), 'live', 'back to the view it was opened from');
        await page.click('.tab[data-view="profile"]');
        assert.equal(await page.locator('#profile-badge').isVisible(), false);
        assert.equal(await page.locator('#profile-name').isVisible(), true);
        assert.equal(await page.locator('#profile-empty').isVisible(), true, '25 real minutes is not enough for a profile');
        assert.equal(await page.evaluate(async () => JSON.stringify([(window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t), (await (window as any).__pc.stored()).sort((a: any, b: any) => a.t - b.t)])), realBefore);
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }

    await step('real profile: friendly empty state, editable local name, shows once there are 3 days', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url, { now: SAMPLE_NOW });
      await page.evaluate(() => (window as any).__pc.ready());
      await page.click('.tab[data-view="profile"]');
      assert.equal(await page.locator('#profile-empty').isVisible(), true);
      assert.match(await text(page, '#profile-empty'), /Not enough history yet/);
      assert.equal(await text(page, '#profile-sample'), 'See a sample profile');
      assert.equal(await page.locator('#profile-summary').isVisible(), false);
      assert.equal(await text(page, '#profile-avatar'), '?');
      await page.fill('#profile-name', 'Riley Stone');
      assert.equal(await page.locator('#profile-title').textContent(), 'Riley Stone');
      assert.equal(await text(page, '#profile-avatar'), 'RS');
      assert.equal(await page.evaluate(() => localStorage.getItem('pc.name.v1')), '"Riley Stone"');
      await page.reload();
      await page.evaluate(() => (window as any).__pc.ready());
      await page.click('.tab[data-view="profile"]');
      assert.equal(await page.inputValue('#profile-name'), 'Riley Stone');
      const day = (back: number) => at(9, 0, new Date(2026, 2, 5 - back));
      const recs = [0, 1, 2, 3].flatMap((b) => run(day(b), b === 0 ? 120 : 240, (_, t) => minute(t, { forward: 12 }, { blinks: 14, observed: 60 })));
      await seedPage(page, recs);
      assert.equal(await page.locator('#profile-empty').isVisible(), false);
      assert.match(await text(page, '#profile-stats'), /Days tracked\s+4/);
      assert.match(await text(page, '#profile-stats'), /Good posture this week\s+80%/);
      assert.match(await text(page, '#profile-stats'), /Change vs first week\s+-/);
      assert.equal(await page.locator('#profile-weeks tbody tr').count(), 1);
      assert.match(await text(page, '#profile-role'), /Tracked on this device/);
      assert.equal(await page.locator('#progress-svg circle.pdot').count(), 4, 'real profile chart uses the real days');
      assert.match(await text(page, '#profile-progress-caption'), /^Your good posture is about 80% this week/);
      assert.match(await text(page, '#profile-advice'), /7 days of history/);
      await page.click('.tab[data-view="stats"]');
      await page.click('.seg-btn[data-range="7d"]');
      assert.equal(await text(page, '#score-num'), '80%');
      await page.click('.tab[data-view="profile"]');
      await page.click('#btn-sample').catch(() => undefined);
      assert.deepEqual(errors, []);
      await ctx.close();
    });

    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`play sample session: head drift alert fires and clears, slouch, low blink, 20-20-20, nothing saved, ${w}x${h}`, async () => {
        const { ctx, page, errors } = await ctxFor(browser, url, { width: w, height: h, now: SAMPLE_NOW, init: FAST });
        await page.evaluate(() => (window as any).__pc.ready());
        await logHero(page);
        await page.click('#guide-play');
        assert.equal(await page.evaluate(() => (window as any).__pc.state().playing), true);
        assert.equal(await text(page, '#btn-play-session'), 'Stop sample session');
        await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Your head is drifting forward', null, { timeout: 30_000 });
        assert.equal(await text(page, '#hero-sub'), 'Sit back and tuck your chin.');
        assert.equal(await page.locator('#hero').getAttribute('data-kind'), 'issue');
        assert.equal(await page.locator('#banner').isVisible(), true);
        assert.match(await text(page, '#banner-text'), /drifting forward/);
        assert.match(await text(page, '#session-caption'), /^Step 2 of 6: head drifting forward$/);
        assert.match(await text(page, '#session-explain'), /head moved forward for 3 seconds, so it nudges you/);
        assert.equal(await text(page, '#session-panel .badge-sample'), 'Sample session');
        assert.ok(Number(await page.locator('#session-progress').getAttribute('aria-valuenow')) > 5);
        assert.equal(await text(page, '#today-label'), 'Good posture so far');
        const pctAlert = Number((await text(page, '#today-pct')).replace('%', ''));
        assert.ok(pctAlert > 0 && pctAlert < 100, `pct at alert ${pctAlert}`);
        assert.equal(await page.locator('#timeline-title').textContent(), 'Today (sample session)');
        const strip = () => page.evaluate(() => {
          const c = document.getElementById('timeline') as HTMLCanvasElement;
          const d = c.getContext('2d')!.getImageData(0, 17, c.width, 1).data;
          let good = 0, issue = 0, empty = 0;
          for (let x = 0; x < c.width; x++) {
            const [r, g, , al] = [d[x * 4], d[x * 4 + 1], d[x * 4 + 2], d[x * 4 + 3]];
            if (!al) empty++;
            else if (r > g + 40) issue++;
            else if (g > r + 20) good++;
          }
          return { good, issue, empty, width: c.width };
        });
        await until(async () => (await strip()).issue > 0, 20_000);
        const s1 = await strip();
        assert.ok(s1.good > 0 && s1.issue > 0 && s1.empty > s1.width * 0.4, JSON.stringify(s1));
        const fig = await page.evaluate(() => {
          const c = document.getElementById('sample-figure') as HTMLCanvasElement;
          const wrap = document.getElementById('video-wrap')!.getBoundingClientRect();
          const r = c.getBoundingClientRect();
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let ink = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i]) ink++;
          return { ink, same: Math.abs(r.width - wrap.width) < 3 && Math.abs(r.height - wrap.height) < 3, shown: r.width > 0, empty: getComputedStyle(document.getElementById('video-empty')!).display };
        });
        assert.ok(fig.shown && fig.same && fig.ink > 500 && fig.empty === 'none', JSON.stringify(fig));
        const boxes = await page.evaluate(() => {
          const b = document.getElementById('banner')!.getBoundingClientRect();
          const hit: string[] = [];
          for (const el of document.querySelectorAll('h1, h2, .card, .tabs, .top, button, .tab')) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || el.closest('#banner, .bars')) continue;
            const style = getComputedStyle(el);
            if (style.visibility === 'hidden' || style.display === 'none') continue;
            if (r.top < b.bottom - 0.5 && r.bottom > b.top + 0.5 && r.left < b.right && r.right > b.left) hit.push(el.id || el.className || el.tagName);
          }
          const set = document.querySelector('.timeline-card .eyebrow')!;
          set.scrollIntoView();
          const sh = set.getBoundingClientRect();
          return { hit, banner: b.height, bannerBottom: b.bottom, settingsTop: sh.top, scrollPad: getComputedStyle(document.documentElement).scrollPaddingTop };
        });
        assert.deepEqual(boxes.hit, [], 'nothing sits under the alert bar');
        assert.ok(boxes.banner > 20 && boxes.settingsTop >= boxes.bannerBottom - 1, JSON.stringify(boxes));
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${DEMO_SHOTS}/live-session-alert-${w}x${h}.png`, fullPage: true });
        await page.waitForTimeout(8000);
        const pctLater = Number((await text(page, '#today-pct')).replace('%', ''));
        assert.ok(pctLater < pctAlert, `pct drops ${pctAlert} to ${pctLater}`);
        await page.waitForFunction(() => !(window as any).__pc.state().playing, null, { timeout: 60_000 });
        assert.equal(await page.locator('#session-end').isVisible(), true);
        assert.match(await text(page, '#end-score'), /^You sat well for \d+% of the session\.$/);
        assert.match(await text(page, '#end-list'), /drifting forward/);
        assert.equal(await text(page, '#end-sample'), 'See a sample profile');
        assert.equal(await text(page, '#end-camera'), 'Start my camera');
        assert.equal(await page.locator('#session-panel').isVisible(), false);
        assert.equal(await page.locator('#sample-figure').isVisible(), false);
        assert.equal(await page.locator('#timeline-title').textContent(), 'Today');
        await page.screenshot({ path: `${DEMO_SHOTS}/live-session-end-${w}x${h}.png`, fullPage: true });
        const hero = await page.evaluate(() => (window as any).__hero as string[]);
        const idx = (t: string, from = 0) => hero.indexOf(t, from);
        const a = idx('Your head is drifting forward');
        const c = idx('Looking good', a);
        const sl = idx('You are slouching', c);
        const bl = idx('Blink more', sl);
        const tw = idx('Time for a 20-20-20 break', bl);
        const lk = idx('Keep looking away', tw);
        assert.ok(a >= 0 && c > a && sl > c && bl > sl && tw > bl && lk > tw, hero.join(' > '));
        const banners = await page.evaluate(() => (window as any).__banners as string[]);
        assert.ok(banners.some((b) => /drifting forward/.test(b)) && banners.some((b) => /blink rate is low/.test(b)) && banners.some((b) => /6 m away/.test(b)), banners.join(' | '));
        assert.equal(await heroText(page), 'Camera is off', 'the real view returns when the session ends');
        assert.equal(await page.evaluate(() => (window as any).__pc.minutes().length), 0);
        assert.equal((await page.evaluate(() => (window as any).__pc.stored())).length, 0);
        assert.equal(await page.evaluate(() => localStorage.getItem('pc.baseline.v1')), null, 'the sample calibration is not saved');
        assert.equal(await text(page, '#btn-play-session'), 'Play sample session');
        assert.equal(await page.evaluate(() => (window as any).__audio), 0);
        await page.click('#end-sample');
        assert.equal(await page.locator('#sample-bar').isVisible(), true);
        assert.equal(await page.locator('#session-end').isVisible(), false);
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }

    await step('play sample session can be stopped at any time and never touches history', async () => {
      const { ctx, page } = await ctxFor(browser, url, { now: SAMPLE_NOW, init: FAST });
      await seedPage(page, run(at(13, 0), 30, (_, t) => minute(t, { slouch: 5 }, { blinks: 15, observed: 60 })));
      const before = await page.evaluate(() => JSON.stringify((window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t)));
      await page.click('#guide-play');
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Looking good');
      assert.equal(await page.locator('#btn-calibrate').isDisabled(), true);
      await page.click('#btn-play-session');
      assert.equal(await page.evaluate(() => (window as any).__pc.state().playing), false);
      assert.equal(await heroText(page), 'Camera is off');
      assert.equal(await page.locator('#session-caption').isVisible(), false);
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => (window as any).__pc.state().playing), false, 'nothing keeps running after a stop');
      await page.click('#guide-play');
      await page.waitForFunction(() => (window as any).__pc.state().playing);
      await page.click('#btn-sample');
      assert.equal(await page.evaluate(() => (window as any).__pc.state().playing), false, 'opening the sample ends the session');
      await page.click('#btn-exit-sample');
      await page.evaluate(() => (window as any).__pc.flush());
      const after = await page.evaluate(() => JSON.stringify((window as any).__pc.minutes().sort((a: any, b: any) => a.t - b.t)));
      assert.equal(after, before);
      assert.equal((await page.evaluate(() => (window as any).__pc.stored())).length, 30);
      await ctx.close();
    });
    await step('Group view is registered, fonts load locally and nothing leaves the device', async () => {
      const { ctx, page } = await ctxFor(browser, url, { init: '' });
      const outside: string[] = [];
      page.on('request', (r) => {
        if (!/^(data:|blob:)/.test(r.url()) && !r.url().startsWith(url)) outside.push(r.url());
      });
      await page.reload();
      await page.click('.tab[data-view="group"]');
      assert.equal(await page.locator('#view-group').isVisible(), true);
      assert.match(await text(page, '#view-group'), /Start a group/);
      for (const v of ['live', 'stats', 'report', 'profile']) assert.equal(await page.locator(`#view-${v}`).isVisible(), false, v);
      assert.equal(await page.evaluate(() => location.hash), '#group');
      await page.reload();
      assert.equal(await page.locator('#view-group').isVisible(), true, 'deep link opens the view');
      const fonts = await page.evaluate(async () => {
        await document.fonts.ready;
        return [document.fonts.check('600 16px Inter'), document.fonts.check('400 40px "Instrument Serif"')];
      });
      assert.deepEqual(fonts, [true, true]);
      assert.deepEqual(outside, []);
      await ctx.close();
    });

    for (const [w, h] of [[1280, 800], [390, 844]] as const) {
      await step(`UI screenshots ${w}x${h}`, async () => {
        const { ctx, page, errors } = await ctxFor(browser, url, { width: w, height: h, now: SAMPLE_NOW, init: FAST });
        await page.evaluate(() => (window as any).__pc.ready());
        const shotUi = async (name: string, full = false) => (await page.waitForTimeout(900), page.screenshot({ path: `${SHOTS}/ui-${name}-${w}x${h}.png`, fullPage: full }));
        const clk = new Clock();
        await shotUi('first-run-step1');
        await inject(page, clk.seq(0.4, 5, () => upright()));
        await page.click('#guide-ready');
        await inject(page, clk.seq(5, 5, () => upright()));
        await shotUi('calibrating');
        await inject(page, clk.seq(6, 5, () => upright()));
        await shotUi('first-run-done');
        await page.click('#guide-done');
        await inject(page, clk.seq(4, 5, () => upright()));
        await page.click('#banner-close').catch(() => undefined);
        await shotUi('live-good');
        await inject(page, clk.seq(8, 5, () => ({ ...upright(), earDrop: 0.16 })));
        await shotUi('live-issue');
        await openSettings(page);
        await shotUi('settings');
        await page.evaluate(() => document.getElementById('sheet-body')!.scrollTo(0, 99999));
        await shotUi('settings-bottom');
        await closeSettings(page);
        await page.click('#banner-close').catch(() => undefined);
        await page.evaluate(() => document.getElementById('btn-sample')!.click());
        await shotUi('profile-sample', true);
        await page.click('.tab[data-view="stats"]');
        await shotUi('stats', true);
        await page.click('.tab[data-view="report"]');
        await shotUi('report', true);
        await page.click('#btn-exit-sample');
        await page.click('.tab[data-view="live"]');
        await page.evaluate(() => document.getElementById('btn-play-session')!.click());
        await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Your head is drifting forward', null, { timeout: 30_000 });
        await shotUi('sample-session');
        assert.deepEqual(errors, []);
        await ctx.close();
      });
    }
  } finally {
    await browser.close();
    server.close();
  }
  console.log(results.join('\n'));
  console.log(failures ? `\n${failures} browser check(s) failed` : '\nall browser checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
