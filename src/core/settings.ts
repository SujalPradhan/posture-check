import { CHECK_IDS, type CheckId } from './types.ts';

export interface Settings {
  sensitivity: number;
  mode: 'continuous' | 'spot';
  spotEveryMin: number;
  checks: Record<CheckId, boolean>;
  eyes: boolean;
  twenty: boolean;
  stillness: boolean;
  touch: boolean;
  breakEveryMin: number;
  fps: number;
  sounds: boolean;
  notifications: boolean;
  overlay: boolean;
  quiet: boolean;
  quietEveryMin: number;
}

export const defaultSettings = (): Settings => ({
  sensitivity: 1,
  mode: 'continuous',
  spotEveryMin: 15,
  checks: Object.fromEntries(CHECK_IDS.map((id) => [id, true])) as Record<CheckId, boolean>,
  eyes: true,
  twenty: true,
  stillness: true,
  touch: true,
  breakEveryMin: 45,
  fps: 5,
  sounds: false,
  notifications: false,
  overlay: false,
  quiet: false,
  quietEveryMin: 10,
});

const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
export const QUIET_CHOICES = [5, 10, 15, 30];
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);

/** Merges stored values over the defaults and clamps ranges. */
export function sanitizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const checks = { ...d.checks };
  for (const id of CHECK_IDS) checks[id] = bool(r.checks?.[id], true);
  return {
    sensitivity: num(r.sensitivity, 0.5, 1.5, 1),
    mode: r.mode === 'spot' ? 'spot' : 'continuous',
    spotEveryMin: num(r.spotEveryMin, 1, 120, d.spotEveryMin),
    checks,
    eyes: bool(r.eyes, d.eyes),
    twenty: bool(r.twenty, d.twenty),
    stillness: bool(r.stillness, d.stillness),
    touch: bool(r.touch, d.touch),
    breakEveryMin: num(r.breakEveryMin, 5, 240, d.breakEveryMin),
    fps: num(r.fps, 2, 15, d.fps),
    sounds: bool(r.sounds, false),
    notifications: bool(r.notifications, false),
    overlay: bool(r.overlay, false),
    quiet: bool(r.quiet, false),
    quietEveryMin: QUIET_CHOICES.includes(r.quietEveryMin as number) ? (r.quietEveryMin as number) : d.quietEveryMin,
  };
}
