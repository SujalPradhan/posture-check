const MAX_STEP_MS = 2000;

export interface BreakCfg {
  absentMs: number;
  remindMs: number;
  repeatMs: number;
}
export const defaultBreakCfg: BreakCfg = { absentMs: 120_000, remindMs: 45 * 60_000, repeatMs: 10 * 60_000 };

export interface BreakState {
  sittingSince: number | null;
  absentSince: number | null;
  inBreak: boolean;
  lastRemind: number | null;
  breaks: number;
}
export const initialBreak = (): BreakState => ({ sittingSince: null, absentSince: null, inBreak: false, lastRemind: null, breaks: 0 });

export type BreakEvent = 'break' | 'remind' | null;

/** Absence of at least absentMs between two absent samples counts as a break. Sitting time restarts when the person returns. */
export function stepBreak(prev: BreakState, t: number, present: boolean, cfg: BreakCfg): { state: BreakState; event: BreakEvent } {
  const s = { ...prev };
  s.sittingSince ??= t;
  let event: BreakEvent = null;
  if (!present) {
    s.absentSince ??= t;
    if (!s.inBreak && t - s.absentSince >= cfg.absentMs) {
      s.inBreak = true;
      s.breaks++;
      event = 'break';
    }
  } else {
    s.absentSince = null;
    if (s.inBreak) {
      s.inBreak = false;
      s.sittingSince = t;
      s.lastRemind = null;
    } else if (t - s.sittingSince >= cfg.remindMs && (s.lastRemind === null || t - s.lastRemind >= cfg.repeatMs)) {
      s.lastRemind = t;
      event = 'remind';
    }
  }
  return { state: s, event };
}

export const sittingMs = (s: BreakState, t: number) => (s.sittingSince === null || s.inBreak ? 0 : t - s.sittingSince);

export interface TwentyCfg {
  everyMs: number;
  lookMs: number;
  reminderMs: number;
}
export const defaultTwentyCfg: TwentyCfg = { everyMs: 20 * 60_000, lookMs: 20_000, reminderMs: 5 * 60_000 };

export interface TwentyState {
  phase: 'waiting' | 'due' | 'looking';
  lastDone: number | null;
  lookMs: number;
  lastT: number | null;
  lastPrompt: number | null;
  completed: number;
}
export const initialTwenty = (): TwentyState => ({ phase: 'waiting', lastDone: null, lookMs: 0, lastT: null, lastPrompt: null, completed: 0 });

export type TwentyEvent = 'prompt' | 'done' | null;

/** The countdown only advances while the person is verified to be looking away, and pauses when they look back. */
export function stepTwenty(prev: TwentyState, t: number, present: boolean, away: boolean, cfg: TwentyCfg): { state: TwentyState; event: TwentyEvent } {
  const s = { ...prev };
  s.lastDone ??= t;
  const dt = s.lastT === null ? 0 : Math.min(MAX_STEP_MS, Math.max(0, t - s.lastT));
  s.lastT = t;
  let event: TwentyEvent = null;
  if (s.phase === 'waiting') {
    if (present && t - s.lastDone >= cfg.everyMs) {
      s.phase = 'due';
      s.lookMs = 0;
      s.lastPrompt = t;
      event = 'prompt';
    }
  } else {
    if (present && away) {
      s.phase = 'looking';
      s.lookMs += dt;
      if (s.lookMs >= cfg.lookMs) {
        s.phase = 'waiting';
        s.lastDone = t;
        s.lookMs = 0;
        s.completed++;
        event = 'done';
      }
    } else if (present && s.phase === 'due' && s.lastPrompt !== null && t - s.lastPrompt >= cfg.reminderMs) {
      s.lastPrompt = t;
      event = 'prompt';
    }
  }
  return { state: s, event };
}

/** A real break resets the 20-20-20 cycle. */
export function resetTwenty(prev: TwentyState, t: number): TwentyState {
  return { ...prev, phase: 'waiting', lastDone: t, lookMs: 0 };
}

/** Pushes the next prompt back by delayMs. */
export function snoozeTwenty(prev: TwentyState, t: number, cfg: TwentyCfg, delayMs = 5 * 60_000): TwentyState {
  return { ...prev, phase: 'waiting', lastDone: t - cfg.everyMs + delayMs, lookMs: 0 };
}

export const nextTwentyMs = (s: TwentyState, t: number, cfg: TwentyCfg) =>
  s.phase === 'waiting' && s.lastDone !== null ? Math.max(0, cfg.everyMs - (t - s.lastDone)) : 0;

export interface LookInput {
  yaw: number | null;
  pitch: number | null;
  baseYaw: number | null;
  basePitch: number | null;
  /** How long both eyes have been closed. */
  closedMs: number;
}

export const LOOK_TURN_DEG = 20;
export const LOOK_CLOSED_MS = 700;

/** Looking away is a clear head turn or tilt from the baseline, or eyes held shut. */
export function isLookingAway(i: LookInput): boolean {
  if (i.closedMs >= LOOK_CLOSED_MS) return true;
  if (i.yaw !== null && Math.abs(i.yaw - (i.baseYaw ?? 0)) >= LOOK_TURN_DEG) return true;
  if (i.pitch !== null && Math.abs(i.pitch - (i.basePitch ?? 0)) >= LOOK_TURN_DEG) return true;
  return false;
}

export interface StillCfg {
  stillMs: number;
  moveIpd: number;
  moveSw: number;
  moveDeg: number;
}
export const defaultStillCfg: StillCfg = { stillMs: 20 * 60_000, moveIpd: 0.5, moveSw: 0.12, moveDeg: 8 };

export interface StillObs {
  eye: { x: number; y: number };
  ipd: number;
  shMid: { x: number; y: number } | null;
  sw: number | null;
  pitch: number | null;
  yaw: number | null;
}

export interface StillState {
  anchor: StillObs | null;
  lastMove: number | null;
  lastNudge: number | null;
}
export const initialStill = (): StillState => ({ anchor: null, lastMove: null, lastNudge: null });

function moved(a: StillObs, o: StillObs, cfg: StillCfg): boolean {
  if (Math.hypot(o.eye.x - a.eye.x, o.eye.y - a.eye.y) > cfg.moveIpd * a.ipd) return true;
  if (a.shMid && o.shMid && a.sw && Math.hypot(o.shMid.x - a.shMid.x, o.shMid.y - a.shMid.y) > cfg.moveSw * a.sw) return true;
  if (a.pitch !== null && o.pitch !== null && Math.abs(o.pitch - a.pitch) > cfg.moveDeg) return true;
  if (a.yaw !== null && o.yaw !== null && Math.abs(o.yaw - a.yaw) > cfg.moveDeg) return true;
  return false;
}

export function stepStill(prev: StillState, t: number, obs: StillObs | null, cfg: StillCfg): { state: StillState; event: 'move' | null } {
  const s = { ...prev };
  if (!obs) return { state: { anchor: null, lastMove: t, lastNudge: null }, event: null };
  if (!s.anchor || s.lastMove === null) {
    s.anchor = obs;
    s.lastMove = t;
    return { state: s, event: null };
  }
  if (moved(s.anchor, obs, cfg)) {
    s.anchor = obs;
    s.lastMove = t;
    return { state: s, event: null };
  }
  if (t - s.lastMove >= cfg.stillMs && (s.lastNudge === null || t - s.lastNudge >= cfg.stillMs)) {
    s.lastNudge = t;
    return { state: s, event: 'move' };
  }
  return { state: s, event: null };
}

export const stillForMs = (s: StillState, t: number) => (s.lastMove === null ? 0 : t - s.lastMove);
