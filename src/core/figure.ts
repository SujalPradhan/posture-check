export interface FigurePose {
  forward: number;
  slouch: number;
  away: number;
}

export interface Pt {
  x: number;
  y: number;
}

export interface Figure {
  hip: Pt;
  mid: Pt;
  shoulder: Pt;
  head: Pt;
  elbow: Pt;
  hand: Pt;
  knee: Pt;
  foot: Pt;
  gaze: Pt;
}

export const FIGURE_W = 100;
export const FIGURE_H = 75;
const SCREEN: Pt = { x: 80, y: 38 };
const FAR: Pt = { x: 92, y: 12 };

const mix = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Side view of a seated person facing right, in a 100 by 75 box. */
export function figurePoints(p: FigurePose, breath = 0): Figure {
  const f = clamp01(p.forward);
  const s = clamp01(p.slouch);
  const a = clamp01(p.away);
  const hip = { x: 40, y: 58 };
  const shoulder = { x: hip.x - 9 * s, y: hip.y - 24 + 4 * s + breath };
  const mid = { x: (hip.x + shoulder.x) / 2 - 6 * s, y: (hip.y + shoulder.y) / 2 };
  const head = { x: shoulder.x + 2 + 14 * f + 8 * s, y: shoulder.y - 13 + 2 * s - 2 * a };
  const hand = { x: 64, y: 50 };
  const elbow = { x: shoulder.x + 8 + 3 * f, y: shoulder.y + 14 };
  return { hip, mid, shoulder, head, elbow, hand, knee: { x: 60, y: 58 }, foot: { x: 60, y: 72 }, gaze: mix(SCREEN, FAR, a) };
}
