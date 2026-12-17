import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { isCloudAssistedBackendActive } from "../src/cloud-assisted/activation.js";
import { createCloudAssistedGateway } from "../src/cloud-assisted/dual-route-gateway.js";
import {
  ensureIntent,
  lastIntent,
  modeForSystemKind,
  nextPollDelay,
  rememberRequest,
  storageKey,
  type KeyValueStorage,
} from "../src/onboarding/dual-route/persistence.js";
import { createEmptyCloudIntake } from "../src/onboarding/dual-route/intake.js";
import { resolveCloudTimeline } from "../src/onboarding/dual-route/timeline.js";

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const SITE = uuid(100);
const OTHER_SITE = uuid(200);

function memoryStorage(): KeyValueStorage & { dump(): string } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    dump: () => JSON.stringify([...map.entries()]),
  };
}

function counter(start = 500) {
  let n = start;
  return () => uuid(n++);
}

/* ——— Ativação: as duas flags, no ambiente autorizado ——— */

test("backend is active only with BOTH flags in an authorized environment", () => {
  const both = {
    MONITORIA_ONBOARDING_DUAL_ROUTE: "true",
    MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED: "true",
  };
  assert.equal(isCloudAssistedBackendActive({}), false);
  assert.equal(isCloudAssistedBackendActive({ MONITORIA_ONBOARDING_DUAL_ROUTE: "true" }), false);
  assert.equal(isCloudAssistedBackendActive({ MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED: "true" }), false);
  assert.equal(isCloudAssistedBackendActive({ ...both, VERCEL_ENV: "preview" }), true);
  assert.equal(isCloudAssistedBackendActive({ ...both, VERCEL_ENV: "development" }), true);
  assert.equal(isCloudAssistedBackendActive({ ...both, VERCEL_ENV: "production" }), false);
  assert.equal(
    isCloudAssistedBackendActive({ ...both, VERCEL_ENV: "production", MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED: "true" }),
    true,
  );
  assert.equal(isCloudAssistedBackendActive({ ...both, MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED: "1" }), false);
});

