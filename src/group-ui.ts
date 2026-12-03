import { addSecond, connectHost, createGroup, emptyTally, groupsAvailable, groupStatus, joinGroup, joinLink, memberStats, normalCode, PROBLEM_TEXT, qrSvg, readJoinCode, savedName, validCode } from './group/index.ts';
import type { EngineKind, GroupInfo, HostConnection, MemberConnection, RosterEntry, Tally } from './group/index.ts';
import type { CheckId } from './core/types.ts';

export interface GroupDeps {
  goLive(): void;
  goGroup(): void;
  /** The engine's current status, or idle while the camera is off. */
  current(): { kind: EngineKind; check?: CheckId };
  defaultName(): string;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const HOST_KEY = 'posture-group-host';
const MEMBER_KEY = 'posture-group-code';

const ISSUE_WORDS: Record<string, string> = {
  forward: 'Head forward', slouch: 'Slouching', pitch: 'Head down', tilt: 'Head tilted', close: 'Too close',
  shrug: 'Shoulders raised', shoulderTilt: 'Shoulders uneven', lean: 'Leaning',
};

const store = {
  get(key: string): string | null { try { return sessionStorage.getItem(key); } catch { return null; } },
  set(key: string, value: string | null) { try { if (value === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, value); } catch { /* storage unavailable */ } },
};

export interface Look { kind: string; text: string }

/** Pill kind and words for one roster entry. */
export function lookOf(m: RosterEntry): Look {
  if (!m.on) return { kind: 'offline', text: 'Offline' };
  const s = m.stats;
  if (!s) return { kind: 'calibrating', text: 'Joined' };
  if (s.status === 'issue') return { kind: 'issue', text: (s.issue && ISSUE_WORDS[s.issue]) || 'Out of line' };
  const words: Record<string, string> = { good: 'Good', away: 'Away', calibrating: 'Calibrating', paused: 'Paused', unknown: "Can't tell" };
  return { kind: s.status, text: words[s.status] ?? 'Good' };
}

const RANK: Record<string, number> = { issue: 0, unknown: 1, calibrating: 2, good: 3, away: 4, paused: 5, offline: 6 };

/** People out of alignment first, offline last, then by name. */
export function sortRoster(members: RosterEntry[]): RosterEntry[] {
  return [...members].sort((a, b) => (RANK[lookOf(a).kind] ?? 9) - (RANK[lookOf(b).kind] ?? 9) || a.name.localeCompare(b.name));
}

const hasPct = (m: RosterEntry) => !!m.stats && !(m.stats.goodPct === 0 && (m.stats.status === 'calibrating' || m.stats.status === 'paused'));

export function groupPct(members: RosterEntry[]): number | null {
  const withPct = members.filter(hasPct);
  return withPct.length ? Math.round(withPct.reduce((n, m) => n + m.stats!.goodPct, 0) / withPct.length) : null;
}

export function duration(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const min = Math.floor(sec / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function initGroup(deps: GroupDeps): { enter(): void } {
  let screen = '';
  let hostConn: HostConnection | null = null;
  let hostInfo: GroupInfo | null = null;
  let roster: RosterEntry[] = [];
  let hostOnline = true;
  let ending = false;
  let member: { conn: MemberConnection; code: string; name: string; timer: number } | null = null;
  let joinCode: string | null = null;
  let homeMessage = '';

  const say = (id: string, text: string) => { const el = $(id); el.textContent = text; el.hidden = !text; };

  function show(next: string) {
    screen = next;
    for (const id of ['off', 'home', 'join', 'member', 'host']) $(id === 'host' ? 'group-host' : `group-${id}`).hidden = id !== next;
    if (next !== 'host') setFull(false);
  }

  function sync() {
    if (!groupsAvailable()) return show('off');
    if (hostInfo) return show('host');
    if (member) { renderMember(); return show('member'); }
    if (joinCode) return show('join');
    say('group-home-msg', homeMessage);
    show('home');
  }

  // Host

  function openHost(info: GroupInfo) {
    hostInfo = info;
    roster = [];
    hostOnline = true;
    ending = false;
    store.set(HOST_KEY, JSON.stringify(info));
    const link = joinLink(info.code);
    $('group-code').textContent = info.code;
    $('group-link').textContent = link;
    void qrSvg(link).then((svg) => { if (hostInfo === info) $('group-qr').innerHTML = svg; });
    $('group-confirm').hidden = true;
    renderBoard();
    hostConn = connectHost(info, {
      onRoster(members) { roster = members; renderBoard(); },
      onConnection(online) { hostOnline = online; renderBoard(); },
      onClosed(message) { if (!ending) closeHost(message); },
    });
    sync();
  }

  function closeHost(message = '') {
    hostConn?.close();
    hostConn = null;
    hostInfo = null;
    roster = [];
    store.set(HOST_KEY, null);
    $('group-qr').replaceChildren();
    homeMessage = message;
    sync();
  }

  function renderBoard() {
    const online = roster.filter((m) => m.on).length;
    const pct = groupPct(roster.filter((m) => m.on));
    $('board-sum').textContent = roster.length
      ? `${online} of ${roster.length} online${pct === null ? '' : `, group ${pct}% good`}`
      : 'No members yet';
    $('board-empty').hidden = roster.length > 0;
    $('group-conn').textContent = hostOnline ? 'Connected. Closing this page does not end the group.' : 'Reconnecting...';
    const rows = sortRoster(roster).map((m) => {
      const look = lookOf(m);
      const li = document.createElement('li');
      li.className = 'member';
      li.dataset.kind = look.kind;
      li.dataset.on = String(m.on);
      const name = Object.assign(document.createElement('span'), { className: 'm-name', textContent: m.name });
      const pill = document.createElement('span');
      pill.className = 'm-pill';
      pill.append(Object.assign(document.createElement('i'), { className: 'dot-live' }), look.text);
      const pctEl = document.createElement('span');
      pctEl.className = 'm-pct';
      pctEl.append(Object.assign(document.createElement('strong'), { textContent: hasPct(m) ? `${m.stats!.goodPct}%` : '-' }), Object.assign(document.createElement('small'), { textContent: 'good' }));
      const time = document.createElement('span');
      time.className = 'm-time';
      time.append(Object.assign(document.createElement('strong'), { textContent: m.stats ? duration(m.stats.trackedSec) : '-' }), Object.assign(document.createElement('small'), { textContent: 'tracked' }));
      li.append(name, pill, pctEl, time);
      return li;
    });
    $('board').replaceChildren(...rows);
  }

  function setFull(on: boolean) {
    const stage = $('group-stage');
    if (stage.classList.contains('full') === on) return;
    stage.classList.toggle('full', on);
    document.documentElement.classList.toggle('group-full', on);
    $('group-full-text').textContent = on ? 'Exit full screen' : 'Show full screen';
    if (on) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }

  async function copyLink() {
    const text = $('group-link').textContent ?? '';
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.append(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    }
    const b = $('group-copy');
    b.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => (b.textContent = 'Copy'), 2000);
  }

  // Member

  function bar(main: string, name: string, state: string, action: string) {
    $('group-bar-main').textContent = main;
    $('group-bar-name').textContent = name;
    $('group-bar-state').textContent = state;
    $('group-leave').textContent = action;
    $('group-bar').hidden = !main;
  }

  function renderMember() {
    $('group-member-title').innerHTML = 'You are <em>in</em>';
    $('group-member-text').textContent = member ? `Group ${member.code}. The host sees your name, your status and your % good. Your own nudges work as usual.` : '';
  }

  function memberState(online: boolean, hostHere: boolean) {
    if (!member) return;
    bar(`In group ${member.code}`, `as ${member.name}`, !online ? 'Reconnecting' : hostHere ? 'Connected' : 'Host offline', 'Leave');
  }

  function stopMember(message = '') {
    if (!member) return;
    clearInterval(member.timer);
    member.conn.leave();
    member = null;
    store.set(MEMBER_KEY, null);
    bar('', '', '', 'Leave');
    homeMessage = message;
  }

  async function join(code: string, name: string, auto = false): Promise<string> {
    let first = !auto;
    let online = false;
    let hostHere = true;
    let tally: Tally = emptyTally();
    let shownName = name;
    try {
      const conn = await joinGroup(code, name, {
        onJoined(info) {
          shownName = info.name;
          if (member) member.name = info.name;
          if (first) { first = false; deps.goLive(); }
          memberState(online, hostHere);
        },
        onConnection(on) { online = on; memberState(online, hostHere); },
        onHost(present) { hostHere = present; memberState(online, hostHere); },
        onClosed(_problem, message) {
          if (!member) return;
          clearInterval(member.timer);
          member.conn.leave();
          store.set(MEMBER_KEY, null);
          member = null;
          bar(`Group ${code}`, '', message, 'Close');
          homeMessage = message;
          sync();
        },
      });
      member = {
        conn, code, name: shownName,
        timer: window.setInterval(() => {
          const now = deps.current();
          tally = addSecond(tally, now.kind);
          conn.report(memberStats(tally, now.kind, now.check));
        }, 1000),
      };
      store.set(MEMBER_KEY, code);
      memberState(online, hostHere);
      joinCode = null;
      sync();
      return '';
    } catch (e) {
      return (e as Error).message;
    }
  }

  // Join card

  function openJoin(code: string) {
    joinCode = code;
    $('group-join-code').textContent = code;
    const input = $<HTMLInputElement>('group-name');
    input.value = savedName(code) ?? deps.defaultName();
    $<HTMLButtonElement>('group-join-go').disabled = !input.value.trim();
    say('group-join-msg', '');
    say('group-join-note', '');
    sync();
    void groupStatus(code).then((st) => {
      if (joinCode !== code) return;
      if (!st) { say('group-join-msg', PROBLEM_TEXT.invalid); $<HTMLButtonElement>('group-join-go').disabled = true; }
      else if (st.ended) { say('group-join-msg', PROBLEM_TEXT.ended); $<HTMLButtonElement>('group-join-go').disabled = true; }
      else if (st.full) say('group-join-msg', PROBLEM_TEXT.full);
      else if (!st.host) say('group-join-note', 'The host is not online right now. You can still join and your status will show when they arrive.');
    }).catch(() => say('group-join-msg', PROBLEM_TEXT.unreachable));
  }

  function bind() {
    $('group-start').addEventListener('click', async () => {
      const b = $<HTMLButtonElement>('group-start');
      b.disabled = true;
      $('group-start-text').textContent = 'Starting...';
      say('group-home-msg', '');
      try { openHost(await createGroup()); } catch (e) { homeMessage = (e as Error).message; say('group-home-msg', homeMessage); }
      b.disabled = false;
      $('group-start-text').textContent = 'Start a group';
    });
    $('group-code-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = normalCode($<HTMLInputElement>('group-code-input').value);
      if (!validCode(code)) { homeMessage = PROBLEM_TEXT.invalid; say('group-home-msg', homeMessage); return; }
      homeMessage = '';
      openJoin(code);
    });
    const name = $<HTMLInputElement>('group-name');
    name.addEventListener('input', () => { $<HTMLButtonElement>('group-join-go').disabled = !name.value.trim(); });
    $('group-join-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!joinCode || !name.value.trim()) return;
      const go = $<HTMLButtonElement>('group-join-go');
      go.disabled = true;
      go.textContent = 'Joining...';
      say('group-join-msg', '');
      const error = await join(joinCode, name.value.trim());
      go.textContent = 'Join';
      go.disabled = !name.value.trim();
      if (error) say('group-join-msg', error);
    });
    $('group-join-cancel').addEventListener('click', () => { joinCode = null; homeMessage = ''; sync(); });
    $('group-open-live').addEventListener('click', () => deps.goLive());
    $('group-leave').addEventListener('click', () => { stopMember(); bar('', '', '', 'Leave'); homeMessage = ''; sync(); deps.goGroup(); });
    $('group-copy').addEventListener('click', () => void copyLink());
    $('group-full').addEventListener('click', () => setFull(!$('group-stage').classList.contains('full')));
    $('group-end').addEventListener('click', () => { $('group-confirm').hidden = false; $('group-end-no').focus(); });
    $('group-end-no').addEventListener('click', () => { $('group-confirm').hidden = true; $('group-end').focus(); });
    $('group-end-yes').addEventListener('click', () => {
      ending = true;
      hostConn?.end();
      setTimeout(() => closeHost('Your group has ended.'), 150);
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFull(false); });
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setFull(false); });
  }

  bind();
  if (groupsAvailable()) {
    const hosted = store.get(HOST_KEY);
    const code = store.get(MEMBER_KEY);
    const link = readJoinCode();
    let info: GroupInfo | null = null;
    try { info = hosted ? JSON.parse(hosted) : null; } catch { info = null; }
    if (info && typeof info.code === 'string' && typeof info.token === 'string' && info.expiresAt > Date.now()) openHost(info);
    else if (code && savedName(code)) {
      void join(code, savedName(code)!, true).then((error) => {
        if (!error) return;
        if (/reach/.test(error)) { openJoin(code); say('group-join-msg', error); } else { store.set(MEMBER_KEY, null); homeMessage = error; sync(); }
      });
    } else if (link) {
      try { const u = new URL(location.href); u.searchParams.delete('join'); u.hash = ''; history.replaceState(null, '', u); } catch { /* history unavailable */ }
      openJoin(link);
      deps.goGroup();
    }
  }
  sync();
  return { enter: sync };
}
