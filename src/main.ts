import './style.css';
import { Engine, type Snapshot } from './core/engine.ts';
import type { Frame } from './core/types.ts';
import { defaultSettings, type Settings } from './core/settings.ts';
import { addAcct, dateKey, emptyDay, minuteOfDay, type DayRecord } from './core/history.ts';
import { defaultSpotCfg, initialSpot, requestSpot, stepSpot, type SpotState } from './core/spot.ts';
import { Tracker } from './vision.ts';
import { Ticker } from './ticker.ts';
import { alertUser, askNotificationPermission } from './notify.ts';
import { Pip, pipSupported } from './pip.ts';
import { drawOverlay } from './overlay.ts';
import { clearAll, loadBaseline, loadHistory, loadSettings, saveBaseline, saveHistory, saveSettings } from './store.ts';
import {
  buildChecks, mmss, renderCalibrationBar, renderCamera, renderChecks, renderEyes, renderHero, renderHistory,
  renderTimeline, renderTimers, syncSettingsForm, type CamState,
} from './ui.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $('video') as HTMLVideoElement;
const overlay = $('overlay') as HTMLCanvasElement;

let settings: Settings = loadSettings();
const engine = new Engine(settings, loadBaseline());
const tracker = new Tracker();
const pip = new Pip();
let days = loadHistory();
let today = dateKey(Date.now());
let camState: CamState = 'off';
let camMessage = '';
let stream: MediaStream | null = null;
let wanted = false;
let busy = false;
let ready = false;
let injecting = false;
let tickCount = 0;
let frameCount = 0;
let lastRun = 0;
let armed = false;
let lastVideoTime = -1;
let lastSnap: Snapshot | null = null;
let spot: SpotState = initialSpot();
let lastSave = 0;
let bannerTimer = 0;
new ResizeObserver(() => {
  const b = $('banner');
  document.body.style.paddingBottom = b.hidden ? '' : `${b.offsetHeight}px`;
}).observe($('banner'));
const stamps: number[] = [];

const ticker = new Ticker(() => void tick());
const interval = () => (document.hidden ? 1000 : Math.round(1000 / settings.fps));

function applySettings(next: Settings) {
  settings = next;
  saveSettings(settings);
  engine.setSettings(settings);
  syncSettingsForm(settings);
  if (wanted) ticker.start(interval());
  render();
}

function showBanner(text: string) {
  $('banner-text').textContent = text;
  $('banner').hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => ($('banner').hidden = true), 20_000);
}

function dayRecord(): DayRecord {
  const key = dateKey(Date.now());
  if (key !== today) today = key;
  return (days[today] ??= emptyDay(today));
}

function persistHistory(force = false) {
  const now = Date.now();
  if (!force && now - lastSave < 5000) return;
  lastSave = now;
  saveHistory(days);
}

function handleSnapshot(snap: Snapshot) {
  lastSnap = snap;
  for (const e of snap.events) {
    if (e.type === 'nudge') {
      showBanner(e.message);
      alertUser(e.message, settings);
    } else if (e.type === 'calibrated') saveBaseline(e.baseline);
  }
  if (snap.acct.dtMs || snap.acct.blinks || snap.acct.breaks || snap.acct.touches || snap.acct.observedMs) {
    days[dayRecord().date] = addAcct(dayRecord(), minuteOfDay(Date.now()), snap.acct);
    persistHistory();
  }
  render();
}

function onFrame(frame: Frame): Snapshot {
  frameCount++;
  stamps.push(frame.t);
  while (stamps.length && frame.t - stamps[0] > 3000) stamps.shift();
  const snap = engine.step(frame);
  if (settings.overlay) drawOverlay(overlay, frame);
  handleSnapshot(snap);
  return snap;
}

async function tick() {
  if (!wanted || injecting || !ready) return;
  const now = performance.now();
  if (settings.mode === 'spot') {
    const r = stepSpot(spot, now, { ...defaultSpotCfg, everyMs: settings.spotEveryMin * 60_000 });
    spot = r.state;
    if (r.event === 'start') {
      if (!(await openStream(true))) {
        stop(false);
        return;
      }
      camState = 'on';
      spot = { ...spot, startedAt: performance.now() };
      armed = true;
    }
    if (r.event === 'end') {
      closeStream();
      camState = 'sleeping';
      render();
    }
    if (spot.phase !== 'sampling') return;
  }
  if (busy || camState !== 'on' || video.readyState < 2 || !video.videoWidth) return;
  if (now - lastRun < interval() * 0.8) return;
  if (video.currentTime === lastVideoTime && !document.hidden) return;
  lastRun = now;
  lastVideoTime = video.currentTime;
  busy = true;
  try {
    const hands = settings.touch && settings.mode === 'continuous' && tickCount++ % 3 === 0;
    onFrame(await tracker.detect(video, now, hands && tracker.hasHands));
    if (armed) {
      armed = false;
      spot = { ...spot, startedAt: performance.now() };
    }
  } catch (e) {
    camMessage = `Detection stopped: ${String(e).slice(0, 80)}`;
  } finally {
    busy = false;
  }
}

