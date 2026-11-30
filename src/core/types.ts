export interface Pt {
  x: number;
  y: number;
  z?: number;
  /** Visibility 0..1 for pose landmarks. */
  v?: number;
}

/** Landmark list that may be sparse. Missing entries are null or undefined. */
export type Lm = (Pt | null | undefined)[];

export interface FaceInput {
  landmarks: Lm;
  blinkL: number;
  blinkR: number;
  /** 4x4 facial transformation matrix, column-major. */
  matrix: number[] | null;
}

export interface PoseInput {
  landmarks: Lm;
}

export interface Frame {
  /** Milliseconds on a monotonic clock. */
  t: number;
  /** Image width divided by height. */
  aspect: number;
  face: FaceInput | null;
  pose: PoseInput | null;
  /** Undefined when hand detection was not run for this frame. */
  hands?: Lm[];
}

export type CheckId = 'close' | 'forward' | 'pitch' | 'tilt' | 'slouch' | 'shoulderTilt' | 'shrug' | 'lean';

export const CHECK_IDS: CheckId[] = ['close', 'forward', 'pitch', 'tilt', 'slouch', 'shoulderTilt', 'shrug', 'lean'];
