import { isBaseline } from './core/calibration.ts';
import type { Baseline } from './core/checks.ts';
import { defaultSettings, sanitizeSettings, type Settings } from './core/settings.ts';
import type { DayRecord } from './core/history.ts';

const SETTINGS = 'pc.settings.v1';
const BASELINE = 'pc.baseline.v1';
const HISTORY = 'pc.history.v1';
const MAX_DAYS = 60;

function read<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

export const loadSettings = (): Settings => sanitizeSettings(read<unknown>(SETTINGS) ?? defaultSettings());
export const saveSettings = (s: Settings) => write(SETTINGS, s);

export function loadBaseline(): Baseline | null {
  const b = read<unknown>(BASELINE);
  return isBaseline(b) ? b : null;
}
export const saveBaseline = (b: Baseline) => write(BASELINE, b);

export const loadHistory = (): Record<string, DayRecord> => read<Record<string, DayRecord>>(HISTORY) ?? {};

export function saveHistory(h: Record<string, DayRecord>) {
  const keys = Object.keys(h).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_DAYS))) delete h[k];
  write(HISTORY, h);
}

export function clearAll() {
  try {
    for (const k of [SETTINGS, BASELINE, HISTORY]) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
