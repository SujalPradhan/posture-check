import type { CheckDef } from './checks.ts';
import { emaAlpha } from './stats.ts';

export const DWELL_MS = 3000;
export const CLEAR_MS = 1500;
export const HOLD_MS = 3000;
const TAU_MS = 600;

export type CheckStatus = 'idle' | 'na' | 'ok' | 'pending' | 'alert';

export interface CheckState {
  status: CheckStatus;
  ema: number | null;
  /** Smoothed value after the dead zone, in the bad direction. */
  value: number;
  dir: number;
  pendingSince: number | null;
  clearSince: number | null;
  lastValid: number | null;
}

export const initialCheck = (): CheckState => ({
  status: 'idle', ema: null, value: 0, dir: 0, pendingSince: null, clearSince: null, lastValid: null,
});

export function thresholds(def: CheckDef, sigma: number | null, sens: number) {
  const dz = Math.max(def.floor, 3 * (sigma ?? 0));
  const enter = Math.max(def.enter / sens, dz * 1.5);
  return { dz, enter, exit: enter * (def.exit / def.enter) };
}

/** One step of smoothing, dead zone, hysteresis and dwell for a single check. A null raw value never alerts. */
export function stepCheck(prev: CheckState, raw: number | null, t: number, def: CheckDef, sigma: number | null, sens: number): CheckState {
  if (raw === null || !Number.isFinite(raw)) {
    if (prev.lastValid !== null && t - prev.lastValid < HOLD_MS) return prev;
    return { ...initialCheck(), status: 'na' };
  }
  const a = prev.ema === null || prev.lastValid === null ? 1 : emaAlpha(t - prev.lastValid, TAU_MS);
  const ema = prev.ema === null ? raw : prev.ema + a * (raw - prev.ema);
  const { dz, enter, exit } = thresholds(def, sigma, sens);
  const m = def.polarity === 'pos' ? ema : Math.abs(ema);
  const value = m < dz ? 0 : m;
  const dir = Math.sign(ema);
  const next: CheckState = { ...prev, ema, value, dir, lastValid: t };

  if (prev.status === 'alert') {
    if (value < exit) {
      next.clearSince = prev.clearSince ?? t;
      if (t - next.clearSince >= CLEAR_MS) {
        next.status = 'ok';
        next.clearSince = null;
      }
    } else next.clearSince = null;
    return next;
  }
  next.clearSince = null;
  if (value >= enter) {
    next.pendingSince = prev.status === 'pending' ? prev.pendingSince : t;
    next.status = t - (next.pendingSince ?? t) >= DWELL_MS ? 'alert' : 'pending';
    if (next.status === 'alert') next.pendingSince = null;
  } else {
    next.pendingSince = null;
    next.status = 'ok';
  }
  return next;
}
