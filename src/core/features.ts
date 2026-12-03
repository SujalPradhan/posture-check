import type { Frame, Lm, Pt } from './types.ts';

const IRIS_A = 468;
const IRIS_B = 473;
const EYE_OUTER_A = 33;
const EYE_OUTER_B = 263;
const IRIS_EDGES: [number, number][] = [
  [469, 471],
  [474, 476],
];
const EAR_L = 7;
const EAR_R = 8;
const SH_L = 11;
const SH_R = 12;
const MIN_VIS = 0.5;
const MIN_SHOULDER_WIDTH = 0.12;
const MAX_COMP_YAW_DEG = 50;

/** Foreshortening of horizontal face widths at a head yaw, clamped so extreme turns stay bounded. */
export function yawCos(yawDeg: number | null): number {
  if (yawDeg === null) return 1;
  return Math.cos((Math.min(MAX_COMP_YAW_DEG, Math.abs(yawDeg)) * Math.PI) / 180);
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** All distances are in image-height units so x is scaled by the aspect ratio. */
export interface Features {
  /** Interpupil distance in the image. */
  ipd: number;
  /** Interpupil distance corrected to a frontal view. Distance checks use this. */
  ipdF: number;
  /** Iris diameter in image-width units. */
  irisDia: number | null;
  roll: number;
  pitch: number | null;
  yaw: number | null;
  eye: { x: number; y: number };
  blink: number;
  box: Box | null;
  sw: number | null;
  ipdRatio: number | null;
  shTilt: number | null;
  shYn: number | null;
  earYn: number | null;
  dn: number | null;
  lean: number | null;
  shMid: { x: number; y: number } | null;
}

const ok = (p: Pt | null | undefined, minVis = 0): p is Pt =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && (p.v ?? 1) >= minVis;

export function faceBox(lm: Lm): Box | null {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) {
    if (!ok(p)) continue;
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.y > y1) y1 = p.y;
  }
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

function angles(m: number[] | null): { pitch: number; yaw: number } | null {
  if (!m || m.length < 16 || !m.every(Number.isFinite)) return null;
  const deg = 180 / Math.PI;
  // Rotation entries R[row][col] = m[col * 4 + row]. The face looks along +z.
  // Positive pitch is head down, positive yaw is turning toward image-right.
  const pitch = Math.atan2(-m[9], m[5]) * deg;
  const yaw = Math.atan2(m[8], m[10]) * deg;
  return { pitch, yaw };
}

export function extractFeatures(frame: Frame): Features | null {
  const face = frame.face;
  if (!face) return null;
  const a = frame.aspect;
  const lm = face.landmarks;
  const ia = lm[IRIS_A], ib = lm[IRIS_B], ea = lm[EYE_OUTER_A], eb = lm[EYE_OUTER_B];
  if (!ok(ia) || !ok(ib) || !ok(ea) || !ok(eb)) return null;
  const ipd = Math.hypot((ia.x - ib.x) * a, ia.y - ib.y);
  if (ipd < 1e-4) return null;

  const [l, r] = ea.x <= eb.x ? [ea, eb] : [eb, ea];
  const ang = angles(face.matrix);
  const yaw = ang?.yaw ?? null;
  const yc = yawCos(yaw);
  const roll = (Math.atan2(r.y - l.y, ((r.x - l.x) * a) / yc) * 180) / Math.PI;

  const dias: number[] = [];
  for (const [p, q] of IRIS_EDGES) {
    const u = lm[p], w = lm[q];
    if (ok(u) && ok(w)) dias.push(Math.hypot(u.x - w.x, (u.y - w.y) / a));
  }
  const irisDia = dias.length ? dias.reduce((s, v) => s + v, 0) / dias.length / yc : null;

  const f: Features = {
    ipd,
    ipdF: ipd / yc,
    irisDia,
    roll,
    pitch: ang?.pitch ?? null,
    yaw,
    eye: { x: ((ia.x + ib.x) / 2) * a, y: (ia.y + ib.y) / 2 },
    blink: (face.blinkL + face.blinkR) / 2,
    box: faceBox(lm),
    sw: null,
    ipdRatio: null,
    shTilt: null,
    shYn: null,
    earYn: null,
    dn: null,
    lean: null,
    shMid: null,
  };

  const pl = frame.pose?.landmarks;
  const s1 = pl?.[SH_L], s2 = pl?.[SH_R];
  if (pl && ok(s1, MIN_VIS) && ok(s2, MIN_VIS)) {
    const [sl, sr] = s1.x <= s2.x ? [s1, s2] : [s2, s1];
    const sw = Math.hypot((sr.x - sl.x) * a, sr.y - sl.y);
    if (sw >= MIN_SHOULDER_WIDTH) {
      const my = (sl.y + sr.y) / 2;
      const mx = ((sl.x + sr.x) / 2) * a;
      f.sw = sw;
      f.ipdRatio = f.ipdF / sw;
      f.shTilt = (Math.atan2(sr.y - sl.y, (sr.x - sl.x) * a) * 180) / Math.PI;
      f.shYn = my / sw;
      f.shMid = { x: mx, y: my };
      const e1 = pl[EAR_L], e2 = pl[EAR_R];
      if (ok(e1, MIN_VIS) && ok(e2, MIN_VIS)) {
        const ey = (e1.y + e2.y) / 2;
        const ex = ((e1.x + e2.x) / 2) * a;
        f.earYn = ey / sw;
        f.dn = (my - ey) / sw;
        f.lean = (ex - mx) / sw;
      }
    }
  }
  return f;
}