test("every cloud-assisted API handler fails closed before any external request", async (t) => {
  const routes = [
    ["/api/onboarding/cloud-assisted", ["GET", "PATCH", "POST"]],
    ["/api/admin/cloud-assisted", ["GET"]],
    ["/api/admin/cloud-assisted/[requestId]", ["POST"]],
    ["/api/admin/cloud-assisted/[requestId]/provisioner", ["GET", "POST"]],
    ["/api/internal/cloud-provisioner/claim", ["POST"]],
    ["/api/internal/cloud-provisioner/complete", ["POST"]],
  ] as const;
  const exportedMethods = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
  type Handler = (request: Request, context: { params: Promise<{ requestId: string }> }) => Response | Promise<Response>;
  const env = [
    "MONITORIA_ONBOARDING_DUAL_ROUTE", "MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED",
    "MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED", "VERCEL_ENV", "CRON_SECRET",
  ] as const;
  const previous = env.map(key => [key, process.env[key]] as const);
  const network = t.mock.method(globalThis, "fetch", async () => { throw Error("inactive routes must not use the network"); });
  const cronSecret = "local-cloud-assisted-cron-secret";
  const origin = "https://example.test";

  try {
    for (const key of env) delete process.env[key];
    const handlers = await Promise.all(routes.map(async ([path, expectedMethods]) => {
      const module = await import(new URL(`../app${path}/route.ts`, import.meta.url).href);
      const methods = Object.entries(module).filter(([name]) => exportedMethods.test(name));
      assert.deepEqual(methods.map(([name]) => name).sort(), expectedMethods, path);
      return { path: path.replace("[requestId]", SITE), methods };
    }));
    for (const scenario of ["both flags off", "one flag on", "production without approval"]) {
      if (scenario !== "both flags off") process.env.MONITORIA_ONBOARDING_DUAL_ROUTE = "true";
      if (scenario === "production without approval") {
        process.env.MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED = "true";
        process.env.VERCEL_ENV = "production";
      }
      for (const { path, methods } of handlers) for (const [method, exported] of methods) {
        assert.equal(typeof exported, "function", `${method} ${path}`);
        const response = await (exported as Handler)(new Request(origin + path, { method, headers: { origin } }),
          { params: Promise.resolve({ requestId: SITE }) });
        assert.equal(response.status, 404, `${scenario}: ${method} ${path}`);
        assert.deepEqual(await response.json(), { ok: false, error: "assisted_service_disabled" });
        assert.match(response.headers.get("cache-control") ?? "", /no-store/);
      }
    }

    // The cron has its own secret and reports a no-op rather than a route 404.
    process.env.CRON_SECRET = cronSecret;
    const cron = await import("../app/api/cron/cloud-assisted-email/route");
    const cronUrl = origin + "/api/cron/cloud-assisted-email";
    assert.equal((await cron.GET(new NextRequest(cronUrl))).status, 401);
    const skipped = await cron.GET(new NextRequest(cronUrl, { headers: { authorization: "Bearer " + cronSecret } }));
    assert.equal(skipped.status, 200);
    assert.deepEqual(await skipped.json(), { ok: true, skipped: "cloud_assisted_disabled" });
    assert.equal(network.mock.callCount(), 0);
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

/* ——— Idempotência e recuperação ——— */

test("idempotency key is stable per site and intent, and only UUIDs are stored", () => {
  const storage = memoryStorage();
  const next = counter();
  const first = ensureIntent(storage, SITE, "cloud_assisted", next);
  const again = ensureIntent(storage, SITE, "cloud_assisted", next);
  assert.equal(again.idempotencyKey, first.idempotencyKey);
  const vms = ensureIntent(storage, SITE, "vms_assisted", next);
  assert.notEqual(vms.idempotencyKey, first.idempotencyKey);
  const other = ensureIntent(storage, OTHER_SITE, "cloud_assisted", next);
  assert.notEqual(other.idempotencyKey, first.idempotencyKey);

  rememberRequest(storage, SITE, "cloud_assisted", uuid(3));
  const restored = lastIntent(storage, SITE);
  assert.deepEqual(restored, { mode: "cloud_assisted", idempotencyKey: first.idempotencyKey, requestId: uuid(3) });
  assert.equal(lastIntent(storage, OTHER_SITE)?.requestId, null);

  rememberRequest(storage, SITE, "cloud_assisted", "not-a-uuid");
  assert.equal(lastIntent(storage, SITE)?.requestId, uuid(3));
  const values = JSON.parse(storage.dump()) as [string, string][];
  for (const [, value] of values) {
    const strings = JSON.stringify(value).match(/[0-9a-f-]{36}|[a-z_]+/gi) ?? [];
    assert.ok(!/senha|password|notes|brand|model/i.test(value));
    assert.ok(strings.length > 0);
  }
});

test("corrupt or unavailable storage never breaks the flow", () => {
  const broken: KeyValueStorage = {
    getItem: () => "{not json",
    setItem: () => {
      throw new Error("quota");
    },
  };
  const intent = ensureIntent(broken, SITE, "cloud_assisted", counter());
  assert.match(intent.idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.equal(lastIntent(null, SITE), null);
  assert.equal(lastIntent(broken, "not-a-site"), null);
  const tampered = memoryStorage();
  tampered.setItem(storageKey(SITE), JSON.stringify({ v: 1, intents: { cloud_assisted: { idempotencyKey: "x" } }, lastMode: "cloud_assisted" }));
  assert.equal(lastIntent(tampered, SITE), null);
});

test("mode mapping mirrors the backend adapter", () => {
  assert.equal(modeForSystemKind("vms"), "vms_assisted");
  for (const kind of ["dvr_nvr", "app_camera", "cloud_recording", "direct_connection", "unknown"] as const) {
    assert.equal(modeForSystemKind(kind), "cloud_assisted");
  }
});

test("status reading waits at least 15 s and backs off on errors", () => {
  assert.equal(nextPollDelay(0, false), 15_000);
  assert.equal(nextPollDelay(1, false), 30_000);
  assert.equal(nextPollDelay(10, false), 120_000);
  assert.equal(nextPollDelay(0, true), 60_000);
  assert.ok(nextPollDelay(-5, false) >= 15_000);
});

/* ——— Gateway real: recibo, recuperação e local exato ——— */

function fakeApi(rows: () => unknown[]) {
  const posts: { headers: Headers; body: string }[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    if (init?.method === "POST") {
      posts.push({ headers: new Headers(init.headers), body: String(init.body) });
      return Response.json({ ok: true, receipt: { id: uuid(3), revision: 0 } });
    }
    return Response.json({ ok: true, requests: rows() });
  };
  return { fetcher, posts };
}

const row = (patch: Record<string, unknown> = {}) => ({
  id: uuid(3),
  siteId: SITE,
  state: "aguardando",
  updatedAt: "2026-11-15T10:00:00Z",
  firstImageAt: null,
  readiness: { ready: false, checkedAt: null },
  ...patch,
});

test("submit reuses the same key on retry and exposes the request id for recovery", async () => {
  const api = fakeApi(() => [row()]);
  const gateway = createCloudAssistedGateway({ siteId: SITE, idempotencyKey: uuid(300), enabled: true, fetcher: api.fetcher });
  const intake = { ...createEmptyCloudIntake(3), systemKind: "dvr_nvr" as const, notes: "fica no escritório" };
  assert.equal((await gateway.submit(intake)).kind, "registered");
  assert.equal((await gateway.submit(intake)).kind, "registered");
  assert.equal(api.posts.length, 2);
  assert.equal(api.posts[0].headers.get("Idempotency-Key"), uuid(300));
  assert.equal(api.posts[1].headers.get("Idempotency-Key"), uuid(300));
  assert.equal(api.posts[0].body, api.posts[1].body);
  assert.ok(!api.posts[0].body.includes("escritório"));
  assert.equal(gateway.getRequestId(), uuid(3));
});

test("after reload the stored request id is followed, including when it becomes incompatible", async () => {
  let state = "conectando";
  const api = fakeApi(() => [row({ state })]);
  const restored = createCloudAssistedGateway({
    siteId: SITE,
    idempotencyKey: uuid(300),
    requestId: uuid(3),
    enabled: true,
    fetcher: api.fetcher,
  });
  assert.equal((await restored.getStatus())?.state, "connecting");
  state = "incompativel";
  assert.equal((await restored.getStatus())?.state, "incompatible");
  assert.equal(api.posts.length, 0);
});

test("recovery without a stored id only ever picks the exact site", async () => {
  const api = fakeApi(() => [row({ id: uuid(9), siteId: OTHER_SITE, state: "pronto" })]);
  const gateway = createCloudAssistedGateway({ siteId: SITE, idempotencyKey: uuid(300), enabled: true, fetcher: api.fetcher });
  assert.equal(await gateway.getStatus(), null);
  assert.equal(gateway.getRequestId(), null);
});

test("disconnection after ready regresses the timeline and locks the trial choice again", async () => {
  let current = row({ state: "pronto", firstImageAt: "2026-11-15T10:05:00Z", readiness: { ready: true, checkedAt: null } });
  const api = fakeApi(() => [current]);
  const gateway = createCloudAssistedGateway({ siteId: SITE, idempotencyKey: uuid(300), requestId: uuid(3), enabled: true, fetcher: api.fetcher });
  const ready = await gateway.getStatus();
  assert.equal(ready?.state, "ready");
  assert.equal(resolveCloudTimeline(ready, true).canChooseTrial, true);
  // A API rebaixa "pronto" para "validando" quando a prontidão viva falha.
  current = row({ state: "validando", firstImageAt: "2026-11-15T10:05:00Z" });
  const lost = await gateway.getStatus();
  assert.equal(lost?.state, "first_image");
  assert.equal(resolveCloudTimeline(lost, true).canChooseTrial, false);
  current = row({ state: "pronto", firstImageAt: "2026-11-15T10:05:00Z", readiness: { ready: true, checkedAt: null } });
  assert.equal((await gateway.getStatus())?.state, "ready");
});

test("zero images never becomes first_image and errors never invent a state", async () => {
  const api = fakeApi(() => [row({ state: "validando", firstImageAt: null })]);
  const gateway = createCloudAssistedGateway({ siteId: SITE, idempotencyKey: uuid(300), requestId: uuid(3), enabled: true, fetcher: api.fetcher });
  assert.equal((await gateway.getStatus())?.state, "connecting");
  const failing = createCloudAssistedGateway({
    siteId: SITE,
    idempotencyKey: uuid(300),
    enabled: true,
    fetcher: async () => new Response("{}", { status: 503 }),
  });
  assert.equal(await failing.getStatus(), null);
  assert.equal((await failing.submit({ ...createEmptyCloudIntake(1), systemKind: "unknown" })).kind, "rejected");
});

/* ——— Regressão de fonte: interface integrada ——— */

const assistant = readFileSync("app/dashboard/onboarding-dual-route/cloud-assistant.tsx", "utf8");
const firstRunSetup = readFileSync("app/dashboard/first-run-setup.tsx", "utf8");
const persistence = readFileSync("src/onboarding/dual-route/persistence.ts", "utf8");

test("CloudAssistant uses the real gateway and keeps WhatsApp as fallback", () => {
  assert.match(assistant, /createCloudAssistedGateway\(\{\s*siteId,\s*idempotencyKey: intent\.idempotencyKey,\s*requestId: intent\.requestId \?\? undefined,\s*enabled: backendEnabled,/);
  assert.match(assistant, /createConversationHandoffGateway\(\{ whatsappNumber, siteName \}\)/);
  assert.match(assistant, /if \(!backendEnabled \|\| !canRequest\) \{\s*await openHandoff\(null\);/);
  assert.match(assistant, /validateCloudIntake\(intake\)/);
  assert.match(assistant, /document\.visibilityState !== "visible"/);
  assert.match(assistant, /nextPollDelay\(/);
});

test("the authenticated site id and server flags reach the assistant", () => {
  assert.match(firstRunSetup, /siteId=\{site\.id\}/);
  assert.match(firstRunSetup, /backendEnabled=\{cloudBackendEnabled\}/);
  assert.match(firstRunSetup, /isCloudAssistedBackendActive\(\)/);
  assert.match(firstRunSetup, /\["owner", "admin"\]\.includes\(organization\.role\)/);
  assert.match(firstRunSetup, /\.eq\("organization_id", organization\.id\)\s*\.eq\("site_id", site\.id\)/);
});

test("an active assisted request hides the local camera search, not the local route", () => {
  assert.match(firstRunSetup, /phase === "discover" && !assistedTracking/);
  assert.match(firstRunSetup, /<DiscoveryPanel/);
  assert.match(firstRunSetup, /<InstallerPlatformActions \/>/);
  assert.match(firstRunSetup, /<SitePairingCode \/>/);
});

test("the integration never starts the trial clock or touches billing", () => {
  for (const source of [assistant, persistence, readFileSync("src/cloud-assisted/dual-route-gateway.ts", "utf8")]) {
    assert.doesNotMatch(source, /trial\/start|start_trial|startTrial|choose_standard|commercial-choice\/actions|billing|checkout/i);
  }
  assert.match(readFileSync("app/dashboard/onboarding-dual-route/cloud-status-timeline.tsx", "utf8"), /timeline\.canChooseTrial && statusFresh \?/);
});

test("browser storage keeps only identifiers, never intake answers", () => {
  assert.doesNotMatch(persistence, /notes|brand|model|appName|providerName/);
  assert.match(persistence, /SOMENTE UUIDs/);
});
