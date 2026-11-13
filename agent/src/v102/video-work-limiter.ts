/**
 * FIFO admission control for CPU-heavy video work inside one Agent process.
 * A queued worker receives the previous permit directly: no over-admission
 * window exists between release() and the next async continuation.
 *
 * IMPORTANT: this does not coordinate independent Agent OS processes.
 */
export class VideoWorkLimiter {
  private active = 0;
  private readonly waiting: Array<(release: () => void) => void> = [];

  constructor(private readonly capacity: () => number) {}

  get activeCount() { return this.active; }
  get pendingCount() { return this.waiting.length; }

  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const configured = this.capacity();
      const limit = Number.isFinite(configured)
        ? Math.max(1, Math.floor(configured))
        : 1;

      if (this.active < limit && this.waiting.length === 0) {
        this.active += 1;
        resolve(this.makeRelease());
      } else {
        this.waiting.push(resolve);
      }
    });
  }

  private makeRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) {
        // Transfer the permit, keeping the active count unchanged.
        next(this.makeRelease());
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }
}

export async function withVideoWorkSlot<T>(
  limiter: VideoWorkLimiter,
  work: () => Promise<T>,
): Promise<T> {
  const release = await limiter.acquire();
  try {
    return await work();
  } finally {
    release();
  }
}
