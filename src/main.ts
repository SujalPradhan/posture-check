import { gateNudge, initialQuiet } from './core/quiet.ts';
import '@fontsource/inter/latin-400.css';
import '@fontsource/inter/latin-500.css';
import '@fontsource/inter/latin-600.css';
import '@fontsource/inter/latin-700.css';
import '@fontsource/instrument-serif/latin-400.css';
import '@fontsource/instrument-serif/latin-400-italic.css';
import './style.css';
import { hydrateIcons } from './icons.ts';
import { Engine, type Snapshot } from './core/engine.ts';
import type { Frame } from './core/types.ts';
import { defaultSettings, type Settings } from './core/settings.ts';
import { FLUSH_MS } from './core/history-store.ts';
import { legacyToMinutes, sanitizeMinute, type MinuteRec } from './core/minutes.ts';
import { buildReport, reportText } from './core/report.ts';
import { rangeBounds, selectRange, startOfDay, totals, type RangeId } from './core/insights.ts';
import { ISSUE_FIX } from './core/checks.ts';
import { buildProfile } from './core/profile.ts';
import { SampleMode } from './core/sample-mode.ts';
import { SAMPLE_PERSON } from './core/sample.ts';
import { guideAt, SampleSession, scriptedPose, SESSION_MS, STEP_MS } from './core/session.ts';
import { SessionStats } from './core/session-stats.ts';
import { renderProfile } from './profile-ui.ts';
import { initGroup } from './group-ui.ts';
import { drawFigure } from './figure.ts';
import { toCsv, toJson } from './core/export.ts';
import { createStore } from './db.ts';
import { defaultSpotCfg, initialSpot, requestSpot, stepSpot, type SpotState } from './core/spot.ts';
import { Tracker } from './vision.ts';
import { Ticker } from './ticker.ts';
import { alertUser, askNotificationPermission } from './notify.ts';
import { Pip, pipSupported } from './pip.ts';
import { drawOverlay } from './overlay.ts';
import { clearAll, dropLegacyHistory, loadBaseline, loadGuide, loadLegacyHistory, loadName, loadSettings, saveBaseline, saveGuide, saveName, saveSettings, type GuidePhase } from './store.ts';
import { buildRangeBar, renderCauses, renderDaily, renderReport, renderScore, renderSummaries, renderTrend, syncRangeBar } from './stats-ui.ts';
import {
  announce, buildChecks, mmss, renderCalibrationBar, renderCamera, renderChecks, renderEyes, renderGuide, renderHero, renderStatusPills,
  renderSessionStrip, renderTimeline, renderTimers, setTimelineMode, syncSettingsForm, type CamState,
} from './ui.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $('video') as HTMLVideoElement;
const overlay = $('overlay') as HTMLCanvasElement;

let settings: Settings = loadSettings();
const engine = new Engine(settings, loadBaseline());
const tracker = new Tracker();
const pip = new Pip();
const { backend, store } = createStore();
/** A view is a [data-v] section directly inside #main plus a tab with the same data-view. Add the name here to register one. */
const VIEWS = ['live', 'stats', 'report', 'profile', 'group'] as const;
type View = (typeof VIEWS)[number];
const isView = (v: string): v is View => (VIEWS as readonly string[]).includes(v);
/** Optional per-view hooks for views that draw themselves. render runs on data refreshes while the view is open, enter when it opens. */
const viewHooks: Partial<Record<View, { render?: () => void; enter?: () => void }>> = {};
let view: View = 'live';
let range: RangeId = 'today';
let profileName = loadName();
const sampleMode = new SampleMode(store);
const shown = () => sampleMode.store;
const nowMs = () => sampleMode.now();
let session: SampleSession | null = null;
let sessionTimer = 0;
let sessionStart = 0;
let sessionStats: SessionStats | null = null;
let figureFrame = 0;
let before: { view: View; range: RangeId } | null = null;
let todayInfo: { pct: number | null; fix: string; has: boolean } = { pct: null, fix: '-', has: false };
let storeReady = false;
let lastData = 0;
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
let bannerTimer = 0;
new ResizeObserver(() => {
  const h = $('bars').offsetHeight;
  document.documentElement.style.scrollPaddingTop = `${h}px`;
  document.documentElement.style.setProperty('--bars-h', `${h}px`);
}).observe($('bars'));
let guidePhase: GuidePhase = loadGuide() ?? (engine.baseline ? 'done' : 'new');
let guideForce = false;
let sheetReturn: HTMLElement | null = null;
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

