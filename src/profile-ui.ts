import type { Profile } from './core/profile.ts';
import { dateText } from './core/profile.ts';
import { stat } from './ui.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const shortDay = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const r1 = (n: number) => String(Math.round(n * 10) / 10);
const pctText = (p: number | null) => (p === null ? '-' : `${p}%`);

export const initials = (name: string) => {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
};

export interface Identity {
  sample: boolean;
  name: string;
  role: string;
}

const SECTIONS = ['profile-summary', 'profile-records-card', 'profile-issue-card', 'profile-miles-card', 'profile-advice-card', 'profile-weeks-card'];

export function renderProfile(p: Profile, who: Identity) {
  const input = $('profile-name') as HTMLInputElement;
  $('name-field').hidden = who.sample;
  if (!who.sample && document.activeElement !== input) input.value = who.name;
  $('profile-badge').hidden = !who.sample;
  $('profile-title').textContent = who.name || 'Your profile';
  $('profile-avatar').textContent = initials(who.name);
  $('profile-role').textContent = who.role;
  $('profile-since').textContent = p.since === null ? '' : `Using the app since ${dateText(p.since)}`;
  $('profile-empty').hidden = p.enough || who.sample;
  for (const id of SECTIONS) $(id).hidden = !p.enough;
  if (!p.enough) {
    $('profile-empty-text').innerHTML = '<strong>Not enough history yet.</strong> ';
    $('profile-empty-text').append(`The profile fills in after you have tracked on 3 different days. So far: ${p.daysTracked} ${p.daysTracked === 1 ? 'day' : 'days'}.`);
    return;
  }
  const change = p.change === null ? '-' : `${p.change > 0 ? '+' : ''}${p.change} pts`;
  $('profile-stats').replaceChildren(
    stat('Good posture this week', pctText(p.thisWeekPct), 'Same as Stats, 7 days'),
    stat('Change vs first week', change, p.firstWeekPct === null ? 'Needs a second week' : `First week was ${p.firstWeekPct}%`, p.change !== null && p.change < 0),
    stat('Days tracked', String(p.daysTracked), 'Days with 30 min or more'),
    stat('Total hours', r1(p.hours), 'In view, all history'),
  );

  $('profile-records').replaceChildren(...p.records.map((r) => {
    const s = stat(r.label, r.value, r.detail);
    s.dataset.record = r.id;
    return s;
  }));

  const box = $('profile-issue');
  box.replaceChildren();
  if (!p.mainIssue) box.append(el('p', 'note', 'No bad-posture time recorded.'));
  else {
    const m = p.mainIssue;
    box.append(el('p', 'issue-name', m.label), el('p', 'note', m.summary));
    const max = Math.max(...m.weeks.map((w) => w.minPerHour), 1);
    for (const w of m.weeks) {
      const row = el('div', 'wk');
      const bar = el('div', 'meter');
      const fill = el('div');
      fill.style.width = `${Math.max(2, Math.round((w.minPerHour / max) * 100))}%`;
      bar.append(fill);
      row.append(el('span', 'wk-n', `Week ${w.n}`), bar, el('span', 'wk-v', `${r1(w.minPerHour)} min per hour`));
      box.append(row);
    }
    box.append(el('p', 'note', `Minutes of this cause for each hour tracked. ${m.weeks.every((w) => w.top) ? 'It was the top cause in every week.' : 'It was not the top cause every week.'}`));
  }

  $('profile-milestones').replaceChildren(...p.milestones.map((m) => {
    const li = el('li');
    li.dataset.milestone = m.id;
    const t = el('strong', '', m.title);
    li.append(el('span', 'ms-date', dateText(m.t)), t, el('span', 'ms-detail', m.detail));
    return li;
  }));

  const adv = $('profile-advice');
  adv.replaceChildren();
  if (!p.advice.length) adv.append(el('p', 'note', 'The Report needs 7 days of history before it gives advice that can be compared.'));
  for (const a of p.advice) {
    const card = el('article', `finding advice ${a.verdict}`);
    card.dataset.advice = a.id;
    card.append(el('h4', '', a.title), el('p', 'evidence', a.first), el('p', '', a.text));
    adv.append(card);
  }

  const body = document.querySelector('#profile-weeks tbody')!;
  body.replaceChildren();
  for (const w of p.weeks) {
    const tr = document.createElement('tr');
    const cells = [
      `Week ${w.n}${w.latest ? ' (this week)' : ''}`, String(w.days), r1(w.trackedS / 3600), pctText(w.goodPct),
      w.top ? `${w.top.label}, ${r1(w.top.minPerHour)} min/h` : '-', String(w.breaks), w.blinkRate === null ? '-' : r1(w.blinkRate),
    ];
    for (const v of cells) tr.append(el('td', '', v));
    tr.firstElementChild!.append(el('small', 'wk-dates', `${shortDay(w.from)} to ${shortDay(w.to)}`));
    body.append(tr);
  }
}
