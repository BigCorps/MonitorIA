import assert from "node:assert/strict";
import { test } from "node:test";
import { createSupportSession, supportOptions, loadSupportEmbed, SUPPORT_SCRIPT, type SupportEmbed } from "../src/components/support/support-embed";

function fixture() {
  const calls: string[] = [];
  const api: SupportEmbed = { mount: options => { calls.push(JSON.stringify(options)); return true; }, open: () => { calls.push("open"); }, close: () => { calls.push("close"); }, destroy: () => { calls.push("destroy"); } };
  return { api, calls };
}

test("Standard/VIP use canonical presentation, including VIP host on shared help", () => {
  assert.deepEqual(supportOptions("/", "monitoria.cam"), { product: "monitoria", variant: "standard", mode: "floating", color: "#58E2C7" });
  assert.deepEqual(supportOptions("/", "vip.monitoria.cam"), { product: "monitoria", variant: "vip", mode: "floating", color: "#D4AF37" });
  assert.equal(supportOptions("/vip/landing", "preview.vercel.app")?.variant, "vip");
  assert.equal(supportOptions("/dashboard/support", "vip.monitoria.cam")?.variant, "vip");
  assert.equal(supportOptions("/dashboard/support", "vip.monitoria.cam")?.mode, "manual");
  assert.equal(supportOptions("/dashboard/support", "monitoria.cam")?.variant, "standard");
  assert.equal(supportOptions("/", "vip.monitoria.cam.evil.invalid")?.variant, "standard");
  for (const pathname of ["/dashboard", "/dashboard/cameras", "/dashboard/search", "/onboarding"])
    assert.equal(supportOptions(pathname, "monitoria.cam")?.variant, "standard");
  for (const pathname of ["/vip/dashboard", "/login"])
    assert.equal(supportOptions(pathname, "vip.monitoria.cam"), null);
  assert.equal(supportOptions("/dashboard/plans", "monitoria.cam")?.mode, "floating");
});

test("Protect landing and onboarding use the shared floating support", () => {
  for (const pathname of ["/protect", "/protect/start", "/protect/central", "/dashboard/protect"]) {
    assert.deepEqual(supportOptions(pathname, "monitoria.cam"), { product: "monitoria", variant: "standard", mode: "floating", color: "#58E2C7" });
  }
  assert.equal(supportOptions("/protect", "vip.monitoria.cam")?.mode, "floating");
  for (const next of ["/protect/start", "/protect/central", "/dashboard/protect"])
    assert.equal(supportOptions("/login", "monitoria.cam", "?next=" + encodeURIComponent(next))?.mode, "floating");
  assert.equal(supportOptions("/login", "monitoria.cam", "?next=%2Fdashboard"), null);
  for (const pathname of ["/protection", "/api/protect/installation/pair", "/login"])
    assert.equal(supportOptions(pathname, "monitoria.cam"), null);
});

test("close/reopen keeps one mount and the same iframe session", async () => {
  const { api, calls } = fixture(); let loads = 0;
  const session = createSupportSession(async () => { loads++; return api; });
  const options = supportOptions("/", "monitoria.cam")!;
  await session.open(options); api.close(); await session.open(options);
  assert.equal(loads, 1);
  assert.deepEqual(calls, [JSON.stringify(options), "open", "close", "open"]);
  session.dispose(); assert.equal(calls.at(-1), "destroy");
});

test("double click during load mounts and opens exactly once", async () => {
  const { api, calls } = fixture(); let finish!: (api: SupportEmbed) => void;
  const session = createSupportSession(() => new Promise(resolve => { finish = resolve; }));
  const first = session.open(supportOptions("/", "monitoria.cam")!);
  const second = session.open(supportOptions("/", "monitoria.cam")!);
  assert.equal(first, second); finish(api); await first;
  assert.equal(calls.filter(x => x === "open").length, 1);
  assert.equal(calls.length, 2);
});

test("navigation during loading cannot mount the widget on a private page", async () => {
  const { api, calls } = fixture(); let finish!: (api: SupportEmbed) => void;
  const session = createSupportSession(() => new Promise(resolve => { finish = resolve; }));
  const pending = session.open(supportOptions("/", "monitoria.cam")!);
  session.dispose(); finish(api); await pending;
  await session.open(supportOptions("/", "monitoria.cam")!);
  assert.deepEqual(calls, []);
});

test("a rejected mount remains a visible failure and can retry", async () => {
  const { api, calls } = fixture(); let accepted = false;
  api.mount = () => accepted;
  const session = createSupportSession(async () => api), options = supportOptions("/dashboard/support", "vip.monitoria.cam")!;
  await assert.rejects(session.open(options), /mount_failed/);
  assert.deepEqual(calls, []);
  accepted = true; await session.open(options);
  assert.deepEqual(calls, ["open"]);
});

test("one script request for concurrent clicks; failed network can retry", async () => {
  class Script extends EventTarget { src = ""; id = ""; async = false; referrerPolicy = ""; removed = false; remove() { this.removed = true; } }
  const scripts: Script[] = [], win: { BigCorpsSupportEmbed?: SupportEmbed } = {};
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window"), originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "window", { configurable: true, value: win });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => scripts.find(s => !s.removed) ?? null, createElement: () => new Script(), head: { appendChild: (script: Script) => scripts.push(script) } } });
  try {
    const first = loadSupportEmbed(), second = loadSupportEmbed();
    assert.equal(first, second); assert.equal(scripts.length, 1); assert.equal(scripts[0].src, SUPPORT_SCRIPT); assert.equal(scripts[0].referrerPolicy, "strict-origin");
    scripts[0].dispatchEvent(new Event("error"));
    await assert.rejects(first, /unavailable/); assert.equal(scripts[0].removed, true);
    const next = loadSupportEmbed(); assert.equal(scripts.length, 2);
    const { api } = fixture(); win.BigCorpsSupportEmbed = api;
    scripts[1].dispatchEvent(new Event("load")); assert.equal(await next, api);
    assert.equal(await loadSupportEmbed(), api); assert.equal(scripts.length, 2);
  } finally {
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow); else Reflect.deleteProperty(globalThis, "window");
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument); else Reflect.deleteProperty(globalThis, "document");
  }
});
