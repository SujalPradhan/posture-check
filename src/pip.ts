interface PipApi {
  requestWindow(o: { width: number; height: number }): Promise<Window>;
}

const api = () => (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture;

const TONES: Record<string, string> = { good: '#6ee7d4', issue: '#ff8f7a', notice: '#f5c26b', calibrate: '#a9abff' };

export const pipSupported = () => !!api();

/** Small always-on-top status window. */
export class Pip {
  private win: Window | null = null;
  private title: HTMLElement | null = null;
  private sub: HTMLElement | null = null;
  private dot: HTMLElement | null = null;

  get open() {
    return !!this.win && !this.win.closed;
  }

  async toggle() {
    if (this.open) {
      this.win!.close();
      return;
    }
    const w = await api()!.requestWindow({ width: 320, height: 130 });
    this.win = w;
    w.document.body.style.cssText = 'margin:0;padding:16px 18px;box-sizing:border-box;min-height:100vh;display:flex;flex-direction:column;justify-content:center;gap:6px;font:14px/1.4 system-ui,-apple-system,sans-serif;background:radial-gradient(120% 140% at 0 0,#1a1b2e,#0a0b10 60%);color:#f4f5f8';
    const row = w.document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:10px';
    this.dot = w.document.createElement('span');
    this.dot.style.cssText = 'flex:none;width:10px;height:10px;border-radius:50%;background:#8a8fa0';
    this.title = w.document.createElement('div');
    this.title.style.cssText = 'font-size:21px;font-weight:650;letter-spacing:-0.01em';
    row.append(this.dot, this.title);
    this.sub = w.document.createElement('div');
    this.sub.style.cssText = 'color:#a4a9b6;padding-left:20px';
    w.document.body.append(row, this.sub);
    w.addEventListener('pagehide', () => {
      this.win = null;
    });
  }

  update(title: string, sub: string, kind: string) {
    if (!this.open || !this.title || !this.sub || !this.dot) return;
    const color = TONES[kind] ?? '#f4f5f8';
    this.title.textContent = title;
    this.title.style.color = color;
    this.dot.style.background = TONES[kind] ?? '#8a8fa0';
    this.sub.textContent = sub;
  }
}
