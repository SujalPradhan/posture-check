export type Wire = { v: 1; type: string; [key: string]: unknown };

/** Close codes the relay uses to say "do not reconnect". */
export const FINAL_CODES = new Set([4001, 4002, 4008, 4010]);

/** A WebSocket that reconnects by itself with backoff, so a device that blinks offline drops back in. */
export class GroupSocket {
  online = false;
  private ws: WebSocket | null = null;
  private tries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private url: () => string,
    private onMessage: (m: Wire) => void,
    private onStatus: (online: boolean, finalCode?: number) => void,
  ) {
    this.open();
  }

  private open() {
    if (this.closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(this.url()); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.tries = 0;
      this.online = true;
      this.onStatus(true);
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ type: 'ping' }), 20000);
    };
    ws.onmessage = ({ data }) => {
      try { const m = JSON.parse(String(data)); if (m && m.v === 1 && typeof m.type === 'string') this.onMessage(m); } catch { /* ignore */ }
    };
    ws.onclose = (e) => {
      clearInterval(this.ping);
      const was = this.online;
      this.online = false;
      if (FINAL_CODES.has(e.code)) { this.closed = true; this.onStatus(false, e.code); return; }
      if (was || this.tries === 0) this.onStatus(false);
      this.retry();
    };
  }

  private retry() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), Math.min(4000, 400 * 2 ** this.tries++) + Math.random() * 300);
  }

  send(message: { type: string; [key: string]: unknown }): boolean {
    if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify({ v: 1, ...message })); return true; }
    return false;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    this.ws?.close();
  }
}
