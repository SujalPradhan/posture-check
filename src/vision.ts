import type { FaceLandmarker, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Frame, Lm } from './core/types.ts';

const BASE = import.meta.env.BASE_URL;
const WASM = `${BASE}mediapipe/wasm`;
const FACE_MODEL = `${BASE}models/face_landmarker.task`;
const POSE_MODEL = `${BASE}models/pose_landmarker_lite.task`;
const HAND_MODEL = `${BASE}models/hand_landmarker.task`;

type Vision = typeof import('@mediapipe/tasks-vision');
type Files = Awaited<ReturnType<Vision['FilesetResolver']['forVisionTasks']>>;

/** Runs the face, pose and hand landmarkers on a video element and returns one frame of raw landmarks. */
export class Tracker {
  delegate: 'GPU' | 'CPU' | '' = '';
  private vision: Vision | null = null;
  private files: Files | null = null;
  private face: FaceLandmarker | null = null;
  private pose: PoseLandmarker | null = null;
  private hand: HandLandmarker | null = null;
  private lastTs = 0;

  private ts(now: number) {
    this.lastTs = Math.max(this.lastTs + 1, Math.round(now));
    return this.lastTs;
  }

  private async makeFace(gpu: boolean) {
    return this.vision!.FaceLandmarker.createFromOptions(this.files!, {
      baseOptions: { modelAssetPath: FACE_MODEL, delegate: gpu ? 'GPU' : 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  }

  private async makePose(gpu: boolean) {
    return this.vision!.PoseLandmarker.createFromOptions(this.files!, {
      baseOptions: { modelAssetPath: POSE_MODEL, delegate: gpu ? 'GPU' : 'CPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
  }

  private async makeHand(gpu: boolean) {
    return this.vision!.HandLandmarker.createFromOptions(this.files!, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: gpu ? 'GPU' : 'CPU' },
      runningMode: 'VIDEO',
      numHands: 2,
    });
  }

  async load(withHands: boolean) {
    this.vision ??= await import('@mediapipe/tasks-vision');
    this.files ??= await this.vision.FilesetResolver.forVisionTasks(WASM);
    if (!this.face) {
      try {
        this.face = await this.makeFace(true);
        this.pose = await this.makePose(true);
        this.delegate = 'GPU';
      } catch {
        this.face?.close();
        this.face = await this.makeFace(false);
        this.pose = await this.makePose(false);
        this.delegate = 'CPU';
      }
    }
    if (withHands && !this.hand) this.hand = await this.makeHand(this.delegate === 'GPU').catch(() => this.makeHand(false));
  }

  get hasHands() {
    return !!this.hand;
  }

  private async fallbackToCpu() {
    if (this.delegate !== 'GPU') return;
    const hadHand = !!this.hand;
    this.face?.close();
    this.pose?.close();
    this.hand?.close();
    this.face = this.pose = this.hand = null;
    this.delegate = 'CPU';
    this.face = await this.makeFace(false);
    this.pose = await this.makePose(false);
    if (hadHand) this.hand = await this.makeHand(false);
  }

  async detect(video: HTMLVideoElement, now: number, withHands: boolean): Promise<Frame> {
    try {
      return this.run(video, now, withHands);
    } catch (e) {
      if (this.delegate !== 'GPU') throw e;
      await this.fallbackToCpu();
      return this.run(video, now, withHands);
    }
  }

  private run(video: HTMLVideoElement, now: number, withHands: boolean): Frame {
    const ts = this.ts(now);
    const aspect = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 4 / 3;
    const f = this.face!.detectForVideo(video, ts);
    const cats = f.faceBlendshapes?.[0]?.categories ?? [];
    const score = (name: string) => cats.find((c) => c.categoryName === name)?.score ?? 0;
    const lm = f.faceLandmarks?.[0];
    const matrix = f.facialTransformationMatrixes?.[0]?.data;
    const face = lm
      ? { landmarks: lm as Lm, blinkL: score('eyeBlinkLeft'), blinkR: score('eyeBlinkRight'), matrix: matrix ? Array.from(matrix) : null }
      : null;
    const p = this.pose!.detectForVideo(video, ts);
    const pl = p.landmarks?.[0];
    const pose = pl ? { landmarks: pl.map((q) => ({ x: q.x, y: q.y, z: q.z, v: q.visibility })) as Lm } : null;
    let hands: Lm[] | undefined;
    if (withHands && this.hand) hands = this.hand.detectForVideo(video, ts).landmarks as Lm[];
    return { t: now, aspect, face, pose, hands };
  }
}
