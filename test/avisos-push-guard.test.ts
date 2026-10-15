import test from "node:test";
import assert from "node:assert/strict";
import { PushContextGuard } from "../src/avisos/push-context-guard";
import type { PushContext } from "../src/avisos/push-types";
const context = (sessionKey: string): PushContext => ({ ok: true, status: "ready", origin: "https://monitoria.cam", appId: "synthetic", registrationEnabled: true, deliveryEnabled: false, sessionKey });
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
test("stale A response/exception cannot revoke B; dirty events recheck latest identity", async () => {
  for (const fail of [false, true]) {
    let expected: string | null = "A", revoked = 0, reads = 0;
    let resolve!: (value: PushContext) => void, reject!: (error: Error) => void;
    const first = new Promise<PushContext>((yes, no) => { resolve = yes; reject = no; });
    const guard = new PushContextGuard({
      expected: () => expected,
      read: async () => { reads++; return reads === 1 ? first : context("B"); },
      revoke: async () => { revoked++; expected = null; },
    });
    const pending = guard.verify();
    expected = "B"; await guard.verify(); // Mark dirty, do not lose the second event.
    if (fail) reject(Error("synthetic-old-error")); else resolve(context("old-A"));
    await pending; await tick();
    assert.equal(revoked, 0); assert.equal(reads, 2);
    guard.dispose();
  }
});
test("StrictMode dispose cancels old effect; late result cannot revoke current session", async () => {
  let revoked = 0, resolve!: (value: PushContext) => void;
  const read = new Promise<PushContext>(yes => { resolve = yes; });
  const guard = new PushContextGuard({ expected: () => "B", read: () => read, revoke: async () => { revoked++; } });
  const pending = guard.verify();
  guard.dispose(); await pending;
  resolve(context("A")); await tick();
  assert.equal(revoked, 0);
});
test("hung GET is bounded and aborts; later auth events are not permanently ignored", async () => {
  let expected: string | null = "A", revoked = 0, reads = 0, aborted = false;
  const guard = new PushContextGuard({
    expected: () => expected, timeoutMs: 10,
    read: async signal => { reads++; signal.addEventListener("abort", () => { aborted = true; }); return reads === 1 ? new Promise<PushContext>(() => {}) : context("B"); },
    revoke: async () => { revoked++; expected = null; },
  });
  await guard.verify();
  assert.equal(aborted, true); assert.equal(revoked, 1);
  expected = "B"; await guard.verify(); assert.equal(reads, 2); assert.equal(revoked, 1);
  guard.dispose();
});
test("valid context performs no revocation and missing consent performs no read", async () => {
  let expected: string | null = null, reads = 0, revoked = 0;
  const guard = new PushContextGuard({ expected: () => expected, read: async () => { reads++; return context("A"); }, revoke: async () => { revoked++; } });
  await guard.verify(); assert.equal(reads, 0);
  expected = "A"; await guard.verify(); assert.equal(reads, 1); assert.equal(revoked, 0);
  guard.dispose();
});

test("reconsent with the same key ignores the old error when a newer event is queued", async () => {
  let reads = 0, revoked = 0, reject!: (error: Error) => void;
  const first = new Promise<PushContext>((_yes, no) => { reject = no; });
  const guard = new PushContextGuard({
    expected: () => "same-actor-key", read: async () => ++reads === 1 ? first : context("same-actor-key"),
    revoke: async () => { revoked++; },
  });
  const pending = guard.verify();
  await guard.verify();
  reject(Error("old-request-before-reconsent"));
  await pending; await tick();
  assert.equal(reads, 2); assert.equal(revoked, 0);
  guard.dispose();
});

test("logout proceeds after successful cleanup, cleanup error or hung SDK", async () => {
  const { finishPushSignout } = await import("../src/avisos/push-signout");
  for (const mode of ["success", "error", "hung"]) {
    const calls: string[] = [];
    await finishPushSignout(async () => {
      calls.push("cleanup");
      if (mode === "error") throw Error("synthetic");
      if (mode === "hung") await new Promise<void>(() => {});
    }, () => { calls.push("submit"); }, 10);
    assert.deepEqual(calls, ["cleanup", "submit"]);
  }
});
