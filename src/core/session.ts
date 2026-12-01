import { Engine, type Snapshot } from './engine.ts';
import { defaultSettings, type Settings } from './settings.ts';
import { frame, jitter, rng, upright, type FrameOpts, type Person } from './sim.ts';
import type { Frame } from './types.ts';
import { defaultTwentyCfg } from './timers.ts';

export const STEP_MS = 200;
const CALIB_MS = 10_200;
const START_MS = 10_400;
/** Length of the playable part of the scripted session. */
export const SESSION_MS = 88_000;
const TWENTY_AFTER_MS = 65_000;

export interface SessionStep {
  at: number;
  label: string;
}

export const SESSION_STEPS: SessionStep[] = [
  { at: 0, label: 'Sitting well' },
  { at: 8_000, label: 'Your head starts drifting forward' },
  { at: 24_000, label: 'You sit back and correct it' },
  { at: 27_000, label: 'You start to slouch' },
  { at: 39_000, label: 'You sit up again, but blinking slows down' },
  { at: 55_000, label: 'The 20-20-20 break is due' },
  { at: 60_000, label: 'You look at something far away' },
];

const ramp = (p: number, from: number, to: number) => Math.min(1, Math.max(0, (p - from) / (to - from)));

/** The scripted person at `p` milliseconds into the visible session. */
export function scriptedPerson(p: number): [Person, FrameOpts] {
  const base = upright();
  const forward = ramp(p, 8_000, 12_000) - ramp(p, 22_000, 24_000);
  const slouch = ramp(p, 27_000, 29_000) - ramp(p, 37_000, 39_000);
  const away = p >= 60_000 && p < 83_000;
  const blink = (p + START_MS + 3000) % 10_000 < 230 ? 0.9 : base.blink;
  return [{ ...base, ipd: base.ipd * (1 + 0.145 * forward), earDrop: base.earDrop + 0.12 * slouch, yaw: away ? 35 : 0, blink }, {}];
}

/** Drives a real engine with a scripted landmark stream. It never reads or writes stored history. */
export class SampleSession {
  readonly engine: Engine;
  private noise = rng(5);
  private next = 0;
  last: Snapshot | null = null;

  constructor(settings: Settings = defaultSettings()) {
    this.engine = new Engine({ ...settings, mode: 'continuous' });
    this.engine.twentyCfg = { ...defaultTwentyCfg, everyMs: TWENTY_AFTER_MS };
    this.engine.startCalibration(0);
    for (let ms = STEP_MS; ms <= CALIB_MS; ms += STEP_MS) this.last = this.engine.step(this.build(ms - START_MS));
    if (this.engine.snapshot?.calibration.state !== 'ready') throw new Error('sample calibration failed');
  }

  private build(p: number): Frame {
    const [person, opts] = scriptedPerson(p);
    return frame(START_MS + p, jitter(person, this.noise), opts);
  }

  /** Runs every frame up to `ms` of the visible session and returns the snapshots, oldest first. */
  advanceTo(ms: number): Snapshot[] {
    const out: Snapshot[] = [];
    const to = Math.min(ms, SESSION_MS);
    while (this.next + STEP_MS <= to) {
      this.next += STEP_MS;
      this.last = this.engine.step(this.build(this.next));
      out.push(this.last);
    }
    return out;
  }

  get done(): boolean {
    return this.next + STEP_MS > SESSION_MS;
  }

  get elapsed(): number {
    return this.next;
  }
}

export const stepLabel = (ms: number): string => [...SESSION_STEPS].reverse().find((s) => ms >= s.at)?.label ?? SESSION_STEPS[0].label;
