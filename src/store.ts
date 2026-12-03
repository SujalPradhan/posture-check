import { isBaseline } from './core/calibration.ts';
import type { Baseline } from './core/checks.ts';
import { defaultSettings, sanitizeSettings, type Settings } from './core/settings.ts';
import type { DayRecord } from './core/history.ts';

const SETTINGS = 'pc.settings.v1';
const BASELINE = 'pc.baseline.v1';
const HISTORY = 'pc.history.v1';
const NAME = 'pc.name.v1';
const GUIDE = 'pc.guide.v1';

export type GuidePhase = 'new' | 'finish' | 'done';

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

export const loadName = (): string => {
  const v = read<unknown>(NAME);
  return typeof v === 'string' ? v.slice(0, 40) : '';
};
export const saveName = (n: string) => write(NAME, n.trim().slice(0, 40));

export const loadGuide = (): GuidePhase | null => {
  const v = read<unknown>(GUIDE);
  return v === 'new' || v === 'finish' || v === 'done' ? v : null;
};
export const saveGuide = (p: GuidePhase) => write(GUIDE, p);

export const loadLegacyHistory = (): Record<string, DayRecord> | null => read<Record<string, DayRecord>>(HISTORY);

export function dropLegacyHistory() {
  try {
    localStorage.removeItem(HISTORY);
  } catch {
    /* storage unavailable */
  }
}

export function clearAll() {
  try {
    for (const k of [SETTINGS, BASELINE, HISTORY, NAME, GUIDE, 'pc.autostart']) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
}
