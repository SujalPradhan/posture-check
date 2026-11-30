import { CHECKS } from './core/checks.ts';
import { CHECK_IDS } from './core/types.ts';
import type { CheckView, Snapshot } from './core/engine.ts';
import type { Settings } from './core/settings.ts';
import { summarize, type DayRecord } from './core/history.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

export const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const minutes = (ms: number) => `${Math.floor(ms / 60_000)} min`;

function stat(label: string, value: string, sub = '', warn = false) {
  const d = document.createElement('div');
  d.className = warn ? 'stat warn' : 'stat';
  d.innerHTML = '<div class="stat-label"></div><div class="stat-value"></div><div class="stat-sub"></div>';
  (d.children[0] as HTMLElement).textContent = label;
  (d.children[1] as HTMLElement).textContent = value;
  (d.children[2] as HTMLElement).textContent = sub;
  return d;
}

export type CamState = 'off' | 'asking' | 'loading' | 'on' | 'denied' | 'error' | 'sleeping';

const BADGE: Record<string, string> = { off: 'Off', na: 'Cannot assess', idle: 'Waiting', ok: 'OK', pending: 'Watch', alert: 'Alert' };

export function buildChecks(settings: Settings, onToggle: (key: string, on: boolean) => void) {
  const cards = $('check-cards');
  cards.innerHTML = '';
  for (const id of CHECK_IDS) {
    const c = document.createElement('div');
    c.className = 'check';
    c.id = `check-${id}`;
    c.dataset.status = 'idle';
    c.innerHTML = '<div class="check-head"><span class="check-name"></span><span class="badge"></span></div><div class="check-value"></div><div class="check-hint"></div><div class="meter"><div></div></div>';
    (c.querySelector('.check-name') as HTMLElement).textContent = CHECKS[id].label;
    (c.querySelector('.check-hint') as HTMLElement).textContent = CHECKS[id].hint;
    cards.append(c);
  }
  const toggles = $('check-toggles');
  toggles.innerHTML = '';
  const add = (key: string, label: string, on: boolean) => {
    const l = document.createElement('label');
    l.className = 'switch';
    const i = document.createElement('input');
    i.type = 'checkbox';
    i.checked = on;
    i.dataset.key = key;
    i.addEventListener('change', () => onToggle(key, i.checked));
    l.append(i, document.createTextNode(` ${label}`));
    toggles.append(l);
  };
  for (const id of CHECK_IDS) add(id, CHECKS[id].label, settings.checks[id]);
  add('eyes', 'Blink tracking', settings.eyes);
  add('twenty', '20-20-20 breaks', settings.twenty);
  add('stillness', 'Stillness reminder', settings.stillness);
  add('touch', 'Face touching', settings.touch);
}

export function renderChecks(views: CheckView[]) {
  for (const v of views) {
    const el = document.getElementById(`check-${v.id}`);
    if (!el) continue;
    el.dataset.status = v.status;
    (el.querySelector('.badge') as HTMLElement).textContent = BADGE[v.status] ?? v.status;
    (el.querySelector('.check-value') as HTMLElement).textContent = v.text;
    (el.querySelector('.meter > div') as HTMLElement).style.width = `${Math.min(100, Math.round(v.ratio * 100))}%`;
  }
}

export function renderHero(kind: string, text: string, sub: string) {
  $('hero').dataset.kind = kind;
  $('hero-text').textContent = text;
  $('hero-sub').textContent = sub;
}

export function renderCalibrationBar(progress: number | null) {
  const bar = $('calib-progress');
  bar.hidden = progress === null;
  if (progress !== null) (bar.firstElementChild as HTMLElement).style.width = `${Math.round(progress * 100)}%`;
}

export function renderEyes(s: Snapshot, spot: boolean) {
  const e = s.eyes;
  const box = $('eye-stats');
  box.replaceChildren(
    stat('Blinks per minute', e.rate === null ? 'Measuring' : e.rate.toFixed(0), e.lowRate ? 'Low. Healthy is about 15.' : 'Last 60 seconds', e.lowRate),
    stat('Incomplete blinks', e.incompleteShare === null ? '-' : `${Math.round(e.incompleteShare * 100)}%`, 'Share that never fully close'),
    stat('Since last blink', e.sinceBlinkMs === null ? '-' : `${Math.round(e.sinceBlinkMs / 1000)} s`, e.stare ? 'Blink now' : '', e.stare),
    stat('Distance', e.distanceCm === null ? '-' : `about ${Math.round(e.distanceCm / 5) * 5} cm`, 'Approximate, from iris size'),
  );
  $('eye-note').textContent = spot ? 'Blink tracking needs continuous mode.' : '';
}

