export interface BlinkCfg {
  enter: number;
  exit: number;
  deep: number;
  minMs: number;
  maxMs: number;
  windowMs: number;
  minObservedMs: number;
  maxGapMs: number;
  lowRate: number;
  lowRateExit: number;
  lowSustainMs: number;
  stareMs: number;
}

/** Thresholds scaled from the person's open-eye blendshape level. */
export function blinkCfg(open = 0.1): BlinkCfg {
  const o = Math.min(0.5, Math.max(0, open));
  return {
    enter: o + 0.3 * (1 - o),
    exit: o + 0.15 * (1 - o),
    deep: o + 0.6 * (1 - o),
    minMs: 30,
    maxMs: 700,
    windowMs: 60_000,
    minObservedMs: 20_000,
    maxGapMs: 600,
    lowRate: 8,
    lowRateExit: 10,
    lowSustainMs: 30_000,
    stareMs: 11_000,
  };
}

export interface Blink {
  t: number;
  dur: number;
  incomplete: boolean;
}

export interface BlinkState {
  closing: { t0: number; peak: number } | null;
  blinks: Blink[];
  obs: { t: number; dt: number }[];
  prevT: number | null;
  faceSince: number | null;
  lastRestT: number | null;
  lowSince: number | null;
  lowRate: boolean;
  total: number;
  totalIncomplete: number;
}

export const initialBlink = (): BlinkState => ({
  closing: null, blinks: [], obs: [], prevT: null, faceSince: null, lastRestT: null,
  lowSince: null, lowRate: false, total: 0, totalIncomplete: 0,
});

export interface BlinkView {
  rate: number | null;
  incompleteShare: number | null;
  sinceBlinkMs: number | null;
  /** How long the eyes have been closed right now. */
  closedMs: number;
  stare: boolean;
  observedMs: number;
}

export interface BlinkStep {
  state: BlinkState;
  blink: Blink | null;
  view: BlinkView;
}

/** Feed null when no face is visible. A missing face is never treated as closed eyes. */
export function stepBlink(prev: BlinkState, t: number, eyes: { l: number; r: number } | null, cfg: BlinkCfg): BlinkStep {
  const s: BlinkState = { ...prev };
  let blink: Blink | null = null;

  if (!eyes) {
    s.closing = null;
    s.prevT = null;
    s.faceSince = null;
  } else {
    s.faceSince ??= t;
    if (s.prevT !== null && t - s.prevT <= cfg.maxGapMs) s.obs = [...s.obs, { t, dt: t - s.prevT }];
    const score = (eyes.l + eyes.r) / 2;
    if (!s.closing) {
      if (score >= cfg.enter) s.closing = { t0: t, peak: score };
    } else {
      s.closing = { t0: s.closing.t0, peak: Math.max(s.closing.peak, score) };
      if (score <= cfg.exit) {
        const dur = t - s.closing.t0;
        if (dur >= cfg.minMs && dur <= cfg.maxMs) {
          blink = { t, dur, incomplete: s.closing.peak < cfg.deep };
          s.blinks = [...s.blinks, blink];
          s.total++;
          if (blink.incomplete) s.totalIncomplete++;
        } else if (dur > cfg.maxMs) s.lastRestT = t;
        s.closing = null;
      }
    }
    s.prevT = t;
  }

  const from = t - cfg.windowMs;
  if (s.blinks.length && s.blinks[0].t < from) s.blinks = s.blinks.filter((b) => b.t >= from);
  if (s.obs.length && s.obs[0].t < from) s.obs = s.obs.filter((o) => o.t >= from);
  const observedMs = s.obs.reduce((a, o) => a + o.dt, 0);
  const rate = observedMs >= cfg.minObservedMs ? (s.blinks.length * 60_000) / observedMs : null;
  const inc = s.blinks.filter((b) => b.incomplete).length;
  const incompleteShare = s.blinks.length >= 5 ? inc / s.blinks.length : null;

  if (rate !== null && rate < cfg.lowRate) {
    s.lowSince ??= t;
    if (t - s.lowSince >= cfg.lowSustainMs) s.lowRate = true;
  } else if (rate === null || rate >= cfg.lowRateExit) {
    s.lowSince = null;
    s.lowRate = false;
  }

  let sinceBlinkMs: number | null = null;
  if (s.faceSince !== null) {
    const last = Math.max(s.blinks.length ? s.blinks[s.blinks.length - 1].t : -Infinity, s.lastRestT ?? -Infinity, s.faceSince);
    sinceBlinkMs = t - last;
  }
  const closedMs = s.closing ? t - s.closing.t0 : 0;
  const stare = sinceBlinkMs !== null && sinceBlinkMs >= cfg.stareMs && !s.closing;
  return { state: s, blink, view: { rate, incompleteShare, sinceBlinkMs, closedMs, stare, observedMs } };
}
