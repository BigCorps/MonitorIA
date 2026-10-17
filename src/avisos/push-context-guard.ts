import type { PushContext } from "./push-types";

type Dependencies = {
  expected: () => string | null;
  read: (signal: AbortSignal) => Promise<PushContext>;
  invalidate: (expectedKey: string) => Promise<void>;
  valid?: (context: PushContext, signal: AbortSignal) => Promise<void>;
  pending?: () => void;
  timeoutMs?: number;
};
/** Shared by the React guard; stale reads/StrictMode effects cannot revoke a newer context. */
export class PushContextGuard {
  private disposed = false;
  private checking = false;
  private dirty = false;
  private cancel: (() => void) | null = null;
  constructor(private readonly deps: Dependencies) {}
  async verify() {
    if (this.disposed) return;
    const expected = this.deps.expected();
    if (!expected) return;
    if (this.checking) { this.dirty = true; return; }
    this.checking = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const current = () => !this.disposed && !this.dirty && this.deps.expected() === expected;
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        this.cancel = () => { controller.abort(); reject(new Error("push_context_cancelled")); };
        timer = setTimeout(this.cancel, this.deps.timeoutMs ?? 5000);
      });
      const verification = async () => {
        const fresh = await this.deps.read(controller.signal);
        if (current() && !controller.signal.aborted) {
          if (!fresh.registrationEnabled) this.deps.pending?.();
          else if (fresh.sessionKey !== expected) await this.deps.invalidate(expected);
          else await this.deps.valid?.(fresh, controller.signal);
        }
      };
      // Bound read AND restoration/confirmation, not merely the first GET.
      await Promise.race([verification(), cancelled]);
    } catch {
      if (current()) {
        // A failed read (including transient 401/403) proves no identity change
        // and cannot withdraw consent or destroy the native subscription.
        this.deps.pending?.();
      }
    } finally {
      if (timer) clearTimeout(timer);
      this.cancel = null;
      this.checking = false;
      const rerun = this.dirty || this.deps.expected() !== expected;
      this.dirty = false;
      if (rerun && !this.disposed) queueMicrotask(() => { void this.verify(); });
    }
  }
  dispose() {
    this.disposed = true;
    this.cancel?.();
  }
}

