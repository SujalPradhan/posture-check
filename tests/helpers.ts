import { Engine, type Snapshot } from '../src/core/engine.ts';
import { defaultSettings, type Settings } from '../src/core/settings.ts';
import type { Frame } from '../src/core/types.ts';
import { frames, jitter, rng, upright, type Person, type FrameOpts } from './fixtures.ts';

export function calibratedEngine(settings: Settings = defaultSettings(), seed = 7, t0 = 0): { engine: Engine; t: number } {
  const engine = new Engine(settings);
  engine.startCalibration(t0);
  const r = rng(seed);
  let t = t0;
  for (const f of frames(t0, 10.2, 5, () => jitter(upright(), r))) {
    engine.step(f);
    t = f.t;
  }
  if (engine.snapshot?.calibration.state !== 'ready') throw new Error('calibration did not finish');
  return { engine, t };
}

export function run(engine: Engine, t0: number, seconds: number, at: (ms: number) => Person | [Person, FrameOpts], fps = 5, seed = 3) {
  const r = rng(seed);
  const events: Snapshot['events'] = [];
  let snap: Snapshot | null = null;
  let t = t0;
  for (const f of frames(t0 + 200, seconds, fps, (ms) => {
    const v = at(ms);
    return Array.isArray(v) ? [jitter(v[0], r), v[1]] : jitter(v, r);
  })) {
    snap = engine.step(f);
    events.push(...snap.events);
    t = f.t;
  }
  return { snap: snap!, events, t };
}

export const check = (s: Snapshot, id: string) => s.checks.find((c) => c.id === id)!;
export const nudges = (events: Snapshot['events'], kind?: string) => events.filter((e) => e.type === 'nudge' && (!kind || e.kind === kind));
export type { Frame };