function setGuide(p: GuidePhase) {
  guidePhase = p;
  saveGuide(p);
}

function showBanner(text: string) {
  $('banner-text').textContent = text;
  $('banner').hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => ($('banner').hidden = true), 20_000);
}

function persist(force = false) {
  if (!store.hasPending()) return;
  if (force || Date.now() - store.lastFlush >= FLUSH_MS) void store.flush();
}

let quiet = initialQuiet();

function handleSnapshot(snap: Snapshot, scripted = false, at = 0) {
  lastSnap = snap;
  for (const e of snap.events) {
    if (e.type === 'nudge') {
      if (!scripted) {
        const g = gateNudge(quiet, snap.t, settings);
        quiet = g.state;
        if (!g.deliver) continue;
      }
      showBanner(e.message);
      if (scripted) sessionStats?.note(e.message);
      alertUser(e.message, settings);
    } else if (e.type === 'calibrated' && !scripted) {
      saveBaseline(e.baseline);
      if (guidePhase === 'new') setGuide('finish');
    }
  }
  if (scripted) {
    sessionStats?.add(at, snap.acct, snap.timers.twentyPhase === 'looking');
    return;
  }
  if (snap.acct.dtMs || snap.acct.blinks || snap.acct.breaks || snap.acct.touches || snap.acct.observedMs) {
    store.addAcct(Date.now(), snap.acct);
    persist();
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
  if (!wanted || injecting || !ready || session) return;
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
  if (session) stopSession(false);
  $('session-end').hidden = true;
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
  if (!s || (camState === 'off' && !injecting && !session)) {
    if (camState === 'sleeping') return { kind: 'idle', text: 'Resting between checks', sub: `The camera is off until the next spot check in ${mmss(Math.max(0, (spot.nextAt ?? 0) - performance.now()))}.` };
    return { kind: 'idle', text: 'Camera is off', sub: engine.baseline ? 'Start the camera to resume.' : 'Start the camera, then sit how you normally sit and calibrate for 10 seconds.' };
  }
  const c = s.calibration;
  if (s.status.kind === 'calibrate') {
    if (c.state === 'running') return { kind: 'calibrate', text: 'Calibrating', sub: 'Keep looking at the screen you use most and hold still.' };
    if (c.state === 'failed') return { kind: 'calibrate', text: 'Calibrate to start', sub: `Only ${c.valid} clear samples. Make sure your face and shoulders are in view, then try again.` };
    return { kind: 'calibrate', text: 'Calibrate to start', sub: 'Sit how you normally sit, look at the screen you use most, then press Calibrate.' };
  }
  if (s.status.kind === 'good') {
    const t = s.timers;
    if (t.breakDue) return { kind: 'notice', text: 'Time for a break', sub: `You have been sitting for ${Math.floor(t.sittingMs / 60000)} min. Stand up and move around.` };
    if (t.twentyPhase === 'due') return { kind: 'notice', text: 'Time for a 20-20-20 break', sub: 'Look at something far away for 20 seconds.' };
    if (t.twentyPhase === 'looking') return { kind: 'notice', text: 'Keep looking away', sub: `${Math.max(0, Math.ceil((20_000 - t.twentyLookMs) / 1000))} seconds left. It pauses if you look back at the screen.` };
    if (s.eyes.lowRate) return { kind: 'notice', text: 'Blink more', sub: 'You are blinking less than usual. Look away from the screen and blink a few times.' };
    return { kind: 'good', text: 'Looking good', sub: settings.mode === 'spot' ? 'Your last check was fine.' : 'Your posture is on track. Keep it up.' };
  }
  if (s.status.kind === 'issue') {
    const id = s.status.check;
    const dir = Math.sign(s.checks.find((c) => c.id === id)?.value ?? 0);
    return { kind: 'issue', text: s.status.text, sub: id ? ISSUE_FIX[id](dir) : 'Adjust your position.' };
  }
  if (s.status.kind === 'away') return { kind: 'unknown', text: 'Away', sub: 'Your face is not in view. Step back in and tracking carries on. Two minutes away counts as a break.' };
  return { kind: 'unknown', text: 'Cannot assess posture', sub: 'Too few landmarks are visible. Check lighting and make sure your shoulders are in frame.' };
}

function renderToday(all: MinuteRec[], now: number) {
  const recs = selectRange(all, 'today', now);
  const t = totals(recs);
  const rep = buildReport(all, 'today', now);
  todayInfo = { pct: t.goodPct, has: t.trackedS >= 60, fix: rep.enough ? rep.action : 'Advice appears after 20 minutes of tracking.' };
}

function renderData(force = false) {
  const wall = Date.now();
  if (!force && wall - lastData < 5000) return;
  lastData = wall;
  const now = nowMs();
  const all = shown().all();
  if (!session) renderTimeline(selectRange(all, 'today', now), startOfDay(now));
  renderToday(all, now);
  if (view === 'live') return;
  const hook = viewHooks[view];
  if (hook) {
    hook.render?.();
    return;
  }
  if (view === 'profile') {
    const sample = sampleMode.active;
    renderProfile(buildProfile(all, now), sample
      ? { sample, name: SAMPLE_PERSON.name, role: SAMPLE_PERSON.role }
      : { sample, name: profileName, role: 'Tracked on this device' });
    return;
  }
  const recs = selectRange(all, range, now);
  const rep = buildReport(all, range, now);
  const sample = sampleMode.active;
  $('stats-cta').hidden = sample || rep.enough;
  $('report-cta').hidden = sample || rep.enough;
  if (view === 'stats') {
    renderScore(recs, range);
    renderTrend(all, range, now);
    renderCauses(recs);
    renderSummaries(recs);
    renderDaily(all);
  } else renderReport(rep, sample);
}

function setView(v: View) {
  const changed = v !== view;
  view = v;
  $('main').dataset.view = v;
  document.body.dataset.view = v;
  for (const sec of document.querySelectorAll<HTMLElement>('#main > [data-v]')) sec.hidden = sec.dataset.v !== v;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tab')) {
    const on = b.dataset.view === v;
    b.setAttribute('aria-pressed', String(on));
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  $('view-bar').hidden = v !== 'stats' && v !== 'report';
  try {
    history.replaceState(null, '', v === 'live' ? location.pathname + location.search : `#${v}`);
  } catch {
    /* history unavailable */
  }
  if (changed) window.scrollTo({ top: 0, behavior: 'instant' });
  viewHooks[v]?.enter?.();
  renderData(true);
}

function setRange(r: RangeId) {
  range = r;
  syncRangeBar(r);
  renderData(true);
}

function showResumed() {
  const all = store.all();
  const box = $('resumed');
  if (!all.length || sampleMode.active) {
    box.hidden = true;
    return;
  }
  const last = all.reduce((m, r) => Math.max(m, r.t), 0) + 60_000;
  const d = new Date(last);
  const when = d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  box.textContent = `Tracking resumed. Your stats continue from ${when}.${wanted ? '' : ' Start the camera to keep recording.'}`;
  box.hidden = false;
}

function guideStepNow(): 1 | 2 | 3 | 4 {
  if (engine.baseline) return 4;
  if (!(camState === 'on' || camState === 'sleeping' || injecting)) return 1;
  return lastSnap?.calibration.state === 'running' ? 3 : 2;
}

function guideMessage(step: number): string {
  if (step === 1 && camState === 'denied') return 'The camera is blocked. Allow camera access for this page in your browser settings, then try again.';
  if (step === 1 && camState === 'error') return camMessage;
  const c = lastSnap?.calibration;
  if (step === 2 && c?.state === 'failed') return `Only ${c.valid} clear samples. Make sure your face and shoulders are in view, then try again.`;
  return '';
}

function render() {
  const h = heroFor();
  renderHero(h.kind, h.text, h.sub);
  const calib = lastSnap?.calibration.state === 'running' ? lastSnap.calibration.progress : null;
  renderCalibrationBar(calib);
  renderStatusPills(h.kind, h.kind === 'calibrate' && calib !== null ? `Calibrating ${Math.round(calib * 100)}%` : h.text);
  announce(`${h.text}. ${h.sub}`);
  const step = guideStepNow();
  const guideOn = !session && (guideForce || guidePhase !== 'done');
  const notifySupported = 'Notification' in window;
  renderGuide({
    show: guideOn, step, cam: camState, message: guideMessage(step), notifications: settings.notifications,
    notifyBlocked: notifySupported && Notification.permission === 'denied' && !settings.notifications, notifySupported,
  });
  $('guide-done').textContent = guidePhase === 'done' ? 'Close' : 'Start tracking';
  $('btn-sample').hidden = sampleMode.active || !!engine.baseline;
  $('btn-play-session').hidden = !!engine.baseline && !session;
  $('btn-play-session').textContent = session ? 'Stop sample session' : 'Play sample session';
  $('sample-bar').hidden = !sampleMode.active;
  const sessionNow = session ? sessionStats : null;
  const pct = sessionNow ? sessionNow.pct : todayInfo.pct;
  const topCause = sessionNow?.topCause ?? null;
  $('hero-today').hidden = !(sessionNow ? sessionNow.tracked > 0 : todayInfo.has);
  $('today-label').textContent = sessionNow ? 'Good posture so far' : 'Good posture today';
  $('fix-label').textContent = sessionNow ? 'Top fix so far' : 'Top fix today';
  $('today-pct').textContent = pct === null ? '-' : `${pct}%`;
  ($('today-bar') as HTMLElement).style.width = `${pct ?? 0}%`;
  $('today-fix').textContent = sessionNow ? (topCause ? ISSUE_FIX[topCause](1) : 'Nothing so far.') : todayInfo.fix;
  renderSessionPanel();
  ($('btn-calibrate') as HTMLButtonElement).disabled = !(camState === 'on' || injecting);
  ($('btn-calibrate') as HTMLButtonElement).textContent = engine.baseline ? 'Recalibrate' : 'Calibrate';
  const rate = stamps.length > 1 ? Math.round(((stamps.length - 1) * 1000) / (stamps[stamps.length - 1] - stamps[0])) : 0;
  const info = camState === 'on' ? `${tracker.delegate || 'CPU'}, ${rate} fps` : camState === 'sleeping' ? `Next check in ${mmss(Math.max(0, (spot.nextAt ?? 0) - performance.now()))}` : camState === 'off' ? 'Off' : camState;
  renderCamera(camState, injecting && camState === 'off' ? 'Test input' : info);
  for (const id of ['btn-pip', 'set-pip']) {
    const b = document.getElementById(id);
    if (b) b.textContent = pip.open ? (id === 'btn-pip' ? 'Close mini window' : 'Close') : id === 'btn-pip' ? 'Mini window' : 'Open';
  }
  if (lastSnap) {
    renderChecks(lastSnap.checks);
    renderEyes(lastSnap, settings.mode === 'spot');
    const extra = settings.mode === 'spot' && camState === 'sleeping' && lastSnap.present ? performance.now() - lastSnap.t : 0;
    renderTimers(lastSnap, settings, settings.mode === 'spot', extra);
  }
  renderData();
  if (document.hidden) document.title = `${h.text} - Posture check`;
  else document.title = 'Posture check';
  pip.update(h.text, lastSnap ? `Sitting ${Math.floor(lastSnap.timers.sittingMs / 60000)} min` : h.sub, h.kind);
}

function renderSessionPanel() {
  const on = !!session;
  $('session-panel').hidden = !on;
  $('video-wrap').classList.toggle('sim', on);
  $('sample-figure').hidden = !on;
  setTimelineMode(on, SESSION_MS);
  if (!session || !sessionStats) return;
  const g = guideAt(session.elapsed);
  $('session-caption').textContent = `Step ${g.index + 1} of ${g.total}: ${g.title}`;
  $('session-explain').textContent = g.caption;
  const pctDone = Math.min(100, Math.round((session.elapsed / SESSION_MS) * 100));
  ($('session-progress').firstElementChild as HTMLElement).style.width = `${pctDone}%`;
  $('session-progress').setAttribute('aria-valuenow', String(pctDone));
  renderSessionStrip(sessionStats.strip());
}

function figureLoop() {
  if (!session) return;
  const p = Math.min(SESSION_MS, performance.now() - sessionStart);
  const pose = scriptedPose(p);
  const away = pose.away ? 1 : 0;
  const label = away ? 'Looking away' : pose.slouch > 0.5 ? 'Slouching' : pose.forward > 0.5 ? 'Head forward' : 'Upright';
  const kind = $('hero').dataset.kind;
  const css = getComputedStyle(document.documentElement);
  const tone = css.getPropertyValue(kind === 'issue' ? '--bad' : kind === 'notice' ? '--warn' : '--good').trim();
  drawFigure($('sample-figure') as HTMLCanvasElement, { forward: pose.forward, slouch: pose.slouch, away }, tone, label, Math.sin(p / 700) * 0.5);
  figureFrame = requestAnimationFrame(figureLoop);
}

function showEnd(stats: SessionStats) {
  const pct = stats.pct;
  $('end-score').textContent = pct === null ? 'Sample session finished.' : `You sat well for ${pct}% of the session.`;
  const items = ['The app learned your normal posture first, then watched for changes.', ...stats.nudges.map((n) => `It nudged you: ${n}`)];
  const fix = stats.topCause;
  if (fix) items.push(`Top fix: ${ISSUE_FIX[fix](1)}`);
  $('end-list').replaceChildren(...items.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  $('session-end').hidden = false;
}

function stopSession(finished: boolean) {
  if (!session) return;
  clearInterval(sessionTimer);
  cancelAnimationFrame(figureFrame);
  const stats = sessionStats;
  session = null;
  sessionStats = null;
  lastSnap = engine.snapshot;
  $('banner').hidden = true;
  if (finished && stats) showEnd(stats);
  renderData(true);
  render();
}

function playSession() {
  if (session) return;
  if (wanted) stop(false);
  if (sampleMode.active) exitSample();
  $('banner').hidden = true;
  $('session-end').hidden = true;
  setView('live');
  session = new SampleSession({ ...defaultSettings(), sounds: settings.sounds, notifications: settings.notifications });
  sessionStats = new SessionStats(SESSION_MS);
  lastSnap = session.last;
  sessionStart = performance.now();
  sessionTimer = window.setInterval(() => {
    if (!session) return;
    const snaps = session.advanceTo(performance.now() - sessionStart);
    snaps.forEach((sn, i) => handleSnapshot(sn, true, session!.elapsed - (snaps.length - 1 - i) * STEP_MS));
    if (session.done) stopSession(true);
    else render();
  }, 250);
  render();
  figureFrame = requestAnimationFrame(figureLoop);
}

async function enterSample() {
  if (sampleMode.active) return;
  if (session) stopSession(false);
  $('session-end').hidden = true;
  before = { view, range };
  await sampleMode.enter();
  range = '7d';
  syncRangeBar(range);
  $('btn-clear').hidden = true;
  $('store-note').textContent = 'Sample data. Exports are labelled sample, and nothing here is saved or mixed with your own history.';
  showResumed();
  setView(view === 'live' ? 'profile' : view);
  render();
}

function exitSample() {
  if (!sampleMode.active) return;
  sampleMode.exit();
  $('btn-clear').hidden = false;
  $('store-note').textContent = 'Stored only in this browser, kept for 90 days. Tracking only happens while this page is open.';
  if (before) {
    range = before.range;
    syncRangeBar(range);
    setView(before.view);
  }
  before = null;
  showResumed();
  renderData(true);
  render();
}

function openSettings() {
  const sheet = $('settings-sheet');
  if (sheet.dataset.open === 'true') return;
  sheetReturn = document.activeElement as HTMLElement | null;
  sheet.dataset.open = 'true';
  $('sheet-scrim').dataset.open = 'true';
  $('btn-settings').setAttribute('aria-expanded', 'true');
  document.documentElement.classList.add('sheet-open');
  for (const id of ['bars', 'main']) ($(id) as HTMLElement).inert = true;
  $('sheet-body').scrollTop = 0;
  $('settings-close').focus({ preventScroll: true });
}

function closeSettings() {
  const sheet = $('settings-sheet');
  if (sheet.dataset.open !== 'true') return;
  sheet.dataset.open = 'false';
  $('sheet-scrim').dataset.open = 'false';
  $('btn-settings').setAttribute('aria-expanded', 'false');
  document.documentElement.classList.remove('sheet-open');
  for (const id of ['bars', 'main']) ($(id) as HTMLElement).inert = false;
  (sheetReturn ?? $('btn-settings')).focus({ preventScroll: true });
  sheetReturn = null;
}

function bindSheet() {
  $('btn-settings').addEventListener('click', openSettings);
  $('settings-close').addEventListener('click', closeSettings);
  $('sheet-scrim').addEventListener('click', closeSettings);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSettings();
  });
}

