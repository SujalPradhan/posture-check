import { breakdown, eyeSummary, extremes, longestStreak, RANGES, totals, trend, type RangeId, type Trend } from './core/insights.ts';
import type { MinuteRec } from './core/minutes.ts';
import { fmtClock, fmtDur, type Report } from './core/report.ts';
import { stat } from './ui.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const NS = 'http://www.w3.org/2000/svg';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text = ''): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
}

export const GOOD_AT = 80;
export const POOR_BELOW = 50;

export function buildRangeBar(current: RangeId, onPick: (r: RangeId) => void) {
  const bar = $('range-bar');
  bar.replaceChildren();
  for (const r of RANGES) {
    const b = el('button', 'seg-btn', r.label);
    b.dataset.range = r.id;
    b.setAttribute('aria-pressed', String(r.id === current));
    b.addEventListener('click', () => onPick(r.id));
    bar.append(b);
  }
}

export function syncRangeBar(current: RangeId) {
  for (const b of $('range-bar').querySelectorAll<HTMLButtonElement>('.seg-btn')) b.setAttribute('aria-pressed', String(b.dataset.range === current));
}

const clockLabel = (ms: number) => {
  const d = new Date(ms);
  const h = d.getHours();
  return d.getMinutes() === 0 ? `${h % 12 || 12} ${h < 12 ? 'am' : 'pm'}` : `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const dayLabel = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' });

export function renderScore(recs: MinuteRec[], range: RangeId) {
  const t = totals(recs);
  $('score-range').textContent = `(${RANGES.find((r) => r.id === range)!.label.toLowerCase()})`;
  const num = $('score-num');
  num.textContent = t.goodPct === null ? '-' : `${t.goodPct}%`;
  num.dataset.level = t.goodPct === null ? 'none' : t.goodPct >= GOOD_AT ? 'good' : t.goodPct >= POOR_BELOW ? 'mixed' : 'poor';
  $('score-side').replaceChildren(
    stat('Tracked', fmtDur(t.trackedS), 'In view'),
    stat('Good', fmtDur(t.goodS), 'Sitting well'),
    stat('Bad', fmtDur(t.badS), 'Needs fixing', t.badS > t.goodS),
    stat('Cannot assess', fmtDur(t.unknownS), 'Could not see you well enough'),
    stat('Away', fmtDur(t.awayS), 'Not in view'),
  );
}

export function renderTrend(recs: MinuteRec[], range: RangeId, now: number) {
  const box = $('trend-chart');
  const tr: Trend = trend(recs, range, now);
  const W = Math.max(280, box.clientWidth || 640);
  const H = W < 520 ? 210 : 250;
  const m = { l: 40, r: 8, t: 12, b: 30 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const n = tr.buckets.length;
  const bw = pw / n;
  const gap = bw > 6 ? 1.5 : bw > 3 ? 1 : 0;
  const y = (pct: number) => m.t + ph * (1 - pct / 100);
  const has = tr.buckets.some((b) => b.pct !== null);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', class: 'trend-svg' });
  const poorN = tr.buckets.filter((b) => b.pct !== null && b.pct < POOR_BELOW).length;
  const goodN = tr.buckets.filter((b) => b.pct !== null && b.pct >= GOOD_AT).length;
  root.setAttribute('aria-label', has ? `Good posture over time. ${goodN} stretches at 80% or better, ${poorN} under 50%.` : 'Good posture over time. No data in this range.');
  for (const v of [0, 50, 100]) {
    root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), class: 'grid' }));
    root.append(svg('text', { x: m.l - 6, y: y(v) + 4, class: 'axis-t', 'text-anchor': 'end' }, `${v}%`));
  }
  tr.buckets.forEach((b, i) => {
    const x = m.l + i * bw;
    if (b.pct !== null && b.pct < POOR_BELOW) root.append(svg('rect', { x, y: m.t, width: Math.max(1, bw - gap), height: ph, class: 'band-poor' }));
  });
  root.append(svg('line', { x1: m.l, x2: W - m.r, y1: y(GOOD_AT), y2: y(GOOD_AT), class: 'goal' }));
  root.append(svg('text', { x: W - m.r, y: y(GOOD_AT) - 4, class: 'axis-t goal-t', 'text-anchor': 'end' }, `${GOOD_AT}% = good`));
  tr.buckets.forEach((b, i) => {
    const x = m.l + i * bw;
    const label = tr.unit === 'day' ? dayLabel(b.t0) : `${clockLabel(b.t0)}`;
    if (b.pct === null) {
      if (b.awayS > 0) {
        const r = svg('rect', { x, y: m.t + ph - 3, width: Math.max(1, bw - gap), height: 3, class: 'bar-away' });
        r.append(svg('title', {}, `${label}: away`));
        root.append(r);
      }
      return;
    }
    const cls = b.pct >= GOOD_AT ? 'bar-good' : b.pct >= POOR_BELOW ? 'bar-mixed' : 'bar-poor';
    const h = Math.max(2, (ph * b.pct) / 100);
    const r = svg('rect', { x, y: m.t + ph - h, width: Math.max(1, bw - gap), height: h, class: cls, rx: bw > 8 ? 2 : 0 });
    r.append(svg('title', {}, `${label}: ${b.pct}% good (${fmtDur(b.goodS)} good, ${fmtDur(b.badS)} bad)`));
    root.append(r);
  });
  const ticks: { x: number; text: string }[] = [];
  if (tr.unit === 'day') {
    tr.buckets.forEach((b, i) => ticks.push({ x: m.l + (i + 0.5) * bw, text: dayLabel(b.t0) }));
  } else {
    const steps = [15, 30, 60, 120, 180, 360];
    const need = 52;
    const stepMin = steps.find((s) => (s * 60_000 * pw) / (tr.to - tr.from) >= need) ?? 360;
    tr.buckets.forEach((b, i) => {
      const d = new Date(b.t0);
      if ((d.getHours() * 60 + d.getMinutes()) % stepMin === 0) ticks.push({ x: m.l + i * bw, text: clockLabel(b.t0) });
    });
  }
  for (const t of ticks) {
    root.append(svg('line', { x1: t.x, x2: t.x, y1: m.t + ph, y2: m.t + ph + 4, class: 'grid' }));
    root.append(svg('text', { x: t.x, y: H - 8, class: 'axis-t', 'text-anchor': 'middle' }, t.text));
  }
  if (!has) {
    root.append(svg('text', { x: m.l + pw / 2, y: m.t + ph / 2, class: 'axis-t empty-t', 'text-anchor': 'middle' }, 'No posture data in this range yet'));
  }
  box.replaceChildren(root);
  const ex = extremes(tr);
  const when = (b: Trend['buckets'][number]) => (tr.unit === 'day' ? dayLabel(b.t0) : `around ${fmtClock(b.t0)}`);
  const cap = $('trend-caption');
  cap.replaceChildren();
  const legend = el('span', 'chart-legend');
  for (const [cls, text] of [['good', `Good, ${GOOD_AT}% or more`], ['mixed', `Mixed, ${POOR_BELOW} to ${GOOD_AT - 1}%`], ['poor', `Poor, under ${POOR_BELOW}%`]]) {
    const k = el('span', 'key');
    k.append(el('i', `dot ${cls}`), document.createTextNode(text));
    legend.append(k);
  }
  cap.append(legend);
  if (ex.worst && ex.best && ex.worst !== ex.best) {
    cap.append(el('span', 'extremes', `Lowest ${ex.worst.pct}% ${when(ex.worst)}. Highest ${ex.best.pct}% ${when(ex.best)}. ${tr.unit === 'day' ? 'Each bar is one day.' : 'Each bar is 5 minutes.'}`));
  } else if (has) cap.append(el('span', 'extremes', tr.unit === 'day' ? 'Each bar is one day.' : 'Each bar is 5 minutes.'));
}

export function renderCauses(recs: MinuteRec[]) {
  const box = $('cause-list');
  const list = breakdown(recs);
  box.replaceChildren();
  if (!list.length) {
    box.append(el('p', 'note', 'No bad-posture time recorded in this range.'));
    return;
  }
  const bad = list.reduce((n, c) => n + c.seconds, 0);
  box.append(el('p', 'note', `${fmtDur(bad)} of bad posture, split by cause.`));
  for (const c of list) {
    const row = el('div', 'cause');
    const head = el('div', 'cause-head');
    head.append(el('span', 'cause-name', c.label), el('span', 'cause-share', `${Math.round(c.share)}%`));
    const track = el('div', 'meter');
    const fill = el('div');
    fill.style.width = `${Math.max(2, Math.round(c.share))}%`;
    track.append(fill);
    row.append(head, track, el('div', 'cause-sub', `${fmtDur(c.seconds)} of bad time. ${c.worst ? `Worst ${c.worst}.` : 'Too little time to say when.'}`));
    box.append(row);
  }
}

export function renderSummaries(recs: MinuteRec[]) {
  const t = totals(recs);
  const e = eyeSummary(recs);
  const hours = t.trackedS / 3600;
  $('eye-summary').replaceChildren(
    stat('Blinks per minute', e.avgRate === null ? '-' : e.avgRate.toFixed(1), 'Average. Healthy is about 15.', e.avgRate !== null && e.avgRate < 10),
    stat('Under 8 per minute', e.underShare === null ? '-' : `${Math.round(e.underShare)}%`, 'Share of watched time', (e.underShare ?? 0) >= 30),
    stat('Incomplete blinks', e.incompleteShare === null ? '-' : `${Math.round(e.incompleteShare)}%`, 'Never fully closed'),
    stat('20-20-20', `${e.twentyDone} done`, `${e.twentySkipped} missed`, e.twentySkipped > e.twentyDone),
  );
  const s = longestStreak(recs);
  $('sit-summary').replaceChildren(
    stat('Breaks', String(Math.round(t.breaks)), 'Away 2 min or more'),
    stat('Longest sitting', s ? fmtDur(s.minutes * 60) : '-', s ? `${fmtClock(s.start)} to ${fmtClock(s.end + 60_000)}` : 'No data', !!s && s.minutes >= 60),
  );
  $('touch-summary').replaceChildren(
    stat('Face touches', String(Math.round(t.touches)), 'In this range'),
    stat('Per hour', hours >= 0.25 ? (t.touches / hours).toFixed(1) : '-', 'While in view'),
  );
}

const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function renderDaily(all: MinuteRec[]) {
  const body = document.querySelector('#history-table tbody')!;
  body.replaceChildren();
  const byDay = new Map<string, MinuteRec[]>();
  for (const r of all) {
    const k = dayKey(r.t);
    const l = byDay.get(k);
    if (l) l.push(r);
    else byDay.set(k, [r]);
  }
  const keys = [...byDay.keys()].sort().reverse().slice(0, 7);
  if (!keys.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 5;
    td.textContent = 'Nothing recorded yet.';
    tr.append(td);
    body.append(tr);
  }
  for (const k of keys) {
    const t = totals(byDay.get(k)!);
    const e = eyeSummary(byDay.get(k)!);
    const tr = document.createElement('tr');
    for (const v of [k, t.goodPct === null ? '-' : `${t.goodPct}%`, e.avgRate === null ? '-' : e.avgRate.toFixed(1), String(Math.round(t.breaks)), String(Math.round(t.touches))]) {
      const td = document.createElement('td');
      td.textContent = v;
      tr.append(td);
    }
    body.append(tr);
  }
}

export function renderReport(r: Report, sample = false) {
  const box = $('report-body');
  box.replaceChildren();
  const rangeText = RANGES.find((x) => x.id === r.range)!.label;
  box.append(el('p', 'report-meta', sample ? `${rangeText}. Sample data: a simulated profile, not your own history.` : `${rangeText}. Built on this device from your stored data. Nothing is sent anywhere.`));
  const action = el('p', 'report-action');
  action.append(el('strong', '', 'Do this first: '), document.createTextNode(r.action));
  box.append(el('h3', 'report-headline', r.headline), action, el('p', 'report-detail', r.detail));
  if (r.enough) {
    if (!r.issues.length) box.append(el('p', 'note', 'No advice is needed for this range.'));
    r.issues.forEach((f, i) => {
      const card = el('article', 'finding');
      card.append(el('h4', '', `${i + 1}. ${f.title}`));
      card.append(el('p', 'evidence', f.evidence));
      const why = el('p');
      why.append(el('strong', '', 'Why it matters. '), document.createTextNode(f.why));
      card.append(why, el('p', 'todo-h', 'What to do'));
      const ul = el('ul');
      for (const a of f.actions) ul.append(el('li', '', a));
      card.append(ul);
      box.append(card);
    });
    if (r.patterns.length) {
      box.append(el('h3', 'patterns-h', 'Patterns'));
      for (const p of r.patterns) {
        const card = el('article', 'finding pattern');
        card.append(el('h4', '', p.title), el('p', 'evidence', p.evidence), el('p', '', p.actions.join(' ')));
        box.append(card);
      }
    }
  }
  box.append(el('p', 'disclaimer', r.disclaimer));
}
