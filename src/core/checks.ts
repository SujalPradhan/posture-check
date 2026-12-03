import type { CheckId } from './types.ts';
import type { Features } from './features.ts';

export interface CheckDef {
  id: CheckId;
  label: string;
  /** Alert threshold in metric units. */
  enter: number;
  /** Clear threshold in metric units. */
  exit: number;
  /** Smallest dead zone in metric units. */
  floor: number;
  /** pos: only increases are bad. abs: either direction. */
  polarity: 'pos' | 'abs';
  needs: 'face' | 'shoulders' | 'ears';
  fmt: (v: number) => string;
  hint: string;
}

const signed = (n: number, unit: string) => {
  const r = Math.round(n);
  return `${r > 0 ? '+' : ''}${r === 0 ? 0 : r}${unit}`;
};
const pct = (v: number) => signed(v * 100, '%');
const deg = (v: number) => signed(v, '°');
const sw = pct;

export const CHECKS: Record<CheckId, CheckDef> = {
  close: { id: 'close', label: 'Distance to screen', enter: 0.15, exit: 0.08, floor: 0.03, polarity: 'pos', needs: 'face', fmt: pct, hint: 'Interpupil distance vs baseline' },
  forward: { id: 'forward', label: 'Forward head', enter: 0.12, exit: 0.06, floor: 0.04, polarity: 'pos', needs: 'shoulders', fmt: pct, hint: 'Head size vs shoulder width' },
  pitch: { id: 'pitch', label: 'Head down or up', enter: 12, exit: 7, floor: 4, polarity: 'abs', needs: 'face', fmt: deg, hint: 'Plus is head down' },
  tilt: { id: 'tilt', label: 'Head tilt', enter: 10, exit: 6, floor: 3, polarity: 'abs', needs: 'face', fmt: deg, hint: 'Eye line roll' },
  slouch: { id: 'slouch', label: 'Slouch', enter: 0.12, exit: 0.06, floor: 0.04, polarity: 'pos', needs: 'ears', fmt: sw, hint: 'Ear to shoulder drop' },
  shoulderTilt: { id: 'shoulderTilt', label: 'Shoulder tilt', enter: 5, exit: 3, floor: 1.5, polarity: 'abs', needs: 'shoulders', fmt: deg, hint: 'Shoulder line angle' },
  shrug: { id: 'shrug', label: 'Shoulders raised', enter: 0.1, exit: 0.05, floor: 0.04, polarity: 'pos', needs: 'ears', fmt: sw, hint: 'Shoulder rise, head movement removed' },
  lean: { id: 'lean', label: 'Leaning sideways', enter: 0.2, exit: 0.12, floor: 0.06, polarity: 'abs', needs: 'ears', fmt: sw, hint: 'Head offset from shoulders' },
};

export const ISSUE_TEXT: Record<CheckId, (dir: number) => string> = {
  close: () => 'You are sitting too close to the screen',
  forward: () => 'Your head is drifting forward',
  pitch: (d) => (d > 0 ? 'Your head is tilted down' : 'Your head is tilted back'),
  tilt: () => 'Your head is tilted to one side',
  slouch: () => 'You are slouching',
  shoulderTilt: () => 'Your shoulders are uneven',
  shrug: () => 'Your shoulders are raised',
  lean: () => 'You are leaning to one side',
};

export const ISSUE_FIX: Record<CheckId, (dir: number) => string> = {
  close: () => 'Move back until the screen is about an arm\'s length away.',
  forward: () => 'Sit back and tuck your chin.',
  pitch: (d) => (d > 0 ? 'Lift your chin or raise the screen.' : 'Lower your chin a little.'),
  tilt: () => 'Bring your head back to level.',
  slouch: () => 'Slide your hips back and sit tall.',
  shoulderTilt: () => 'Level your shoulders and relax both arms.',
  shrug: () => 'Breathe out and let your shoulders drop.',
  lean: () => 'Sit centred in front of the screen.',
};

/** Baseline medians of the features recorded while sitting upright. From v2 on, ipd is the frontal-equivalent distance. */
export interface Baseline {
  v: 1 | 2;
  at: number;
  n: number;
  f: {
    ipd: number;
    roll: number;
    pitch: number | null;
    yaw: number | null;
    ipdRatio: number | null;
    shTilt: number | null;
    shYn: number | null;
    earYn: number | null;
    dn: number | null;
    lean: number | null;
    blinkOpen: number;
  };
  /** Robust spread of each check metric over the calibration samples. */
  sigma: Record<CheckId, number | null>;
}

export type Metrics = Record<CheckId, number | null>;

const sub = (a: number | null, b: number | null) => (a === null || b === null ? null : a - b);

/** Change of every check metric relative to the personal baseline. Null when it cannot be assessed. */
export function computeMetrics(f: Features, b: Baseline): Metrics {
  const bf = b.f;
  const shRise = f.shYn !== null && bf.shYn !== null ? bf.shYn - f.shYn : null;
  const headRise = f.earYn !== null && bf.earYn !== null ? bf.earYn - f.earYn : null;
  const drop = f.dn !== null && bf.dn !== null ? bf.dn - f.dn : null;
  const shrug = shRise !== null && headRise !== null ? shRise - Math.max(0, headRise) : null;
  const slouch = drop !== null && shrug !== null ? drop - Math.max(0, shrug) : null;
  return {
    close: f.ipdF / bf.ipd - 1,
    forward: f.ipdRatio !== null && bf.ipdRatio !== null ? f.ipdRatio / bf.ipdRatio - 1 : null,
    pitch: sub(f.pitch, bf.pitch),
    tilt: f.roll - bf.roll,
    slouch,
    shoulderTilt: sub(f.shTilt, bf.shTilt),
    shrug,
    lean: sub(f.lean, bf.lean),
  };
}
