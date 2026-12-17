import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { register } from "node:module";
import type { PdvMonitoringSale } from "../src/pdv-legal/monitoring-sales";

register(new URL("./support/server-only-conditions.mjs", import.meta.url));
const { loadPdvSaleVisualEvidence, pdvSaleFrameHref } = await import("../src/pdv-legal/sale-visual-evidence");

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");

test("receipt-led PDV media is independent from temporary AI lookups", async (t) => {
  const organizationId = id(1), cameraId = id(2), zoneId = id(3), clipId = id(4), otherClipId = id(5);
  const received = Date.now() - 60_000;
  const at = (offset: number) => new Date(received + offset).toISOString();
  const sale: PdvMonitoringSale = {
    key: `${organizationId}:1:POS1:1234`, cameraId, cameraName: "Fixture",
    zoneId, branchCode: "1", terminalId: "POS1", receivedAt: at(0), openedAt: at(-20_000),
    registeredUnits: 2, cancelledUnits: 0, totalAmount: 20, hasItemCancellation: false, hasPaymentRecord: true,
  };
  const clip = {
    id: clipId, local_module_id: null, branch_code: "1", terminal_id: "POS1", sale_id: "1234",
    camera_id: cameraId, zone_id: zoneId, agent_id: id(6), status: "ready",
    content_sha256: "a".repeat(64), preview_sha256: "b".repeat(64), part_index: 0, part_count: 1,
    visual_submitted: false, requested_start_at: at(-30_000), requested_end_at: at(30_000),
    analysis_state: "analyzed", analysis_summary: "Descrição preservada", analysis_movements: ["Produto observado"],
    analysis_probable_items: 2, expires_at: at(80_000),
  };
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
    SUPABASE_SERVICE_ROLE_KEY: "local-receipt-evidence-test",
    PDV_TEMPORAL_API_ENABLED: "true", PDV_LEGAL_MONITORING_ENABLED: "true", PDV_SALE_CLIPS_ENABLED: "true",
  };
  const previous = Object.keys(env).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  const tables: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, env.NEXT_PUBLIC_SUPABASE_URL);
    assert.equal(request.method, "GET");
    assert.equal(url.searchParams.get("organization_id"), "eq." + organizationId);
    const table = url.pathname.split("/").at(-1)!;
    tables.push(table);
    if (table === "pdv_temporal_gates") return Response.json([{ enabled: true }]);
    if (table === "pdv_sale_clips") {
      assert.equal(url.searchParams.get("camera_id"), `in.(${cameraId})`);
      assert.equal(url.searchParams.get("sale_id"), "in.(1234)");
      return Response.json([clip, { ...clip, id: otherClipId, terminal_id: "POS2", analysis_summary: "Outro caixa" }]);
    }
    if (table === "pdv_local_inference_workers") return Response.json([]);
    if (table === "pdv_temporal_sessions") {
      assert.ok(tables.includes("pdv_sale_clips"), "load the exact receipt media before attempting the AI lookup");
      assert.equal(url.searchParams.get("session_id"), `in.(${clipId},${otherClipId})`);
      return Response.json({ message: "synthetic transient lookup error" }, { status: 400 });
    }
    assert.fail("unexpected lookup: " + table);
  });
  try {
    const evidence = (await loadPdvSaleVisualEvidence({ organizationId, sales: [sale] })).get(sale.key);
    assert.ok(evidence?.image);
    assert.equal(pdvSaleFrameHref(evidence.image), `/api/pdv/sale-clips/${clipId}/frame`);
    assert.deepEqual(evidence.videos.map(video => video.saleClipId), [clipId]);
    assert.equal(evidence.videoStatus, "ready");
    assert.equal(evidence.description, clip.analysis_summary);
    assert.deepEqual(evidence.movements, clip.analysis_movements);
    assert.ok(tables.includes("pdv_temporal_sessions"));
    assert.ok(!tables.includes("clip_generation_requests"));

    tables.length = 0;
    const summary = (await loadPdvSaleVisualEvidence({ organizationId, sales: [sale], summaryOnly: true })).get(sale.key);
    assert.deepEqual(summary?.videos, evidence.videos);
    assert.ok(!tables.includes("pdv_temporal_sessions"), "the ready fiscal video does not require an AI session in summaries");
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const list = await readFile(new URL("../app/dashboard/events/event-list.tsx", import.meta.url), "utf8");
  const card = list.split("function SaleCard(")[1]?.split("export function EventList(")[0];
  assert.ok(card);
  assert.match(card, /saleCustomerPresentation\(sale,visual\)/);
  assert.match(card, /<p>\{presentation\.summary\}<\/p>/);
  assert.match(card, /<PdvSaleThumbnail src=\{visual\?\.image\?pdvSaleFrameHref\(visual\.image\):null\}/);
  assert.match(card, /videoReady=\{visual\?\.videoStatus==="ready"\}/);
});