async function openStream(quiet = false): Promise<boolean> {
  if (!navigator.mediaDevices?.getUserMedia) {
    camState = 'error';
    camMessage = 'This page needs a secure context (https or localhost) to use the camera.';
    return false;
  }
  if (!quiet) {
    camState = 'asking';
    render();
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 15 } },
      audio: false,
    });
  } catch (e) {
    const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    camState = denied ? 'denied' : 'error';
    camMessage = denied ? '' : 'No camera was found or it is in use by another app.';
    return false;
  }
  video.srcObject = stream;
  await video.play().catch(() => undefined);
  lastVideoTime = -1;
  return true;
}

function closeStream() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
}

async function start() {
  wanted = true;
  try {
    localStorage.setItem('pc.autostart', '1');
  } catch {
    /* storage unavailable */
  }
  if (!(await openStream())) {
    wanted = false;
    render();
    return;
  }
  if (settings.mode === 'spot') {
    closeStream();
    spot = { ...initialSpot(), nextAt: performance.now() };
  }
  camState = settings.mode === 'continuous' ? 'loading' : 'sleeping';
  render();
  try {
    await tracker.load(settings.touch && settings.mode === 'continuous');
  } catch (e) {
    camState = 'error';
    camMessage = `Models failed to load: ${String(e).slice(0, 80)}`;
    wanted = false;
    closeStream();
    render();
    return;
  }
  if (settings.mode === 'continuous') camState = 'on';
  ready = true;
  ticker.start(interval());
  render();
}

function stop(user = true) {
  wanted = false;
  ready = false;
  ticker.stop();
  closeStream();
  camState = 'off';
  drawOverlay(overlay, null);
  if (user) {
    try {
      localStorage.removeItem('pc.autostart');
    } catch {
      /* storage unavailable */
    }
  }
  render();
}

function heroFor(): { kind: string; text: string; sub: string } {
  if (camState === 'denied') return { kind: 'idle', text: 'Camera blocked', sub: 'Allow camera access for this page in your browser settings, then press Start camera.' };
  if (camState === 'error') return { kind: 'idle', text: 'Camera problem', sub: camMessage };
  if (camState === 'asking') return { kind: 'idle', text: 'Waiting for permission', sub: 'Choose Allow in the browser prompt. Video never leaves this device.' };
  if (camState === 'loading') return { kind: 'idle', text: 'Loading models', sub: 'This runs on your device and takes a few seconds.' };
  const s = lastSnap;
  if (!s || (camState === 'off' && !injecting)) {
    return { kind: 'idle', text: 'Camera is off', sub: engine.baseline ? 'Start the camera to resume.' : 'Start the camera, then sit upright and calibrate for 10 seconds.' };
  }
  const c = s.calibration;
  if (s.status.kind === 'calibrate') {
    if (c.state === 'running') return { kind: 'calibrate', text: 'Calibrating', sub: 'Sit upright, look at the screen and hold still.' };
    if (c.state === 'failed') return { kind: 'calibrate', text: 'Calibrate to start', sub: `Only ${c.valid} clear samples. Make sure your face and shoulders are in view, then try again.` };
    return { kind: 'calibrate', text: 'Calibrate to start', sub: 'Sit upright, look at the screen, then press Calibrate.' };
  }
  if (s.status.kind === 'good') return { kind: 'good', text: 'Good', sub: settings.mode === 'spot' ? 'Last check was within your baseline.' : 'Your posture is within your baseline.' };
  if (s.status.kind === 'issue') return { kind: 'issue', text: s.status.text, sub: 'Change from your own baseline.' };
  if (s.status.kind === 'away') return { kind: 'unknown', text: 'Face not visible', sub: 'Step back into view. Two minutes away counts as a break.' };
  return { kind: 'unknown', text: 'Cannot assess posture', sub: 'Too few landmarks are visible. Check lighting and framing.' };
}

