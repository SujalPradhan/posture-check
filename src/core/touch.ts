import type { Box } from './features.ts';
import type { Lm } from './types.ts';

export interface TouchState {
  on: number;
  off: number;
  touching: boolean;
  events: number[];
  total: number;
}
export const initialTouch = (): TouchState => ({ on: 0, off: 0, touching: false, events: [], total: 0 });

const MARGIN = 0.08;
const MIN_POINTS = 3;
const NEED = 2;

export function handOverlapsFace(hand: Lm, box: Box): boolean {
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  let n = 0;
  for (const p of hand) {
    if (!p) continue;
    if (p.x >= box.x0 - w * MARGIN && p.x <= box.x1 + w * MARGIN && p.y >= box.y0 - h * MARGIN && p.y <= box.y1 + h * MARGIN) n++;
  }
  return n >= MIN_POINTS;
}

/** Hands undefined means detection was skipped on this frame and nothing changes. A touch needs two consecutive overlapping samples. */
export function stepTouch(prev: TouchState, t: number, hands: Lm[] | undefined, box: Box | null): { state: TouchState; started: boolean } {
  if (hands === undefined) return { state: prev, started: false };
  const s = { ...prev };
  const hit = !!box && hands.some((h) => handOverlapsFace(h, box));
  let started = false;
  if (hit) {
    s.on++;
    s.off = 0;
    if (!s.touching && s.on >= NEED) {
      s.touching = true;
      s.total++;
      s.events = [...s.events, t];
      started = true;
    }
  } else {
    s.off++;
    s.on = 0;
    if (s.touching && s.off >= NEED) s.touching = false;
  }
  return { state: s, started };
}

export function touchesLastHour(s: TouchState, t: number): number {
  return s.events.filter((e) => t - e <= 3_600_000).length;
}
