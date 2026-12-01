import { CHECK_IDS, type CheckId, type Frame } from './types.ts';
import { extractFeatures, type Features } from './features.ts';
import { CHECKS, ISSUE_TEXT, computeMetrics, type Baseline } from './checks.ts';
import { CALIBRATION_MS, MIN_VALID_SAMPLES, calibrate } from './calibration.ts';
import { initialCheck, stepCheck, thresholds, type CheckState, type CheckStatus } from './judge.ts';
import { blinkCfg, initialBlink, stepBlink, type BlinkView } from './blink.ts';
import {
  defaultBreakCfg, defaultStillCfg, defaultTwentyCfg, initialBreak, initialStill, initialTwenty,
  isLookingAway, nextTwentyMs, resetTwenty, sittingMs, snoozeTwenty, stepBreak, stepStill, stepTwenty, stillForMs,
  type BreakState, type StillState, type TwentyCfg, type TwentyState,
} from './timers.ts';
import { initialTouch, stepTouch, touchesLastHour, type TouchState } from './touch.ts';
import type { Acct } from './history.ts';
import { defaultSettings, type Settings } from './settings.ts';
import { median } from './stats.ts';

const MAX_ACCT_MS = 2000;
const POSTURE_REPEAT_MS = 10 * 60_000;

export type NudgeKind = 'posture' | 'stare' | 'lowBlink' | 'twenty' | 'break' | 'still';

export type EngineEvent =
  | { type: 'nudge'; kind: NudgeKind; message: string; check?: CheckId }
  | { type: 'blink'; incomplete: boolean }
  | { type: 'break' }
  | { type: 'touch' }
  | { type: 'twentyDone' }
  | { type: 'twentySkipped' }
  | { type: 'calibrated'; baseline: Baseline }
  | { type: 'calibrationFailed'; valid: number };

export interface CheckView {
  id: CheckId;
  label: string;
  status: CheckStatus | 'off';
  /** Signed change from baseline, smoothed. Null when it cannot be assessed. */
  value: number | null;
  text: string;
  /** Alert threshold in metric units. */
  enter: number;
  /** Share of the alert threshold reached, 0 to 1 and beyond. */
  ratio: number;
}

export interface Snapshot {
  t: number;
  present: boolean;
  calibration: { state: 'none' | 'running' | 'ready' | 'failed'; progress: number; valid: number };
  status: { kind: 'calibrate' | 'away' | 'good' | 'issue' | 'unknown' | 'idle'; text: string; check?: CheckId };
  checks: CheckView[];
  eyes: BlinkView & { blinks: number; lowRate: boolean; distanceCm: number | null; enabled: boolean };
  timers: {
    sittingMs: number;
    breaks: number;
    breakDue: boolean;
    twentyPhase: TwentyState['phase'];
    nextTwentyMs: number;
    twentyLookMs: number;
    twentyDone: number;
    stillMs: number;
    touchesPerHour: number;
    touchesTotal: number;
  };
  acct: Acct;
  events: EngineEvent[];
}

const DIST_HFOV_DEG = 60;
const IRIS_MM = 11.7;

/** Rough distance assuming a 60 degree horizontal field of view. */
export function estimateDistanceCm(irisDiaWidthUnits: number): number {
  const k = 2 * Math.tan((DIST_HFOV_DEG / 2) * (Math.PI / 180));
  return IRIS_MM / (k * irisDiaWidthUnits) / 10;
}

export class Engine {
  settings: Settings;
  baseline: Baseline | null;
  twentyCfg: TwentyCfg = defaultTwentyCfg;
  private checks = Object.fromEntries(CHECK_IDS.map((id) => [id, initialCheck()])) as Record<CheckId, CheckState>;
  private lastNudge: Partial<Record<CheckId, number>> = {};
  private blink = initialBlink();
  private brk: BreakState = initialBreak();
  private twenty: TwentyState = initialTwenty();
  private still: StillState = initialStill();
  private touch: TouchState = initialTouch();
  private calib: { start: number; samples: Features[] } | null = null;
  private calibState: 'none' | 'running' | 'ready' | 'failed' = 'none';
  private calibValid = 0;
  private lastT: number | null = null;
  private irisDias: number[] = [];
  private stareNudged = false;
  private twentyMissed = false;
  private lowNudged = false;
  private calibPending = false;
  private last: Snapshot | null = null;

  constructor(settings: Settings = defaultSettings(), baseline: Baseline | null = null) {
    this.settings = settings;
    this.baseline = baseline;
    if (baseline) this.calibState = 'ready';
  }

  setSettings(s: Settings) {
    this.settings = s;
  }

  setBaseline(b: Baseline | null) {
    this.baseline = b;
    this.calibState = b ? 'ready' : 'none';
    this.resetChecks();
  }

  /** Starts calibrating at the time of the next frame. */
  requestCalibration() {
    this.calibPending = true;
  }

  startCalibration(t: number) {
    this.calibPending = false;
    this.calib = { start: t, samples: [] };
    this.calibState = 'running';
    this.calibValid = 0;
    this.resetChecks();
  }

