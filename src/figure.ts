import { figurePoints, FIGURE_H, FIGURE_W, type FigurePose } from './core/figure.ts';

/** Draws the simulated posture as a side-view stick figure on a dark canvas. */
export function drawFigure(canvas: HTMLCanvasElement, pose: FigurePose, tone: string, label: string, breath: number) {
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 240;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d')!;
  const k = Math.min(w / FIGURE_W, h / FIGURE_H);
  ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w - FIGURE_W * k) / 2, dpr * (h - FIGURE_H * k) / 2);
  ctx.clearRect(-w, -h, w * 3, h * 3);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const fig = figurePoints(pose, breath);
  const line = (pts: { x: number; y: number }[], color: string, width: number, dash: number[] = []) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const furniture = '#4d5b5f';
  line([{ x: 28, y: 36 }, { x: 28, y: 61 }, { x: 48, y: 61 }], furniture, 1.6);
  line([{ x: 28, y: 61 }, { x: 28, y: 73 }], furniture, 1.6);
  line([{ x: 60, y: 52 }, { x: 96, y: 52 }], furniture, 1.6);
  line([{ x: 66, y: 52 }, { x: 66, y: 73 }], furniture, 1.2);
  ctx.strokeStyle = furniture;
  ctx.lineWidth = 1.6;
  ctx.strokeRect(78, 30, 3, 18);
  line([{ x: 79.5, y: 48 }, { x: 79.5, y: 52 }], furniture, 1.6);
  if (pose.away > 0) {
    ctx.globalAlpha = Math.min(1, pose.away);
    ctx.fillStyle = '#e0c36a';
    ctx.beginPath();
    ctx.arc(FIGURE_W - 8, 10, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#9fb0b3';
    ctx.font = '4px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText('far away', FIGURE_W - 3, 19);
    ctx.globalAlpha = 1;
  }
  line([fig.head, fig.gaze], '#7d8b8e', 0.7, [1.5, 1.5]);
  line([fig.hip, fig.knee, fig.foot], tone, 2.6);
  ctx.beginPath();
  ctx.moveTo(fig.hip.x, fig.hip.y);
  ctx.quadraticCurveTo(fig.mid.x, fig.mid.y, fig.shoulder.x, fig.shoulder.y);
  ctx.strokeStyle = tone;
  ctx.lineWidth = 2.6;
  ctx.stroke();
  line([fig.shoulder, fig.head], tone, 2.2);
  line([fig.shoulder, fig.elbow, fig.hand], tone, 2.2);
  ctx.beginPath();
  ctx.arc(fig.head.x, fig.head.y, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#1b2224';
  ctx.fill();
  ctx.strokeStyle = tone;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(fig.head.x + 2.6, fig.head.y - 0.8, 0.8, 0, Math.PI * 2);
  ctx.fillStyle = tone;
  ctx.fill();
  ctx.fillStyle = '#e7ecea';
  ctx.font = '600 4.6px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(label, 4, 8);
}
