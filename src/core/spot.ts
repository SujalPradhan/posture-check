export interface SpotCfg {
  everyMs: number;
  sampleMs: number;
}
export const defaultSpotCfg: SpotCfg = { everyMs: 15 * 60_000, sampleMs: 10_000 };

export interface SpotState {
  phase: 'idle' | 'sampling';
  nextAt: number | null;
  startedAt: number;
}
export const initialSpot = (): SpotState => ({ phase: 'idle', nextAt: null, startedAt: 0 });

/** A sample runs for sampleMs, then the camera stays off until everyMs after the sample began. */
export function stepSpot(prev: SpotState, t: number, cfg: SpotCfg): { state: SpotState; wantCamera: boolean; event: 'start' | 'end' | null } {
  const s = { ...prev };
  s.nextAt ??= t;
  if (s.phase === 'idle' && t >= s.nextAt) {
    s.phase = 'sampling';
    s.startedAt = t;
    return { state: s, wantCamera: true, event: 'start' };
  }
  if (s.phase === 'sampling' && t - s.startedAt >= cfg.sampleMs) {
    s.phase = 'idle';
    s.nextAt = s.startedAt + cfg.everyMs;
    return { state: s, wantCamera: false, event: 'end' };
  }
  return { state: s, wantCamera: s.phase === 'sampling', event: null };
}

/** Pulls the next sample forward, for a manual check. */
export function requestSpot(prev: SpotState, t: number): SpotState {
  return prev.phase === 'idle' ? { ...prev, nextAt: t } : prev;
}