  snoozeTwenty(t: number) {
    this.twenty = snoozeTwenty(this.twenty, t, this.twentyCfg);
  }

  /** Clears the live state of all checks and timers except the day totals. */
  private resetChecks() {
    for (const id of CHECK_IDS) this.checks[id] = initialCheck();
    this.lastNudge = {};
  }

  get snapshot(): Snapshot | null {
    return this.last;
  }

  step(frame: Frame): Snapshot {
    const t = frame.t;
    const events: EngineEvent[] = [];
    const dtMs = this.lastT === null ? 0 : Math.min(MAX_ACCT_MS, Math.max(0, t - this.lastT));
    this.lastT = t;
    const st = this.settings;
    const continuous = st.mode === 'continuous';
    const feat = extractFeatures(frame);
    const present = frame.face !== null;

    if (this.calibPending) this.startCalibration(t);
    if (this.calib) this.stepCalibration(t, feat, events);

    const calibrated = !!this.baseline && this.calibState === 'ready';
    const metrics = feat && calibrated ? computeMetrics(feat, this.baseline!) : null;
    for (const id of CHECK_IDS) {
      if (!st.checks[id] || !calibrated) {
        this.checks[id] = initialCheck();
        continue;
      }
      const prev = this.checks[id];
      const next = stepCheck(prev, metrics ? metrics[id] : null, t, CHECKS[id], this.baseline!.sigma[id], st.sensitivity);
      this.checks[id] = next;
      const ln = this.lastNudge[id];
      if (next.status === 'alert' && (prev.status !== 'alert' || (ln !== undefined && t - ln >= POSTURE_REPEAT_MS))) {
        this.lastNudge[id] = t;
        events.push({ type: 'nudge', kind: 'posture', message: ISSUE_TEXT[id](next.dir), check: id });
      }
    }

    // Eyes
    const cfg = blinkCfg(this.baseline?.f.blinkOpen);
    const eyesOn = st.eyes && continuous;
    let bview: BlinkView;
    if (eyesOn) {
      const b = stepBlink(this.blink, t, frame.face ? { l: frame.face.blinkL, r: frame.face.blinkR } : null, cfg);
      this.blink = b.state;
      bview = b.view;
      if (b.blink) events.push({ type: 'blink', incomplete: b.blink.incomplete });
      if (bview.stare && !this.stareNudged) {
        this.stareNudged = true;
        events.push({ type: 'nudge', kind: 'stare', message: 'You have not blinked for a while. Blink a few times.' });
      }
      if (!bview.stare && b.blink) this.stareNudged = false;
      if (this.blink.lowRate && !this.lowNudged) {
        this.lowNudged = true;
        events.push({ type: 'nudge', kind: 'lowBlink', message: 'Your blink rate is low. Look away from the screen for a moment.' });
      }
      if (!this.blink.lowRate) this.lowNudged = false;
    } else {
      bview = { rate: null, incompleteShare: null, sinceBlinkMs: null, closedMs: 0, stare: false, observedMs: 0 };
    }

    let distanceCm: number | null = null;
    if (feat?.irisDia) {
      this.irisDias = [...this.irisDias.slice(-6), feat.irisDia];
      distanceCm = estimateDistanceCm(median(this.irisDias));
    } else if (!feat) this.irisDias = [];

    // Sitting time
    const bs = stepBreak(this.brk, t, present, { ...defaultBreakCfg, remindMs: st.breakEveryMin * 60_000 });
    this.brk = bs.state;
    let breaks = 0;
    if (bs.event === 'break') {
      breaks = 1;
      events.push({ type: 'break' });
      this.twenty = resetTwenty(this.twenty, t);
      this.twentyMissed = false;
    }
    if (bs.event === 'remind') {
      events.push({ type: 'nudge', kind: 'break', message: `You have been sitting for ${Math.round(sittingMs(this.brk, t) / 60000)} minutes. Stand up and move.` });
    }

    // 20-20-20
    const b0 = this.baseline?.f;
    const away = !!feat && isLookingAway({ yaw: feat.yaw, pitch: feat.pitch, baseYaw: b0?.yaw ?? null, basePitch: b0?.pitch ?? null, closedMs: bview.closedMs });
    if (st.twenty && continuous) {
      const wasDue = this.twenty.phase === 'due';
      const tw = stepTwenty(this.twenty, t, present, away, this.twentyCfg);
      this.twenty = tw.state;
      if (tw.event === 'prompt' && wasDue && !this.twentyMissed) {
        this.twentyMissed = true;
        events.push({ type: 'twentySkipped' });
      }
      if (tw.event === 'done' || (tw.event === 'prompt' && !wasDue)) this.twentyMissed = false;
      if (tw.event === 'prompt') events.push({ type: 'nudge', kind: 'twenty', message: 'Look at something about 6 m away for 20 seconds.' });
      if (tw.event === 'done') events.push({ type: 'twentyDone' });
    }

    // Stillness
    if (st.stillness && continuous) {
      const s = stepStill(this.still, t, feat ? { eye: feat.eye, ipd: feat.ipd, shMid: feat.shMid, sw: feat.sw, pitch: feat.pitch, yaw: feat.yaw } : null, defaultStillCfg);
      this.still = s.state;
      if (s.event) events.push({ type: 'nudge', kind: 'still', message: 'You have been still for a long time. Roll your neck and shoulders.' });
    }

    // Face touching
    let touches = 0;
    if (st.touch && continuous) {
      const tt = stepTouch(this.touch, t, frame.hands, feat?.box ?? null);
      this.touch = tt.state;
      if (tt.started) {
        touches = 1;
        events.push({ type: 'touch' });
      }
    }

    const checks = this.views();
    const status = this.status(calibrated, present, checks);
    const issue = status.kind === 'issue' ? status.check : undefined;
    const acct: Acct = {
      dtMs: this.calib ? 0 : dtMs,
      kind: status.kind === 'good' ? 'good' : status.kind === 'issue' ? 'issue' : status.kind === 'away' ? 'away' : 'unknown',
      issue,
      blinks: events.filter((e) => e.type === 'blink').length,
      incomplete: events.filter((e) => e.type === 'blink' && e.incomplete).length,
      observedMs: eyesOn && present && dtMs <= 600 ? dtMs : 0,
      breaks,
      touches,
      twentyDone: events.filter((e) => e.type === 'twentyDone').length,
      twentySkipped: events.filter((e) => e.type === 'twentySkipped').length,
    };

    const snap: Snapshot = {
      t,
      present,
      calibration: {
        state: this.calibState,
        progress: this.calib ? Math.min(1, (t - this.calib.start) / CALIBRATION_MS) : this.calibState === 'ready' ? 1 : 0,
        valid: this.calib ? this.calib.samples.length : this.calibValid,
      },
      status,
      checks,
      eyes: { ...bview, blinks: this.blink.total, lowRate: this.blink.lowRate, distanceCm, enabled: eyesOn },
      timers: {
        sittingMs: sittingMs(this.brk, t),
        breaks: this.brk.breaks,
        breakDue: sittingMs(this.brk, t) >= st.breakEveryMin * 60_000,
        twentyPhase: this.twenty.phase,
        nextTwentyMs: nextTwentyMs(this.twenty, t, this.twentyCfg),
        twentyLookMs: this.twenty.lookMs,
        twentyDone: this.twenty.completed,
        stillMs: stillForMs(this.still, t),
        touchesPerHour: touchesLastHour(this.touch, t),
        touchesTotal: this.touch.total,
      },
      acct,
      events,
    };
    this.last = snap;
    return snap;
  }

