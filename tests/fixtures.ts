import type { Frame, Lm } from '../src/core/types.ts';

export const ASPECT = 4 / 3;

/** A seated person described in image-height units. x runs 0..ASPECT. */
export interface Person {
  headX: number;
  eyeY: number;
  ipd: number;
  roll: number;
  pitch: number;
  yaw: number;
  blink: number;
  earDrop: number;
  shoulderX: number;
  shoulderY: number;
  shoulderW: number;
  shoulderTilt: number;
  earSpread: number;
}

export const upright = (): Person => ({
  headX: ASPECT / 2, eyeY: 0.4, ipd: 0.09, roll: 0, pitch: 0, yaw: 0, blink: 0.08,
  earDrop: 0.04, shoulderX: ASPECT / 2, shoulderY: 0.82, shoulderW: 0.55, shoulderTilt: 0, earSpread: 0.12,
});

const rad = (d: number) => (d * Math.PI) / 180;

/** Column-major rotation matrix for pitch about x then yaw about y. Pitch down is positive. */
export function matrix(pitchDeg: number, yawDeg: number): number[] {
  const p = rad(pitchDeg), y = rad(yawDeg);
  const cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  // R = Ry * Rx
  const R = [
    [cy, sy * sp, sy * cp],
    [0, cp, -sp],
    [-sy, cy * sp, cy * cp],
  ];
  const m = new Array(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c];
  m[15] = 1;
  return m;
}

export interface FrameOpts {
  noPose?: boolean;
  noFace?: boolean;
  noEars?: boolean;
  lowVis?: boolean;
  hands?: Lm[];
}

export function frame(t: number, p: Person, o: FrameOpts = {}): Frame {
  const a = ASPECT;
  const n = (x: number, y: number) => ({ x: x / a, y });
  let face: Frame['face'] = null;
  if (!o.noFace) {
    const lm: Lm = [];
    const r = rad(p.roll);
    const hx = p.ipd / 2;
    const eyeA = { x: p.headX - hx * Math.cos(r), y: p.eyeY - hx * Math.sin(r) };
    const eyeB = { x: p.headX + hx * Math.cos(r), y: p.eyeY + hx * Math.sin(r) };
    lm[468] = n(eyeA.x, eyeA.y);
    lm[473] = n(eyeB.x, eyeB.y);
    const d = p.ipd * 0.17;
    lm[469] = n(eyeA.x + d / 2, eyeA.y);
    lm[471] = n(eyeA.x - d / 2, eyeA.y);
    lm[474] = n(eyeB.x + d / 2, eyeB.y);
    lm[476] = n(eyeB.x - d / 2, eyeB.y);
    const w = p.ipd * 1.9;
    lm[33] = n(p.headX - w * Math.cos(r), p.eyeY - w * Math.sin(r));
    lm[263] = n(p.headX + w * Math.cos(r), p.eyeY + w * Math.sin(r));
    lm[10] = n(p.headX, p.eyeY - p.ipd * 2.2);
    lm[152] = n(p.headX, p.eyeY + p.ipd * 3.2);
    lm[234] = n(p.headX - p.ipd * 2.3, p.eyeY + p.ipd);
    lm[454] = n(p.headX + p.ipd * 2.3, p.eyeY + p.ipd);
    face = { landmarks: lm, blinkL: p.blink, blinkR: p.blink, matrix: matrix(p.pitch, p.yaw) };
  }
  let pose: Frame['pose'] = null;
  if (!o.noPose) {
    const lm: Lm = [];
    const v = o.lowVis ? 0.1 : 1;
    const tilt = rad(p.shoulderTilt);
    const hw = p.shoulderW / 2;
    lm[11] = { ...n(p.shoulderX - hw * Math.cos(tilt), p.shoulderY - hw * Math.sin(tilt)), v };
    lm[12] = { ...n(p.shoulderX + hw * Math.cos(tilt), p.shoulderY + hw * Math.sin(tilt)), v };
    if (!o.noEars) {
      const earY = p.eyeY + p.earDrop;
      lm[7] = { ...n(p.headX - p.earSpread, earY), v: 1 };
      lm[8] = { ...n(p.headX + p.earSpread, earY), v: 1 };
    }
    pose = { landmarks: lm };
  }
  return { t, aspect: a, face, pose, hands: o.hands };
}

/** Small deterministic noise. */
export function rng(seed = 1) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296 - 0.5;
  };
}

export function jitter(p: Person, r: () => number, k = 1): Person {
  return {
    ...p,
    headX: p.headX + r() * 0.004 * k,
    eyeY: p.eyeY + r() * 0.004 * k,
    ipd: p.ipd * (1 + r() * 0.02 * k),
    roll: p.roll + r() * 0.8 * k,
    pitch: p.pitch + r() * 1.5 * k,
    yaw: p.yaw + r() * 1.5 * k,
    shoulderY: p.shoulderY + r() * 0.004 * k,
    shoulderTilt: p.shoulderTilt + r() * 0.6 * k,
    earDrop: p.earDrop + r() * 0.004 * k,
  };
}

/** Runs frames at fps for seconds, with the person produced by a function of elapsed ms. */
export function* frames(t0: number, seconds: number, fps: number, at: (ms: number) => Person | [Person, FrameOpts]): Generator<Frame> {
  const dt = 1000 / fps;
  for (let ms = 0; ms <= seconds * 1000; ms += dt) {
    const v = at(ms);
    const [p, o] = Array.isArray(v) ? v : [v, {}];
    yield frame(t0 + ms, p, o);
  }
}

/** Moves the whole body toward the camera by factor k, scaling about the image centre. */
export function closer(p: Person, k: number): Person {
  const cy = (y: number) => 0.5 + (y - 0.5) * k;
  return { ...p, ipd: p.ipd * k, shoulderW: p.shoulderW * k, eyeY: cy(p.eyeY), shoulderY: cy(p.shoulderY), earDrop: p.earDrop * k, earSpread: p.earSpread * k };
}
