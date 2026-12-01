import type { CheckId } from './types.ts';

export interface Acct {
  dtMs: number;
  kind: 'good' | 'issue' | 'away' | 'unknown';
  issue?: CheckId;
  blinks: number;
  incomplete: number;
  observedMs: number;
  breaks: number;
  touches: number;
  twentyDone: number;
  twentySkipped: number;
}

export interface Bucket {
  g: number;
  b: number;
  a: number;
}

/** Day record from the first storage format, kept only for migration. */
export interface DayRecord {
  date: string;
  goodMs: number;
  issueMs: number;
  awayMs: number;
  byCheck: Partial<Record<CheckId, number>>;
  blinks: number;
  incomplete: number;
  observedMs: number;
  breaks: number;
  touches: number;
  /** Minute of the day to milliseconds in each state. */
  timeline: Record<number, Bucket>;
}