function render() {
  const h = heroFor();
  renderHero(h.kind, h.text, h.sub);
  renderCalibrationBar(lastSnap?.calibration.state === 'running' ? lastSnap.calibration.progress : null);
  ($('btn-calibrate') as HTMLButtonElement).disabled = !(camState === 'on' || injecting);
  ($('btn-calibrate') as HTMLButtonElement).textContent = engine.baseline ? 'Recalibrate' : 'Calibrate';
  const rate = stamps.length > 1 ? Math.round(((stamps.length - 1) * 1000) / (stamps[stamps.length - 1] - stamps[0])) : 0;
  const info = camState === 'on' ? `${tracker.delegate || 'CPU'}, ${rate} fps` : camState === 'sleeping' ? `Next check in ${mmss(Math.max(0, (spot.nextAt ?? 0) - performance.now()))}` : camState === 'off' ? 'Off' : camState;
  renderCamera(camState, injecting && camState === 'off' ? 'Test input' : info);
  if (lastSnap) {
    renderChecks(lastSnap.checks);
    renderEyes(lastSnap, settings.mode === 'spot');
    const extra = settings.mode === 'spot' && camState === 'sleeping' && lastSnap.present ? performance.now() - lastSnap.t : 0;
    renderTimers(lastSnap, settings, settings.mode === 'spot', extra);
  }
  renderTimeline(days[today] ?? null);
  renderHistory(days, today);
  if (document.hidden) document.title = `${h.text} - Posture check`;
  else document.title = 'Posture check';
  pip.update(h.text, lastSnap ? `Sitting ${Math.floor(lastSnap.timers.sittingMs / 60000)} min` : h.sub, h.kind === 'good' ? '#3b8a66' : h.kind === 'issue' ? '#b8523a' : '#1f2a2e');
}

function bind() {
  buildChecks(settings, (key, on) => {
    if (key in settings.checks) applySettings({ ...settings, checks: { ...settings.checks, [key]: on } });
    else applySettings({ ...settings, [key]: on });
    if (key === 'touch' && on && wanted) void tracker.load(true);
  });
  syncSettingsForm(settings);
  $('btn-camera').addEventListener('click', () => (wanted ? stop() : void start()));
  $('btn-calibrate').addEventListener('click', () => {
    engine.requestCalibration();
    $('banner').hidden = true;
  });
  $('banner-close').addEventListener('click', () => ($('banner').hidden = true));
  $('opt-overlay').addEventListener('change', (e) => {
    applySettings({ ...settings, overlay: (e.target as HTMLInputElement).checked });
    if (!settings.overlay) drawOverlay(overlay, null);
  });
  $('set-sens').addEventListener('input', (e) => applySettings({ ...settings, sensitivity: Number((e.target as HTMLInputElement).value) }));
  $('set-mode').addEventListener('change', (e) => {
    const mode = (e.target as HTMLSelectElement).value === 'spot' ? 'spot' : 'continuous';
    const was = wanted;
    if (was) stop(false);
    applySettings({ ...settings, mode });
    if (was) void start();
  });
  $('set-spot').addEventListener('change', (e) => applySettings({ ...settings, spotEveryMin: Number((e.target as HTMLInputElement).value) || 15 }));
  $('set-fps').addEventListener('change', (e) => applySettings({ ...settings, fps: Number((e.target as HTMLSelectElement).value) }));
  $('set-break').addEventListener('change', (e) => applySettings({ ...settings, breakEveryMin: Number((e.target as HTMLInputElement).value) || 45 }));
  $('set-sounds').addEventListener('change', (e) => applySettings({ ...settings, sounds: (e.target as HTMLInputElement).checked }));
  $('set-notify').addEventListener('change', async (e) => {
    const box = e.target as HTMLInputElement;
    const on = box.checked ? await askNotificationPermission() : false;
    box.checked = on;
    applySettings({ ...settings, notifications: on });
  });
  $('btn-export').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), days }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `posture-history-${today}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('btn-clear').addEventListener('click', () => {
    if (!confirm('Delete all stored history, calibration and settings from this browser?')) return;
    clearAll();
    days = {};
    engine.setBaseline(null);
    settings = defaultSettings();
    engine.setSettings(settings);
    buildChecks(settings, () => undefined);
    location.reload();
  });
  if (pipSupported()) {
    const b = $('btn-pip');
    b.hidden = false;
    b.addEventListener('click', () => void pip.toggle().then(render));
  }
  document.addEventListener('visibilitychange', () => {
    if (wanted) ticker.start(interval());
    if (document.hidden) persistHistory(true);
    render();
  });
  addEventListener('pagehide', () => persistHistory(true));
  addEventListener('resize', () => renderTimeline(days[today] ?? null));
  setInterval(render, 1000);
}

bind();
render();

if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  (window as unknown as Record<string, unknown>).__pc = {
    inject(frame: Frame) {
      injecting = true;
      return onFrame(frame);
    },
    state: () => ({ settings, baseline: engine.baseline, snap: lastSnap, today: days[today] ?? null, camState, delegate: tracker.delegate, frames: frameCount }),
  };
}

try {
  if (localStorage.getItem('pc.autostart') === '1' && navigator.permissions) {
    navigator.permissions.query({ name: 'camera' as PermissionName }).then((p) => {
      if (p.state === 'granted') void start();
    }).catch(() => undefined);
  }
} catch {
  /* storage unavailable */
}
