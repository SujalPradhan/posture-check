import type { Frame } from '../src/core/types.ts';
import { upright, frame, ASPECT, type Person, type FrameOpts } from '../src/core/sim.ts';

export { ASPECT, matrix, upright, frame, rng, jitter } from '../src/core/sim.ts';
export type { Person, FrameOpts } from '../src/core/sim.ts';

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
