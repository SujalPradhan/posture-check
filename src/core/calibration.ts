import { CHECK_IDS, type CheckId } from './types.ts';
import type { Features } from './features.ts';
import { computeMetrics, type Baseline } from './checks.ts';
import { median, robustSigma } from './stats.ts';

export const CALIBRATION_MS = 10_000;
export const MIN_VALID_SAMPLES = 35;

export type CalibrationResult = { ok: true; baseline: Baseline } | { ok: false; valid: number };

function med(samples: Features[], pick: (f: Features) => number | null): number | null {
  const vals = samples.map(pick).filter((v): v is number => v !== null && Number.isFinite(v));
  return vals.length >= MIN_VALID_SAMPLES ? median(vals) : null;
}

/** Builds a personal baseline from upright samples. Features seen in fewer than 35 samples are left out. */
export function calibrate(samples: Features[], at: number): CalibrationResult {
  if (samples.length < MIN_VALID_SAMPLES) return { ok: false, valid: samples.length };
  const ipd = med(samples, (f) => f.ipd);
  const roll = med(samples, (f) => f.roll);
  const blinkOpen = med(samples, (f) => f.blink);
  if (ipd === null || roll === null || blinkOpen === null) return { ok: false, valid: samples.length };
  const baseline: Baseline = {
    v: 1,
    at,
    n: samples.length,
    f: {
      ipd,
      roll,
      blinkOpen,
      pitch: med(samples, (f) => f.pitch),
      yaw: med(samples, (f) => f.yaw),
      ipdRatio: med(samples, (f) => f.ipdRatio),
      shTilt: med(samples, (f) => f.shTilt),
      shYn: med(samples, (f) => f.shYn),
      earYn: med(samples, (f) => f.earYn),
      dn: med(samples, (f) => f.dn),
      lean: med(samples, (f) => f.lean),
    },
    sigma: Object.fromEntries(CHECK_IDS.map((id) => [id, null])) as Record<CheckId, number | null>,
  };
  for (const id of CHECK_IDS) {
    const vals = samples.map((s) => computeMetrics(s, baseline)[id]).filter((v): v is number => v !== null);
    baseline.sigma[id] = vals.length >= MIN_VALID_SAMPLES ? robustSigma(vals) : null;
  }
  return { ok: true, baseline };
}

export function isBaseline(x: unknown): x is Baseline {
  const b = x as Baseline | null;
  return !!b && b.v === 1 && typeof b.f?.ipd === 'number' && typeof b.f?.roll === 'number' && !!b.sigma;
}