  private stepCalibration(t: number, feat: Features | null, events: EngineEvent[]) {
    const c = this.calib!;
    if (feat) c.samples.push(feat);
    if (t - c.start < CALIBRATION_MS) return;
    this.calib = null;
    this.calibValid = c.samples.length;
    const res = calibrate(c.samples, Date.now());
    if (res.ok) {
      this.baseline = res.baseline;
      this.calibState = 'ready';
      events.push({ type: 'calibrated', baseline: res.baseline });
    } else {
      this.calibState = this.baseline ? 'ready' : 'failed';
      events.push({ type: 'calibrationFailed', valid: res.valid });
    }
  }

  private views(): CheckView[] {
    return CHECK_IDS.map((id) => {
      const def = CHECKS[id];
      const s = this.checks[id];
      const sigma = this.baseline?.sigma[id] ?? null;
      const th = thresholds(def, sigma, this.settings.sensitivity);
      if (!this.settings.checks[id]) return { id, label: def.label, status: 'off', value: null, text: 'Off', enter: th.enter, ratio: 0 };
      const baselineMissing = !this.baseline || sigma === null;
      const na = baselineMissing || s.status === 'na' || s.ema === null;
      const status: CheckStatus = this.baseline ? (baselineMissing ? 'na' : s.status) : 'idle';
      return {
        id,
        label: def.label,
        status,
        value: na ? null : s.ema,
        text: !this.baseline ? 'Needs calibration' : na ? 'Cannot assess' : def.fmt(s.ema!),
        enter: th.enter,
        ratio: na ? 0 : s.value / th.enter,
      };
    });
  }

  private status(calibrated: boolean, present: boolean, checks: CheckView[]): Snapshot['status'] {
    if (this.calib) return { kind: 'calibrate', text: 'Calibrating. Sit upright and look at the screen.' };
    if (!calibrated) return { kind: 'calibrate', text: 'Calibrate to start' };
    if (!present) return { kind: 'away', text: 'Face not visible' };
    const alerts = checks.filter((c) => c.status === 'alert');
    if (alerts.length) {
      const worst = alerts.reduce((a, b) => (b.ratio > a.ratio ? b : a));
      return { kind: 'issue', text: ISSUE_TEXT[worst.id](this.checks[worst.id].dir), check: worst.id };
    }
    if (checks.some((c) => c.status === 'ok' || c.status === 'pending')) return { kind: 'good', text: 'Good' };
    return { kind: 'unknown', text: 'Cannot assess posture' };
  }
}

export { MIN_VALID_SAMPLES };
