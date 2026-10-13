import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { boundedVipPilotWindow, vipPilotAnchorNow } from "../src/assistant/vip-pilot-window";

const captureStartedAt = "2026-10-13T14:08:41.106Z";
const captureEndsAt = "2026-10-13T15:08:41.106Z";
const now = new Date("2026-10-13T16:05:00Z");

test("pergunta do VIP sem período usa todos os 60 minutos da captura, mesmo após o fim", () => {
  assert.deepEqual(boundedVipPilotWindow({ captureStartedAt, captureEndsAt, now, requested: null }), {
    fromIso: captureStartedAt, toIso: captureEndsAt, wasClamped: false,
  });
});

test("últimos 90 minutos são ancorados no fim do piloto e limitados à captura", () => {
  const anchor = vipPilotAnchorNow(captureEndsAt, now);
  assert.equal(anchor.toISOString(), captureEndsAt);
  const requested = { fromIso: new Date(anchor.getTime() - 90 * 60000).toISOString(), toIso: anchor.toISOString() };
  assert.deepEqual(boundedVipPilotWindow({ captureStartedAt, captureEndsAt, now, requested }), {
    fromIso: captureStartedAt, toIso: captureEndsAt, wasClamped: true,
  });
});

test("períodos após encerramento ou inválidos não geram falso zero", () => {
  assert.throws(() => boundedVipPilotWindow({ captureStartedAt, captureEndsAt, now,
    requested: { fromIso: "2026-10-13T15:40:00Z", toIso: "2026-10-13T16:00:00Z" } }),
    /vip_pilot_requested_window_outside_capture/);
  assert.throws(() => boundedVipPilotWindow({ captureStartedAt, captureEndsAt, now,
    requested: { fromIso: "2026-10-13T15:08:41.106Z", toIso: "2026-10-13T15:08:41.106Z" } }),
    /vip_pilot_requested_window_invalid/);
});

test("conversa VIP é autorizada e limitada no servidor, não pelo cliente", async () => {
  const [ui, route, model] = await Promise.all([
    readFile(new URL("../app/vip/onboarding/vip-assistant-panel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/assistant/query/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/assistant/openai.ts", import.meta.url), "utf8"),
  ]);
  assert.match(ui, /scope: "vip_pilot"/);
  assert.match(ui, /durante todo o piloto/);
  assert.doesNotMatch(ui, /Resuma o que aconteceu nos últimos 30 minutos/);
  assert.match(route, /\.eq\("vip_project_id", vipProject\.id\)/);
  // Regression: `capture` is not a valid trial_run_status enum member on Supabase.
  // It previously produced PostgREST SQLSTATE 22P02 even for exploration trials.
  assert.match(route, /\.in\("status", \["running", "capture_completed", "exploration"\]\)/);
  assert.doesNotMatch(route, /\.in\("status", \["capture", "exploration"\]\)/);
  assert.match(route, /\.eq\("organization_id", organization\.id\)\.eq\("vip_project_id", vipProject\.id\)/);
  assert.match(route, /\.eq\("trial_mode", "sales_assisted"\)/);
  assert.match(route, /\.eq\("trial_run_id", vipPilot\.id\)/);
  assert.match(route, /boundedVipPilotWindow/);
  assert.match(route, /verifiedPilotEventCount/);
  assert.match(model, /responses\.parse/);
  assert.match(model, /monitoria_vip_grounded_answer/);
  assert.match(model, /authorizedEvidenceIds|allowedEvidenceIds/);
  assert.match(model, /store: false/);
});