function bind() {
  buildChecks(settings, (key, on) => {
    if (key in settings.checks) applySettings({ ...settings, checks: { ...settings.checks, [key]: on } });
    else applySettings({ ...settings, [key]: on });
    if (key === 'touch' && on && wanted) void tracker.load(true);
  });
  syncSettingsForm(settings);
  hydrateIcons();
  $('btn-camera').addEventListener('click', () => (wanted ? stop() : void start()));
  $('guide-start').addEventListener('click', () => void start());
  $('guide-ready').addEventListener('click', () => {
    engine.requestCalibration();
    $('banner').hidden = true;
    render();
  });
  const closeGuide = () => {
    guideForce = false;
    setGuide('done');
    render();
  };
  $('guide-done').addEventListener('click', closeGuide);
  $('guide-close').addEventListener('click', closeGuide);
  $('btn-help').addEventListener('click', () => {
    guideForce = true;
    setView('live');
    render();
    $('guide').scrollIntoView({ block: 'start' });
  });
  $('head-status').addEventListener('click', () => setView('live'));
  $('fr-stats').addEventListener('click', () => setView('stats'));
  $('fr-profile').addEventListener('click', () => setView('profile'));
  $('fr-enable-notify').addEventListener('click', async () => {
    const ok = await askNotificationPermission();
    applySettings({ ...settings, notifications: ok });
  });
  bindSheet();
  for (const id of ['btn-sample', 'guide-sample', 'stats-sample', 'report-sample', 'profile-sample']) $(id).addEventListener('click', () => void enterSample());
  for (const id of ['btn-play-session', 'guide-play']) $(id).addEventListener('click', () => (session ? stopSession(false) : playSession()));
  $('end-sample').addEventListener('click', () => void enterSample());
  $('end-camera').addEventListener('click', () => void start());
  $('end-dismiss').addEventListener('click', () => ($('session-end').hidden = true));
  $('btn-exit-sample').addEventListener('click', exitSample);
  const setDetails = (on: boolean) => {
    $('main').dataset.details = on ? 'on' : 'off';
    $('btn-details').setAttribute('aria-expanded', String(on));
    $('btn-details').textContent = on ? 'Hide details' : 'Details';
    try {
      localStorage.setItem('pc.details', on ? '1' : '0');
    } catch {
      /* storage unavailable */
    }
  };
  try {
    if (localStorage.getItem('pc.details') === '1') setDetails(true);
  } catch {
    /* storage unavailable */
  }
  $('btn-details').addEventListener('click', () => setDetails($('main').dataset.details !== 'on'));
  $('btn-calibrate').addEventListener('click', () => {
    engine.requestCalibration();
    $('banner').hidden = true;
  });
  $('banner-close').addEventListener('click', () => ($('banner').hidden = true));
  for (const box of document.querySelectorAll<HTMLInputElement>('input[data-setting]')) {
    box.addEventListener('change', () => {
      applySettings({ ...settings, [box.dataset.setting!]: box.checked });
      if (!settings.overlay) drawOverlay(overlay, null);
    });
  }
  for (const group of document.querySelectorAll<HTMLElement>('.seg-set')) {
    group.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest('button');
      if (!b || !group.contains(b)) return;
      const key = group.dataset.setting!;
      if (key === 'mode') {
        const mode = b.dataset.value === 'spot' ? 'spot' : 'continuous';
        if (mode === settings.mode) return;
        const was = wanted;
        if (was) stop(false);
        applySettings({ ...settings, mode });
        if (was) void start();
      } else applySettings({ ...settings, [key]: Number(b.dataset.value) });
    });
  }
  $('set-sens').addEventListener('input', (e) => applySettings({ ...settings, sensitivity: Number((e.target as HTMLInputElement).value) }));
  $('set-spot').addEventListener('change', (e) => applySettings({ ...settings, spotEveryMin: Number((e.target as HTMLInputElement).value) || 15 }));
  $('set-break').addEventListener('change', (e) => applySettings({ ...settings, breakEveryMin: Number((e.target as HTMLInputElement).value) || 45 }));
  $('set-notify').addEventListener('change', async (e) => {
    const box = e.target as HTMLInputElement;
    const on = box.checked ? await askNotificationPermission() : false;
    box.checked = on;
    applySettings({ ...settings, notifications: on });
  });
  const download = (name: string, body: string, type: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const stamp = () => new Date().toISOString().slice(0, 10);
  const name = () => (sampleMode.active ? 'posture-sample' : 'posture-history');
  $('btn-export').addEventListener('click', () => download(`${name()}-${stamp()}.json`, toJson(shown().all(), new Date(), sampleMode.active), 'application/json'));
  $('btn-export-csv').addEventListener('click', () => download(`${name()}-${stamp()}.csv`, toCsv(shown().all(), sampleMode.active), 'text/csv'));
  $('btn-clear').addEventListener('click', async () => {
    if (!confirm('Delete all stored history, calibration and settings from this browser?')) return;
    stop(false);
    await store.clear().catch(() => undefined);
    clearAll();
    location.reload();
  });
  for (const t of document.querySelectorAll<HTMLButtonElement>('.tab')) t.addEventListener('click', () => setView(t.dataset.view as View));
  $('btn-open-data').addEventListener('click', () => {
    openSettings();
    $('group-data').scrollIntoView({ block: 'start' });
  });
  buildRangeBar(range, setRange);
  $('profile-name').addEventListener('input', (e) => {
    profileName = (e.target as HTMLInputElement).value;
    saveName(profileName);
    renderData(true);
  });
  $('btn-copy-report').addEventListener('click', async () => {
    const text = (sampleMode.active ? 'SAMPLE DATA: simulated, not real tracking.\n\n' : '') + reportText(buildReport(shown().all(), range, nowMs()));
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    }
    const b = $('btn-copy-report');
    b.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => (b.textContent = 'Copy report'), 2000);
  });
  $('btn-print-report').addEventListener('click', () => window.print());
  if (pipSupported()) {
    $('btn-pip').hidden = false;
    $('field-pip').hidden = false;
    for (const id of ['btn-pip', 'set-pip']) $(id).addEventListener('click', () => void pip.toggle().then(render));
  }
  document.addEventListener('visibilitychange', () => {
    if (wanted) ticker.start(interval());
    if (document.hidden) persist(true);
    else void store.load(Date.now()).then(() => renderData(true));
    render();
  });
  addEventListener('pagehide', () => persist(true));
  addEventListener('resize', () => renderData(true));
  setInterval(() => {
    render();
    persist();
  }, 1000);
}