export function renderTimers(s: Snapshot, set: Settings, spot: boolean, extraMs: number) {
  const t = s.timers;
  const sitting = t.sittingMs + extraMs;
  let twenty = '-';
  let twentySub = '';
  if (!set.twenty || spot) twentySub = spot ? 'Needs continuous mode' : 'Off';
  else if (t.twentyPhase === 'waiting') {
    twenty = mmss(t.nextTwentyMs);
    twentySub = 'Next 20-20-20 break';
  } else {
    twenty = 'Look away';
    twentySub = t.twentyLookMs > 0 ? `${Math.max(0, Math.ceil((20_000 - t.twentyLookMs) / 1000))} s left. Pauses if you look back.` : 'Look about 6 m away for 20 s';
  }
  $('timer-stats').replaceChildren(
    stat('Sitting', minutes(sitting), t.breakDue ? 'Time for a break' : `Break every ${set.breakEveryMin} min`, t.breakDue),
    stat('20-20-20', twenty, twentySub, twenty === 'Look away'),
    stat('Still for', set.stillness && !spot ? minutes(t.stillMs) : '-', 'Time without moving'),
    stat('Face touches', set.touch && !spot ? String(t.touchesPerHour) : '-', 'In the last hour'),
    stat('Breaks today', String(t.breaks), 'Away 2 min or more'),
  );
}

export function renderTimeline(day: DayRecord | null) {
  const c = $('timeline') as HTMLCanvasElement;
  const w = c.clientWidth || 600, h = 34;
  if (c.width !== w) c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const css = getComputedStyle(document.documentElement);
  ctx.clearRect(0, 0, w, h);
  const cells = 288;
  const cw = w / cells;
  const col = { g: css.getPropertyValue('--good'), b: css.getPropertyValue('--bad'), a: css.getPropertyValue('--away') };
  for (let i = 0; i < cells; i++) {
    let g = 0, b = 0, a = 0;
    for (let m = i * 5; m < i * 5 + 5; m++) {
      const k = day?.timeline[m];
      if (k) { g += k.g; b += k.b; a += k.a; }
    }
    if (!(g || b || a)) continue;
    ctx.fillStyle = b > g && b >= a ? col.b : g >= a ? col.g : col.a;
    ctx.fillRect(Math.floor(i * cw), 0, Math.ceil(cw), h);
  }
}

export function renderHistory(days: Record<string, DayRecord>, today: string) {
  const sum = summarize(days[today] ?? { date: today, goodMs: 0, issueMs: 0, awayMs: 0, byCheck: {}, blinks: 0, incomplete: 0, observedMs: 0, breaks: 0, touches: 0, timeline: {} });
  $('today-stats').replaceChildren(
    stat('Good posture', sum.goodPct === null ? '-' : `${sum.goodPct}%`, 'Today'),
    stat('Blinks per minute', sum.blinksPerMin === null ? '-' : String(sum.blinksPerMin), 'Today'),
    stat('Breaks', String(sum.breaks), 'Today'),
    stat('Face touches', String(sum.touches), 'Today'),
    stat('Tracked', `${sum.trackedMin} min`, 'Today'),
  );
  const body = document.querySelector('#history-table tbody')!;
  body.replaceChildren();
  const keys = Object.keys(days).sort().reverse().slice(0, 7);
  if (!keys.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = 'Nothing recorded yet.';
    tr.append(td);
    body.append(tr);
  }
  for (const k of keys) {
    const s = summarize(days[k]);
    const tr = document.createElement('tr');
    for (const v of [k, s.goodPct === null ? '-' : `${s.goodPct}%`, s.blinksPerMin === null ? '-' : String(s.blinksPerMin), String(s.breaks), String(s.touches)]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    body.append(tr);
  }
}

export function syncSettingsForm(s: Settings) {
  ($('set-sens') as HTMLInputElement).value = String(s.sensitivity);
  $('out-sens').textContent = s.sensitivity < 0.85 ? 'Relaxed' : s.sensitivity > 1.15 ? 'Strict' : 'Balanced';
  ($('set-mode') as HTMLSelectElement).value = s.mode;
  ($('set-spot') as HTMLInputElement).value = String(s.spotEveryMin);
  $('field-spot').hidden = s.mode !== 'spot';
  ($('set-fps') as HTMLSelectElement).value = String(s.fps);
  ($('set-break') as HTMLInputElement).value = String(s.breakEveryMin);
  ($('set-notify') as HTMLInputElement).checked = s.notifications;
  ($('set-sounds') as HTMLInputElement).checked = s.sounds;
  ($('opt-overlay') as HTMLInputElement).checked = s.overlay;
  for (const i of document.querySelectorAll<HTMLInputElement>('#check-toggles input')) {
    const k = i.dataset.key!;
    i.checked = (CHECK_IDS as string[]).includes(k) ? s.checks[k as keyof Settings['checks']] : (s[k as 'eyes' | 'twenty' | 'stillness' | 'touch'] as boolean);
  }
}

export function renderCamera(state: CamState, info: string) {
  $('video-wrap').classList.toggle('live', state === 'on');
  $('cam-info').textContent = info;
  const btn = $('btn-camera') as HTMLButtonElement;
  btn.textContent = state === 'on' || state === 'sleeping' || state === 'asking' || state === 'loading' ? 'Stop camera' : 'Start camera';
  btn.className = state === 'on' || state === 'sleeping' ? '' : 'primary';
  btn.disabled = state === 'asking' || state === 'loading';
}
