import { createServer, type Server } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import assert from 'node:assert/strict';
import type { Frame } from '../src/core/types.ts';
import { closer, frame, jitter, rng, upright, type FrameOpts, type Person } from './fixtures.ts';

const DIST = join(import.meta.dirname, '..', 'dist');
const SHOTS = '/private/tmp/claude-501/-Users-sujal-Mobile-Apps/5102d236-49d8-4b20-bc4c-0f6815aca7f0/scratchpad/posture';
mkdirSync(SHOTS, { recursive: true });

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

const text = (p: Page, sel: string) => p.locator(sel).first().innerText();
const heroText = (p: Page) => text(p, '#hero-text');

async function ctxFor(browser: Browser, url: string, opts: { camera?: boolean; width?: number; height?: number } = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width ?? 1280, height: opts.height ?? 900 }, permissions: opts.camera ? ['camera'] : [], acceptDownloads: true });
  await ctx.addInitScript(STUBS);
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
      const a = await page.evaluate(() => (window as any).__pc.state().frames);
      await page.waitForTimeout(4000);
      const b = await page.evaluate(() => (window as any).__pc.state().frames);
      const fps = (b - a) / 4;
      assert.ok(fps > 2 && fps < 9, `fps ${fps}`);
      results.push(`     real-frame rate ${fps.toFixed(1)} fps, delegate ${st.delegate}, hero "${hero}"`);
      await page.screenshot({ path: `${SHOTS}/02-real-camera.png`, fullPage: true });

      // hidden tab keeps sampling at about 1 fps
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(1500);
      const h0 = await page.evaluate(() => (window as any).__pc.state().frames);
      await page.waitForTimeout(5000);
      const h1 = await page.evaluate(() => (window as any).__pc.state().frames);
      const hfps = (h1 - h0) / 5;
      assert.ok(hfps >= 0.5 && hfps <= 1.6, `hidden fps ${hfps}`);
      results.push(`     hidden-tab rate ${hfps.toFixed(1)} fps`);
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });

      await page.click('#btn-camera');
      assert.equal(await heroText(page), 'Camera is off');
      assert.equal(await page.evaluate(() => (document.getElementById('video') as HTMLVideoElement).srcObject), null);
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
      await page.waitForFunction(() => (window as any).__pc.state().camState === 'on', null, { timeout: 90_000 });
      const live = await page.evaluate(() => !!(document.getElementById('video') as HTMLVideoElement).srcObject);
      assert.ok(live, 'camera on during the sample');
      await page.waitForFunction(() => (window as any).__pc.state().camState === 'sleeping', null, { timeout: 30_000 });
      assert.equal(await page.evaluate(() => (document.getElementById('video') as HTMLVideoElement).srcObject), null);
      assert.match(await text(page, '#cam-info'), /Next check in \d+:\d\d/);
      const n = await page.evaluate(() => (window as any).__pc.state().frames);
      assert.ok(n >= 20 && n <= 70, `sample frames ${n}`);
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
      assert.equal((await page.evaluate(() => (window as any).__pc.state().today)).breaks, 1);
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

    await step('history, export and timeline', async () => {
      const today = await page.evaluate(() => (window as any).__pc.state().today);
      assert.ok(today.goodMs > 0 && today.issueMs > 0 && today.blinks > 10);
      assert.match(await text(page, '#today-stats'), /Good posture\s*\d+%/);
      assert.ok((await page.locator('#history-table tbody tr').count()) >= 1);
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
      const body = JSON.parse(await (await import('node:fs/promises')).readFile((await dl.path())!, 'utf8'));
      assert.ok(Object.keys(body.days).length >= 1);
      assert.ok(Object.values<any>(body.days)[0].timeline);
      const painted = await page.evaluate(() => {
        const c = document.getElementById('timeline') as HTMLCanvasElement;
        return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0);
      });
      assert.equal(painted, true);
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await shot('13-history');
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
      const keep = await page.evaluate(() => [localStorage.getItem('pc.baseline.v1'), localStorage.getItem('pc.history.v1')]);
      assert.ok(keep[0] && keep[1]);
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
      await page.click('#btn-clear');
      await page.waitForLoadState('load');
      await page.waitForFunction(() => document.getElementById('hero-text')!.textContent === 'Camera is off');
      const left = await page.evaluate(() => [localStorage.getItem('pc.baseline.v1'), localStorage.getItem('pc.history.v1'), localStorage.getItem('pc.settings.v1')]);
      assert.deepEqual(left.map((v) => (v ? Object.keys(JSON.parse(v)).length : 0)).slice(0, 2), [0, 0]);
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
