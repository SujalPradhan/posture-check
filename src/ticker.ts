/** Interval timer on a worker thread, so sampling keeps going in hidden tabs. */
export class Ticker {
  private worker: Worker | null = null;
  private url: string | null = null;

  constructor(private onTick: () => void) {}

  start(ms: number) {
    if (!this.worker) {
      const src = 'let id=0;onmessage=(e)=>{clearInterval(id);if(e.data>0)id=setInterval(()=>postMessage(0),e.data)}';
      this.url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      this.worker = new Worker(this.url);
      this.worker.onmessage = () => this.onTick();
    }
    this.worker.postMessage(ms);
  }

  stop() {
    this.worker?.postMessage(0);
    this.worker?.terminate();
    this.worker = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
  }
}
