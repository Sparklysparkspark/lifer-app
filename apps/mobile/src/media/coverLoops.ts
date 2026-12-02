// Which species card plays its cover loop: one at a time, so the phone never runs more than one
// video decoder for covers. The list reports the species on screen in reading order; cards with a
// loop register themselves; the first of those on screen plays while loops are allowed.

type Listener = () => void;

/** The first species on screen that has a loop. Pure. */
export function pickActive(visible: readonly string[], withLoop: ReadonlyMap<string, number>): string | null {
  return visible.find((name) => (withLoop.get(name) ?? 0) > 0) ?? null;
}

export class CoverLoops {
  private visible: string[] = [];
  private withLoop = new Map<string, number>();
  private allowed = false;
  private active: string | null = null;
  private listeners = new Set<Listener>();

  private update(): void {
    const next = this.allowed ? pickActive(this.visible, this.withLoop) : null;
    if (next === this.active) return;
    this.active = next;
    this.listeners.forEach((l) => l());
  }

  setVisible(names: string[]): void {
    this.visible = names;
    this.update();
  }

  /** Reduce Motion, Low Power Mode or Data Saver turn loops off. */
  setAllowed(allowed: boolean): void {
    this.allowed = allowed;
    this.update();
  }

  /** A mounted card with a loop; returns its unregister. */
  register(name: string): () => void {
    this.withLoop.set(name, (this.withLoop.get(name) ?? 0) + 1);
    this.update();
    return () => {
      const n = (this.withLoop.get(name) ?? 1) - 1;
      if (n > 0) this.withLoop.set(name, n);
      else this.withLoop.delete(name);
      this.update();
    };
  }

  isActive = (name: string): boolean => this.active === name;

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export const coverLoops = new CoverLoops();

/** A loop's files travel through the thumbnail cache under these ids (cache.ts hubPath). */
export const loopVideoId = (key: string): string => `clip~${key}`;
export const loopPosterId = (key: string): string => `clipp~${key}`;
