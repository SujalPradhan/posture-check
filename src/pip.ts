interface PipApi {
  requestWindow(o: { width: number; height: number }): Promise<Window>;
}

const api = () => (window as unknown as { documentPictureInPicture?: PipApi }).documentPictureInPicture;

export const pipSupported = () => !!api();

/** Small always-on-top status window. */
export class Pip {
  private win: Window | null = null;
  private title: HTMLElement | null = null;
  private sub: HTMLElement | null = null;

  get open() {
    return !!this.win && !this.win.closed;
  }

  async toggle() {
    if (this.open) {
      this.win!.close();
      return;
    }
    const w = await api()!.requestWindow({ width: 300, height: 130 });
    this.win = w;
    w.document.body.style.cssText = 'margin:0;padding:16px;font:14px system-ui,sans-serif;background:#f5f3ee;color:#1f2a2e';
    this.title = w.document.createElement('div');
    this.title.style.cssText = 'font-size:22px;font-weight:650;margin-bottom:6px';
    this.sub = w.document.createElement('div');
    this.sub.style.cssText = 'opacity:.7;line-height:1.5';
    w.document.body.append(this.title, this.sub);
    w.addEventListener('pagehide', () => {
      this.win = null;
    });
  }

  update(title: string, sub: string, color: string) {
    if (!this.open || !this.title || !this.sub) return;
    this.title.textContent = title;
    this.title.style.color = color;
    this.sub.textContent = sub;
  }
}
