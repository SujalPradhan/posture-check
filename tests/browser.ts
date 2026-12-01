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
mkdirSync(SHOTS, { recursive: true });
mkdirSync(REPORT_SHOTS, { recursive: true });

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.svg': 'image/svg+xml',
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
      assert.equal(await page.locator('#opt-overlay').isChecked(), false);
      assert.equal(await page.locator('#set-sounds').isChecked(), false);
      assert.equal(await page.locator('#set-sens').inputValue(), '1');
      assert.equal(await page.locator('#set-fps').inputValue(), '5');
      assert.deepEqual(errors, []);
      await page.screenshot({ path: `${SHOTS}/01-idle.png`, fullPage: true });
      await ctx.close();
    });

    // 2. Real fake-camera frames through the models
    await step('camera permission flow, models load, detection runs on real frames', async () => {
      const { ctx, page, errors } = await ctxFor(browser, url, { camera: true });
      hits.length = 0;
      await page.click('#btn-camera');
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
      assert.ok(['Calibrate to start', 'Face not visible'].includes(hero), hero);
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
      await page.click('#btn-camera');
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Camera blocked');
      assert.match(await text(page, '#hero-sub'), /Allow camera access/);
      assert.match(await text(page, '#btn-camera'), /Start camera/);
      await ctx.close();
    });

    await step('spot check mode samples briefly and turns the camera off', async () => {
      const { ctx, page } = await ctxFor(browser, url, { camera: true });
      await page.selectOption('#set-mode', 'spot');
      await page.click('#btn-camera');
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
      assert.equal(await page.locator('#calib-progress').isVisible(), true);
      await shot('04-calibrating');
      const end = await inject(page, clk.seq(6, 5, () => upright()));
      assert.equal(end.calibration.state, 'ready');
      assert.equal(end.kind, 'good');
      assert.equal(await heroText(page), 'Good');
      const base = await page.evaluate(() => localStorage.getItem('pc.baseline.v1'));
      assert.ok(base && JSON.parse(base).n >= 35);
      assert.equal(await page.locator('#btn-calibrate').innerText(), 'Recalibrate');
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
        const r = document.getElementById('banner')!.getBoundingClientRect();
        window.scrollTo(0, document.documentElement.scrollHeight);
        const last = document.body.lastElementChild!.getBoundingClientRect();
        return { pad: parseFloat(getComputedStyle(document.body).paddingBottom), h: r.height, top: document.getElementById('banner')!.getBoundingClientRect().top, lastBottom: last.bottom, fixed: getComputedStyle(document.getElementById('banner')!).position };
      });
      assert.equal(lay.fixed, 'fixed');
      assert.ok(Math.abs(lay.pad - lay.h) < 1.5, `padding ${lay.pad} vs banner ${lay.h}`);
      assert.ok(lay.lastBottom <= lay.top + 1, 'banner covers content');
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
      assert.equal(await heroText(page), 'Face not visible');
      assert.equal(s.timers.breaks, 1);
      const back = await inject(page, clk.seq(5, 5, () => upright()));
      assert.ok(back.timers.sittingMs < 10_000);
      assert.equal((await page.evaluate(() => (window as any).__pc.state().today)).reduce((n: number, r: any) => n + r.breaks, 0), 1);
      await shot('10-break');
    });

    await step('overlay toggle draws landmarks', async () => {
      await page.check('#opt-overlay');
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
      await page.uncheck('#opt-overlay');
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
      await page.fill('#set-break', '30');
      await page.dispatchEvent('#set-break', 'change');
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
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
      const body = JSON.parse(await readFile((await dl.path())!, 'utf8'));
      assert.ok(body.minutes.length >= 1 && body.minutes[0].issue !== undefined);
      const [dc] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-csv')]);
      const csv = (await readFile((await dc.path())!, 'utf8')).trim().split('\n');
      assert.equal(csv.length, body.minutes.length + 1);
      assert.match(csv[0], /^minute_start,good_s,issue_close_s/);
      await shot('13-stats');
      await page.click('.tab[data-view="live"]');
    });

    await step('settings persist across a reload, together with the baseline and history', async () => {
      await page.fill('#set-sens', '1.3');
      await page.dispatchEvent('#set-sens', 'input');
      await page.uncheck('#check-toggles input[data-key="tilt"]');
      await page.check('#set-sounds');
      await page.check('#set-notify');
      await page.selectOption('#set-fps', '10');
      await page.selectOption('#set-mode', 'spot');
      await page.fill('#set-spot', '20');
      await page.dispatchEvent('#set-spot', 'change');
      await page.reload();
      assert.equal(await page.locator('#set-sens').inputValue(), '1.3');
      assert.equal(await page.locator('#check-toggles input[data-key="tilt"]').isChecked(), false);
      assert.equal(await page.locator('#check-toggles input[data-key="slouch"]').isChecked(), true);
      assert.equal(await page.locator('#set-sounds').isChecked(), true);
      assert.equal(await page.locator('#set-notify').isChecked(), true);
      assert.equal(await page.locator('#set-fps').inputValue(), '10');
      assert.equal(await page.locator('#set-mode').inputValue(), 'spot');
      assert.equal(await page.locator('#set-spot').inputValue(), '20');
      assert.equal(await page.locator('#set-break').inputValue(), '30');
      assert.ok(await page.evaluate(() => localStorage.getItem('pc.baseline.v1')));
      assert.ok((await page.evaluate(() => (window as any).__pc.ready().then(() => (window as any).__pc.stored()))).length > 0, 'history survives the reload in IndexedDB');
      await shot('14-settings-after-reload');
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
      await page.click('#btn-clear');
      await page.waitForLoadState('load');
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Camera is off');
      const left = await page.evaluate(async () => [localStorage.getItem('pc.baseline.v1'), localStorage.getItem('pc.history.v1'), localStorage.getItem('pc.settings.v1'), (await (window as any).__pc.ready().then(() => (window as any).__pc.stored())).length]);
      assert.deepEqual(left, [null, null, null, 0]);
      assert.equal(await page.locator('#set-sens').inputValue(), '1');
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

    await step('laptop size shows hero and preview side by side', async () => {
      const { ctx, page } = await ctxFor(browser, url, { width: 1366, height: 768 });
      const a = await page.locator('#hero').boundingBox();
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
      assert.match(await text(page, '#resumed'), /Tracking resumed\. Your stats continue from/);
      assert.equal(await page.locator('#resumed').isVisible(), true);
      assert.match(await text(page, '#background-note'), /only happens while this page is open/);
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
