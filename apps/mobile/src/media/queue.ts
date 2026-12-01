// A small download queue: a few at a time, each photo once, newest request first (what is on screen
// now matters more than what was on screen a moment ago).
export class MediaQueue {
  private waiting: string[] = [];
  private running = 0;
  private listeners = new Set<(id: string, path: string) => void>();
  private failed = new Map<string, number>();
  /** Requested and not cancelled: a failure is tried again while the photo is still on screen. */
  private wanted = new Set<string>();

  constructor(
    private readonly work: (id: string) => Promise<string>,
    private readonly concurrency = 4,
    private readonly now: () => number = Date.now,
    private readonly retryAfterMs = 60_000,
  ) {}

  request(id: string): void {
    this.wanted.add(id);
    const at = this.failed.get(id);
    if (at !== undefined && this.now() - at < this.retryAfterMs) return;
    if (this.waiting.includes(id)) return;
    this.waiting.push(id);
    this.pump();
  }

  /** Photos that left the screen before their turn are dropped. */
  cancel(id: string): void {
    this.wanted.delete(id);
    this.waiting = this.waiting.filter((x) => x !== id);
  }

  subscribe(fn: (id: string, path: string) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private pump(): void {
    while (this.running < this.concurrency && this.waiting.length) {
      const id = this.waiting.pop()!;
      this.running++;
      void this.work(id)
        .then((path) => {
          this.wanted.delete(id);
          this.failed.delete(id);
          this.listeners.forEach((l) => l(id, path));
        })
        .catch(() => {
          this.failed.set(id, this.now());
          // Nothing else asks again while a tile stays on screen, so a busy hub would leave it grey.
          // The retry clears its own failure mark: a timer firing a hair early would otherwise be turned
          // away by the wait check and never scheduled again.
          setTimeout(() => {
            if (!this.wanted.has(id)) return;
            this.failed.delete(id);
            this.request(id);
          }, this.retryAfterMs);
        })
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}