bind();
render();

async function initStore() {
  try {
    await store.load(Date.now());
    const legacy = loadLegacyHistory();
    if (legacy) {
      if (!(await backend.getMeta('legacyMigrated'))) {
        await store.addMany(legacyToMinutes(legacy));
        if (!store.healthy) throw new Error('migration not saved');
        await backend.setMeta('legacyMigrated', Date.now());
      }
      dropLegacyHistory();
    }
  } catch {
    $('store-note').textContent = 'History cannot be saved in this browser, so it will be lost when you close the page.';
  }
  storeReady = true;
  showResumed();
  renderData(true);
}
const storeInit = initStore();
viewHooks.group = initGroup({
  goLive: () => setView('live'),
  goGroup: () => setView('group'),
  current: () => (wanted || injecting) && lastSnap ? { kind: lastSnap.status.kind, check: lastSnap.status.check } : { kind: 'idle' },
  defaultName: () => profileName,
});
if (isView(location.hash.slice(1))) setView(location.hash.slice(1) as View);

if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) {
  (window as unknown as Record<string, unknown>).__pc = {
    inject(frame: Frame) {
      injecting = true;
      return onFrame(frame);
    },
    state: () => ({ settings, baseline: engine.baseline, snap: lastSnap, today: selectRange(shown().all(), 'today', nowMs()), sample: sampleMode.active, playing: !!session, camState, delegate: tracker.delegate, frames: frameCount, storeReady }),
    ready: () => storeInit,
    async seed(recs: MinuteRec[]) {
      await store.addMany(recs.map((r) => sanitizeMinute(r)).filter((r): r is MinuteRec => !!r));
      renderData(true);
    },
    flush: () => store.flush(),
    minutes: () => store.all(),
    stored: () => backend.load(),
    bounds: (r: RangeId) => rangeBounds(r, Date.now()),
    setView,
    setRange,
    guide: () => ({ phase: guidePhase, step: guideStepNow() }),
    shown: () => shown().all(),
    sessionMs: () => SESSION_MS,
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
