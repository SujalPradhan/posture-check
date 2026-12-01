import type { Acct } from './history.ts';
import { CHECK_IDS, type CheckId } from './types.ts';

export const STRIP_CELLS = 44;

export type CellKind = 'good' | 'issue' | 'away';

/** Running totals of one sample session. Separate from stored history. */
export class SessionStats {
  good = 0;
  bad = 0;
  away = 0;
  byCause: Partial<Record<CheckId, number>> = {};
  nudges: string[] = [];
  private cells = Array.from({ length: STRIP_CELLS }, () => ({ g: 0, b: 0, a: 0 }));

  constructor(private totalMs: number) {}

  /** Adds one accounting step that ended `at` ms into the session. Looking away on purpose counts as away. */
  add(at: number, acct: Acct, lookingAway = false) {
    const a = lookingAway && acct.kind === 'good' ? { ...acct, kind: 'away' as const } : acct;
    if (!a.dtMs || (a.kind !== 'good' && a.kind !== 'issue' && a.kind !== 'away')) return;
    const i = Math.min(STRIP_CELLS - 1, Math.max(0, Math.floor(((at - 1) * STRIP_CELLS) / this.totalMs)));
    const c = this.cells[i];
    if (a.kind === 'good') {
      this.good += a.dtMs;
      c.g += a.dtMs;
    } else if (a.kind === 'issue') {
      this.bad += a.dtMs;
      c.b += a.dtMs;
      if (a.issue) this.byCause[a.issue] = (this.byCause[a.issue] ?? 0) + a.dtMs;
    } else {
      this.away += a.dtMs;
      c.a += a.dtMs;
    }
  }

  note(message: string) {
    if (!this.nudges.includes(message)) this.nudges.push(message);
  }

  get tracked(): number {
    return this.good + this.bad;
  }

  /** Share of tracked time spent sitting well, or null before any. */
  get pct(): number | null {
    return this.tracked > 0 ? Math.round((this.good / this.tracked) * 100) : null;
  }

  get topCause(): CheckId | null {
    return CHECK_IDS.reduce<CheckId | null>((b, id) => ((this.byCause[id] ?? 0) > (b ? this.byCause[b] ?? 0 : 0) ? id : b), null);
  }

  strip(): (CellKind | null)[] {
    return this.cells.map(({ g, b, a }) => (!(g || b || a) ? null : b > g && b >= a ? 'issue' : g >= a ? 'good' : 'away'));
  }
}
