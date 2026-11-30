import type { Frame, Lm } from './core/types.ts';

const POSE_LINES: [number, number][] = [[11, 12], [7, 8], [11, 7], [12, 8]];
const HAND_LINES: [number, number][] = [[0, 5], [5, 9], [9, 13], [13, 17], [17, 0], [0, 1], [1, 2], [2, 3], [3, 4], [5, 6], [6, 7], [7, 8], [9, 10], [10, 11], [11, 12], [13, 14], [14, 15], [15, 16], [17, 18], [18, 19], [19, 20]];
const FACE_POINTS = [10, 152, 234, 454, 33, 263, 468, 473, 1];

export function drawOverlay(canvas: HTMLCanvasElement, frame: Frame | null) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  if (!frame) return;
  // The video uses object-fit: cover, so map normalized coordinates through the same crop.
  const vw = frame.aspect, vh = 1;
  const scale = Math.max(w / vw, h / vh);
  const ox = (w - vw * scale) / 2, oy = (h - vh * scale) / 2;
  const px = (p: { x: number; y: number }) => [ox + p.x * vw * scale, oy + p.y * vh * scale] as const;

  const dot = (lm: Lm, i: number, r: number, color: string) => {
    const p = lm[i];
    if (!p) return;
    const [x, y] = px(p);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  const line = (lm: Lm, a: number, b: number, color: string) => {
    const p = lm[a], q = lm[b];
    if (!p || !q) return;
    const [x1, y1] = px(p), [x2, y2] = px(q);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  if (frame.face) for (const i of FACE_POINTS) dot(frame.face.landmarks, i, i >= 468 ? 3 : 2.5, '#7be0d6');
  if (frame.pose) {
    const lm = frame.pose.landmarks;
    for (const [a, b] of POSE_LINES) line(lm, a, b, '#f2c46d');
    for (const i of [7, 8, 11, 12]) dot(lm, i, 4, '#f2c46d');
  }
  for (const hand of frame.hands ?? []) {
    for (const [a, b] of HAND_LINES) line(hand, a, b, '#ffffff99');
  }
}
