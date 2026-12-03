import { groupStatus, streamUrl } from './relay.ts';
import { normalCode, validCode } from './link.ts';
import { GroupSocket, type Wire } from './socket.ts';
import type { MemberStats } from './tally.ts';

export const REPORT_GAP_MS = 2000;
const CHANGE_GAP_MS = 600;

export type JoinProblem = 'invalid' | 'ended' | 'full' | 'other-tab' | 'unreachable';

export const PROBLEM_TEXT: Record<JoinProblem, string> = {
  invalid: 'That group code did not work. Check it with the host.',
  ended: 'This group has ended.',
  full: 'This group is full.',
  'other-tab': 'You joined from another tab, so this one stopped.',
  unreachable: 'Could not reach the group service. Check your connection and try again.',
};

export interface MemberHandlers {
  onJoined?(info: { id: string; name: string }): void;
  /** False while reconnecting. */
  onConnection?(online: boolean): void;
  /** False while the host is away. Stats keep flowing and show up when the host returns. */
  onHost?(present: boolean): void;
  /** The membership is over. Message is friendly text. */
  onClosed?(problem: JoinProblem, message: string): void;
}

export interface MemberConnection {
  /** Sends at most every 2 s, immediately when the status or issue changed. The latest value is always delivered. */
  report(stats: MemberStats): void;
  leave(): void;
}

interface Saved { resume: string; name: string }
const storeKey = (code: string) => `posture-group:${code}`;
const load = (code: string): Saved | null => {
  try { const v = JSON.parse(sessionStorage.getItem(storeKey(code)) ?? 'null'); return v && typeof v.resume === 'string' ? v : null; } catch { return null; }
};
const save = (code: string, v: Saved | null) => {
  try { if (v) sessionStorage.setItem(storeKey(code), JSON.stringify(v)); else sessionStorage.removeItem(storeKey(code)); } catch { /* storage unavailable */ }
};

/** Name remembered for this tab's group, so a reload can rejoin without asking again. */
export const savedName = (code: string): string | null => load(normalCode(code))?.name ?? null;

/** Joins a group. Resolves with a connection, or rejects with a friendly Error. */
export async function joinGroup(rawCode: string, name: string, handlers: MemberHandlers = {}): Promise<MemberConnection> {
  const code = normalCode(rawCode);
  if (!validCode(code)) throw Error(PROBLEM_TEXT.invalid);
  let status;
  try { status = await groupStatus(code); } catch { throw Error(PROBLEM_TEXT.unreachable); }
  if (!status) throw Error(PROBLEM_TEXT.invalid);
  if (status.ended) throw Error(PROBLEM_TEXT.ended);
  const saved = load(code);
  const joinName = name.trim() || saved?.name || '';
  let resume = saved?.resume ?? '';
  let last: MemberStats | null = null, lastSent: MemberStats | null = null, sentAt = 0, timer: ReturnType<typeof setTimeout> | undefined;

  const problems: Record<number, JoinProblem> = { 4001: 'ended', 4002: 'ended', 4008: 'full', 4010: 'other-tab' };
  const socket = new GroupSocket(
    () => streamUrl(code, { role: 'member', name: joinName, ...(resume ? { resume } : {}) }),
    (m: Wire) => {
      if (m.type === 'welcome') {
        resume = String(m.resume);
        save(code, { resume, name: String(m.name) });
        handlers.onJoined?.({ id: String(m.id), name: String(m.name) });
        handlers.onHost?.(m.host === true);
        flush(true);
      } else if (m.type === 'host') handlers.onHost?.(m.on === true);
    },
    (online, finalCode) => {
      handlers.onConnection?.(online);
      if (finalCode) {
        const problem = problems[finalCode] ?? 'ended';
        if (problem !== 'other-tab') save(code, null);
        handlers.onClosed?.(problem, PROBLEM_TEXT[problem]);
      }
    },
  );

  const same = (a: MemberStats | null, b: MemberStats) => !!a && a.status === b.status && a.issue === b.issue;
  function flush(force = false) {
    clearTimeout(timer);
    timer = undefined;
    if (!last || !socket.online) return;
    const gap = force || !same(lastSent, last) ? CHANGE_GAP_MS : REPORT_GAP_MS;
    const wait = gap - (Date.now() - sentAt);
    if (wait > 0) { timer = setTimeout(() => flush(), wait); return; }
    if (socket.send({ type: 'stats', ...last })) { lastSent = last; sentAt = Date.now(); }
  }

  return {
    report(stats) {
      last = stats;
      flush();
    },
    leave() {
      clearTimeout(timer);
      socket.send({ type: 'leave' });
      socket.close();
      save(code, null);
    },
  };
}
