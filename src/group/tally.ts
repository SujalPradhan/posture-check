import type { CheckId } from '../core/types.ts';

export type EngineKind = 'calibrate' | 'away' | 'good' | 'issue' | 'unknown' | 'idle';
export type WireStatus = 'good' | 'issue' | 'away' | 'calibrating' | 'paused' | 'unknown';

export interface Tally {
  good: number;
  issue: number;
  /** Seconds the engine was running, whatever the status. Idle seconds are not counted. */
  tracked: number;
}

export const emptyTally = (): Tally => ({ good: 0, issue: 0, tracked: 0 });

/** Adds one second of engine status. Only good and issue seconds are judged. */
export function addSecond(t: Tally, kind: EngineKind): Tally {
  if (kind === 'idle') return t;
  return { good: t.good + (kind === 'good' ? 1 : 0), issue: t.issue + (kind === 'issue' ? 1 : 0), tracked: t.tracked + 1 };
}

/** Good seconds over judged seconds as a whole percentage. 0 when nothing was judged. */
export function goodPct(t: Tally): number {
  const judged = t.good + t.issue;
  return judged > 0 ? Math.min(100, Math.max(0, Math.round((t.good / judged) * 100))) : 0;
}

export function wireStatus(kind: EngineKind): WireStatus {
  return kind === 'calibrate' ? 'calibrating' : kind === 'idle' ? 'paused' : kind;
}

export interface MemberStats {
  status: WireStatus;
  issue?: CheckId;
  goodPct: number;
  trackedSec: number;
}

export function memberStats(t: Tally, kind: EngineKind, check?: CheckId): MemberStats {
  const stats: MemberStats = { status: wireStatus(kind), goodPct: goodPct(t), trackedSec: t.tracked };
  if (kind === 'issue' && check) stats.issue = check;
  return stats;
}
