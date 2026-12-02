import { fmtDur } from './core/report.ts';
import { dateText, type Profile } from './core/profile.ts';
import { steadyWithin, type Progress, type ProgressDay } from './core/progress.ts';
import { GOOD_AT, POOR_BELOW } from './stats-ui.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const NS = 'http://www.w3.org/2000/svg';

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text = ''): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
}

const r1 = (n: number) => String(Math.round(n * 10) / 10);
const mondayText = (t: number) => dateText(t);

interface Frame {
  W: number;
  H: number;
  m: { l: number; r: number; t: number; b: number };
  x: (i: number) => number;
  edge: (i: number) => number;
  y: (v: number) => number;
}

function frame(p: Progress, W: number, H: number, top: number, max: number): Frame {
  const m = { l: 40, r: 10, t: top, b: 30 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  return { W, H, m, x: (i) => m.l + ((i + 0.5) * pw) / p.n, edge: (i) => m.l + (i * pw) / p.n, y: (v) => m.t + ph * (1 - v / max) };
}

function path(values: (number | null)[], f: Frame) {
  let d = '';
  let open = false;
  values.forEach((v, i) => {
    if (v === null) {
      open = false;
      return;
    }
    d += `${open ? 'L' : 'M'}${f.x(i).toFixed(1)} ${f.y(v).toFixed(1)}`;
    open = true;
  });
  return d;
}

function axes(root: SVGElement, p: Progress, f: Frame, grid: number[], fmt: (v: number) => string, weekLines: boolean) {
  const { m } = f;
  for (const v of grid) {
    root.append(svg('line', { x1: m.l, x2: f.W - m.r, y1: f.y(v), y2: f.y(v), class: 'grid' }));
    root.append(svg('text', { x: m.l - 6, y: f.y(v) + 4, class: 'axis-t', 'text-anchor': 'end' }, fmt(v)));
  }
  if (weekLines) for (const w of p.weeks) if (w.i0 > 0) root.append(svg('line', { x1: f.edge(w.i0), x2: f.edge(w.i0), y1: m.t, y2: f.H - m.b, class: 'week-sep' }));
  const step = (7 * (f.W - m.l - m.r)) / p.n >= 92 ? 1 : 2;
  p.mondays.forEach((d, k) => {
    if (k % step) return;
    root.append(svg('line', { x1: f.x(d.i), x2: f.x(d.i), y1: f.H - m.b, y2: f.H - m.b + 4, class: 'grid' }));
    root.append(svg('text', { x: f.x(d.i), y: f.H - 10, class: 'axis-t', 'text-anchor': 'middle' }, mondayText(d.t)));
  });
}

const dayTitle = (d: ProgressDay) => `${dateText(d.t)}: ${d.goodPct}% good, ${fmtDur(d.trackedS)} tracked${d.top ? `, top cause ${d.top.toLowerCase()}` : ''}`;

function mainChart(p: Progress, W: number, onPick: (text: string) => void) {
  const H = W < 520 ? 270 : 320;
  const f = frame(p, W, H, 46, 100);
  const { m } = f;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', class: 'trend-svg progress-svg', id: 'progress-svg' });
  const first = p.avg.find((v) => v !== null);
  const last = [...p.avg].reverse().find((v) => v !== null);
  root.setAttribute('aria-label', `Good posture per day over ${p.n} days, with a 7 day rolling average${first != null && last != null ? ` from ${Math.round(first)}% to ${Math.round(last)}%` : ''}.`);
  axes(root, p, f, [0, 25, 50, 75, 100], (v) => `${v}%`, true);
  for (const w of p.weeks) {
    const cx = (f.edge(w.i0) + f.edge(w.i1 + 1)) / 2;
    root.append(svg('text', { x: cx, y: 13, class: 'axis-t week-t', 'text-anchor': 'middle' }, `Week ${w.n}`));
  }
  root.append(svg('line', { x1: m.l, x2: f.W - m.r, y1: f.y(GOOD_AT), y2: f.y(GOOD_AT), class: 'goal' }));
  root.append(svg('text', { x: m.l + 4, y: f.y(GOOD_AT) - 4, class: 'axis-t goal-t halo', 'text-anchor': 'start' }, `${GOOD_AT}% = good`));
  for (const a of p.advice) {
    const x = f.x(a.i);
    const line = svg('line', { x1: x, x2: x, y1: m.t, y2: H - m.b, class: a.main ? 'advice-line main' : 'advice-line', 'data-advice': a.id });
    line.append(svg('title', {}, `Advice on ${dateText(a.t)}: ${a.title}`));
    root.append(line);
    if (a.main) {
      const right = x > W * 0.6;
      root.append(svg('text', { x: right ? x - 5 : x + 5, y: f.y(7), class: 'axis-t advice-t halo', 'text-anchor': right ? 'end' : 'start' }, `Advice: ${a.short}`));
    }
  }
  const pts = new Array<number | null>(p.n).fill(null);
  for (const d of p.days) pts[d.i] = d.goodPct;
  root.append(svg('path', { d: path(pts, f), class: 'line-day' }));
  root.append(svg('path', { d: path(p.avg, f), class: 'line-avg', id: 'progress-avg' }));
  const r = f.x(1) - f.x(0) > 14 ? 4.5 : 3.5;
  for (const d of p.days) {
    const c = svg('circle', { cx: f.x(d.i), cy: f.y(d.goodPct), r, class: `pdot ${d.goodPct >= GOOD_AT ? 'pt-good' : d.goodPct >= POOR_BELOW ? 'pt-mid' : 'pt-bad'}`, 'data-day': d.t });
    c.append(svg('title', {}, dayTitle(d)));
    c.addEventListener('click', () => onPick(dayTitle(d)));
    root.append(c);
  }
  const clampX = (x: number) => Math.min(f.W - m.r - 28, Math.max(m.l + 28, x));
  if (p.best) root.append(svg('text', { x: clampX(f.x(p.best.i)), y: Math.max(m.t + 12, f.y(p.best.goodPct) - 9), class: 'axis-t extreme halo', 'text-anchor': 'middle', 'data-extreme': 'best' }, `Best ${p.best.goodPct}%`));
  if (p.worst && p.worst !== p.best) root.append(svg('text', { x: clampX(f.x(p.worst.i)), y: f.y(p.worst.goodPct) + 18, class: 'axis-t extreme halo', 'text-anchor': 'middle', 'data-extreme': 'worst' }, `Worst ${p.worst.goodPct}%`));
  p.milestones.forEach((ms, k) => {
    const g = svg('g', { class: 'ms-mark', 'data-milestone': ms.id });
    g.append(svg('title', {}, `${ms.title}, ${dateText(ms.t)}`));
    g.append(svg('circle', { cx: f.x(ms.i), cy: 31, r: 8 }), svg('text', { x: f.x(ms.i), y: 34.5, 'text-anchor': 'middle' }, String(k + 1)));
    root.append(g);
  });
  return root;
}

function issueChart(p: Progress, W: number, onPick: (text: string) => void) {
  const H = W < 520 ? 170 : 190;
  const vals = p.days.map((d) => d.issue);
  const max = Math.max(5, Math.ceil(Math.max(...vals) / 5) * 5);
  const f = frame(p, W, H, 10, max);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', class: 'trend-svg progress-svg', id: 'issue-svg' });
  const label = p.issue?.label ?? 'Main issue';
  root.setAttribute('aria-label', `${label}, minutes per tracked hour, per day, with a 7 day rolling average.`);
  axes(root, p, f, [0, max / 2, max], (v) => r1(v), true);
  for (const a of p.advice) if (a.main) root.append(svg('line', { x1: f.x(a.i), x2: f.x(a.i), y1: f.m.t, y2: H - f.m.b, class: 'advice-line main' }));
  const pts = new Array<number | null>(p.n).fill(null);
  for (const d of p.days) pts[d.i] = d.issue;
  root.append(svg('path', { d: path(pts, f), class: 'line-day' }));
  root.append(svg('path', { d: path(p.issueAvg, f), class: 'line-avg issue' }));
  for (const d of p.days) {
    const t = `${dateText(d.t)}: ${r1(d.issue)} min per hour of ${label.toLowerCase()}`;
    const c = svg('circle', { cx: f.x(d.i), cy: f.y(d.issue), r: 2.8, class: 'pdot pt-issue', 'data-day': d.t });
    c.append(svg('title', {}, t));
    c.addEventListener('click', () => onPick(t));
    root.append(c);
  }
  return root;
}

export function captionText(p: Profile, p2: Progress, name: string | null): string {
  const who = name ? `${name}'s` : 'Your';
  const a = p.firstWeekPct;
  const b = p.thisWeekPct;
  let s: string;
  if (a !== null && b !== null) s = steadyWithin(p.change) ? `${who} good posture stayed around ${b}% from week 1 to this week` : `${who} good posture ${b > a ? 'rose' : 'fell'} from about ${a}% in week 1 to about ${b}% this week`;
  else s = b !== null ? `${who} good posture is about ${b}% this week` : `${who} good posture over the days tracked`;
  const dips = p2.dips.map((d) => dateText(d.t));
  if (dips.length === 1) s += `, with one dip on ${dips[0]}`;
  else if (dips.length > 1) s += `, with dips on ${dips.join(' and ')}`;
  return `${s}.`;
}

export function renderProgress(p: Profile, name: string | null) {
  const pr = p.progress;
  if (!pr) return;
  const readout = $('profile-progress-readout');
  readout.textContent = 'Tap a dot to see that day.';
  const onPick = (t: string) => {
    readout.textContent = t;
  };
  const box = $('profile-progress');
  const W = Math.max(280, box.clientWidth || 640);
  box.replaceChildren(mainChart(pr, W, onPick));
  $('profile-progress-caption').textContent = captionText(p, pr, name);
  const key = $('profile-progress-key');
  key.replaceChildren();
  pr.milestones.forEach((m, k) => {
    const li = document.createElement('li');
    li.textContent = `${k + 1} ${m.title}, ${dateText(m.t)}`;
    key.append(li);
  });
  const ibox = $('profile-issue-chart');
  const iw = Math.max(280, ibox.clientWidth || 640);
  ibox.replaceChildren(issueChart(pr, iw, onPick));
  ibox.hidden = !pr.issue;
}
