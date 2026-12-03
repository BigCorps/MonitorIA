import assert from "node:assert/strict";
import test from "node:test";
import { comparePdvSaleItems, pdvVisualEstimateDiffersFromFiscal } from "../src/pdv-legal/sale-visual-comparison";
import { filterRecentPdvSales } from "../src/pdv-legal/sales-review-filter";
import {
  decodePdvSalesCursor, encodePdvSalesCursor, isPdvDifferenceCandidate, loadPdvMonitoringSales,
  pdvDifferencePage, PDV_DIFFERENCE_PAGE_SIZE, type PdvSalesCursor,
} from "../src/pdv-legal/monitoring-sales";
import { pushText } from "../src/avisos/transports";
import { pdvSaleReceiptHref } from "../src/avisos/pdv-receipt";
import { AvisoRuleInput, getAvisoKind } from "../src/avisos/rule-catalog";
import { AVISO_LABELS } from "../src/avisos/gateway-notification-contract";

const ready = { limited: true, videoReady: true, cancelledUnits: 0 };

test("Dreams 21/11 01h43: 4 possible products vs 1 fiscal unit is a possible inconsistency even when partial", () => {
  const result = comparePdvSaleItems({ ...ready, registeredUnits: 1, possibleItems: 4, hasPaymentRecord: true });
  assert.equal(result.status, "possible_difference");
  assert.equal(result.title, "Possível inconsistência — revisar vídeo");
  assert.equal(result.summary, "Caixa: 1 unidade registrada. IA: até 4 possíveis produtos observados. A estimativa visual é parcial e não comprova diferença.");
  assert.equal(result.partialEvidence, true);
  assert.equal(result.recommendVideo, true);
  assert.doesNotMatch(result.title + result.summary, /fraude|furto|irregularidade/i);
  assert.equal(filterRecentPdvSales([{ key: "s" }], new Map([["s", { status: "analyzed", videoStatus: "ready", comparison: result }]]), "difference").length, 1);
});

test("positive unequal estimates create a possible inconsistency; equal estimates do not", () => {
  for (const limited of [true, false]) {
    const fewer = comparePdvSaleItems({ ...ready, limited, registeredUnits: 5, possibleItems: 2 });
    assert.equal(fewer.status, "possible_difference");
    assert.equal(fewer.recommendVideo, true);
    assert.match(fewer.summary,/pode não ter visto todos os itens/);
    const equal = comparePdvSaleItems({ ...ready, limited, registeredUnits: 3, possibleItems: 3 });
    assert.notEqual(equal.status, "possible_difference");
  }
  assert.equal(comparePdvSaleItems({ ...ready, limited: false, registeredUnits: 3, possibleItems: 3 }).status, "no_clear_difference");
});

test("missing video, reversal, missing payment, incomplete data and cancellations are respected", () => {
  const base = { ...ready, registeredUnits: 1, possibleItems: 4 };
  assert.equal(comparePdvSaleItems({ ...base, videoReady: false }).status, "inconclusive");
  assert.equal(comparePdvSaleItems({ ...base, isReversed: true }).status, "inconclusive");
  assert.equal(comparePdvSaleItems({ ...base, hasPaymentRecord: false }).status, "inconclusive");
  assert.equal(comparePdvSaleItems({ ...base, possibleItems: null }).status, "inconclusive");
  assert.equal(comparePdvSaleItems({ ...base, registeredUnits: 1.5 }).status, "inconclusive");
  assert.equal(comparePdvSaleItems({ ...base, cancelledUnits: Number.NaN }).status, "inconclusive");
  // Cancelled products are context, not a suppression threshold.
  assert.equal(comparePdvSaleItems({ ...base, possibleItems: 3, cancelledUnits: 2, hasItemCancellation: true }).status, "possible_difference");
  const exactCase=comparePdvSaleItems({...base,possibleItems:2,cancelledUnits:1,hasItemCancellation:true});
  assert.equal(exactCase.status,"possible_difference");
  assert.match(exactCase.summary,/confira se o produto foi devolvido/);
  assert.equal(comparePdvSaleItems({...base,possibleItems:0}).status,"inconclusive");
  const exceeds = comparePdvSaleItems({ ...base, possibleItems: 4, cancelledUnits: 2, hasItemCancellation: true });
  assert.equal(exceeds.status, "possible_difference");
  assert.match(exceeds.summary, /item cancelado/);
  assert.equal(pdvVisualEstimateDiffersFromFiscal({ possibleItems: 0, registeredUnits: 0, cancelledUnits: 0 }), false);
  assert.equal(pdvVisualEstimateDiffersFromFiscal({ possibleItems: 101, registeredUnits: 1, cancelledUnits: 0 }), false);
});

test("server candidate needs one ready unexpired single-part clip of the same camera and zone", () => {
  const now = Date.parse("2026-11-21T05:00:00Z");
  const binding = { cameraId: "cam-a", zoneId: "zone-a" };
  const clip = { camera_id: "cam-a", zone_id: "zone-a", part_count: 1, status: "ready", analysis_probable_items: 4, expires_at: "2026-11-22T00:00:00Z" };
  const row = { registered_units: "1.000", cancelled_units: "0.000", has_item_cancellation: false, is_reversed: false, has_payment_record: true, pdv_sale_clips: [clip] };
  assert.equal(isPdvDifferenceCandidate(row, binding, now), true);
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [clip, { ...clip }] }, binding, now), false, "video in parts");
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [{ ...clip, part_count: 2 }] }, binding, now), false);
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [{ ...clip, camera_id: "cam-b" }] }, binding, now), false, "other terminal camera");
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [{ ...clip, zone_id: "zone-b" }] }, binding, now), false, "shared camera, other zone");
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [{ ...clip, expires_at: "2026-11-21T04:00:00Z" }] }, binding, now), false);
  assert.equal(isPdvDifferenceCandidate({ ...row, pdv_sale_clips: [] }, binding, now), false, "missing video");
  assert.equal(isPdvDifferenceCandidate({ ...row, is_reversed: true }, binding, now), false);
  assert.equal(isPdvDifferenceCandidate({ ...row, registered_units: "5" , pdv_sale_clips: [{ ...clip, analysis_probable_items: 2 }] }, binding, now), true);
  assert.equal(isPdvDifferenceCandidate({...row,cancelled_units:"1",has_item_cancellation:true,pdv_sale_clips:[{...clip,analysis_probable_items:2,analysis_counter_visible_items:2}]},binding,now),true);
});

test("keyset cursor is opaque, validated and resumes after budget truncation without skipping", () => {
  const cursor: PdvSalesCursor = { receivedAt: "2026-11-21T04:43:19.000Z", key: "org:37766:FC77706E2048:1611213617" };
  assert.deepEqual(decodePdvSalesCursor(encodePdvSalesCursor(cursor)), cursor);
  for (const bad of ["", "not base64!", "x".repeat(1000), Buffer.from("[1,2]").toString("base64url")])
    assert.equal(decodePdvSalesCursor(bad), null);
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 12, minute)).toISOString();
  const a = [50, 40, 30].map(m => ({ receivedAt: at(m), key: "a" + m }));
  const b = [45, 20].map(m => ({ receivedAt: at(m), key: "b" + m }));
  // Terminal B stopped scanning at minute 35: older results must wait for the next page.
  const page = pdvDifferencePage([{ sales: a, floor: null }, { sales: b, floor: { receivedAt: at(35), key: "b35" } }], 10);
  assert.deepEqual(page.sales.map(s => s.key), ["a50", "b45", "a40"]);
  assert.deepEqual(page.nextCursor, { receivedAt: at(35), key: "b35" });
  const full = pdvDifferencePage([{ sales: a, floor: null }, { sales: b, floor: null }], 2);
  assert.deepEqual(full.sales.map(s => s.key), ["a50", "b45"]);
  assert.deepEqual(full.nextCursor, { receivedAt: at(45), key: "b45" });
});

const org = "00000000-0000-4000-8000-000000000001";
const otherOrg = "00000000-0000-4000-8000-000000000099";
const camera = "00000000-0000-4000-8000-000000000030";
const branch = "37766";
const left = "8CFE728B0857", right = "FC77706E2048";
const zones = { [left]: "00000000-0000-4000-8000-000000000040", [right]: "00000000-0000-4000-8000-000000000041" } as Record<string, string>;

test("Possível inconsistência searches the whole authorized range (>60 sales), per terminal, with pagination and tenant isolation", async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    NEXT_PUBLIC_SUPABASE_URL: "https://synthetic.example",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic",
    PDV_LEGAL_MONITORING_ENABLED: "true",
    PDV_SALE_CLIPS_ENABLED: "true",
    PDV_LEGAL_PILOT_ORGANIZATION_ID: "",
    PDV_LEGAL_VERIFIED_TERMINALS_JSON: JSON.stringify([{ organizationId: org, branchId: branch, terminalIds: [left, right] }]),
  };
  t.after(() => { process.env = previous; });
  const start = Date.parse("2026-11-01T03:00:00Z");
  type Row = Record<string, unknown> & { pdv_sale_clips: Record<string, unknown>[] };
  const rows: Row[] = [];
  const expected = new Set<string>();
  // 300 sales over 20 days on two terminals sharing one camera; positive
  // unequal counts are candidates in either direction. Oldest candidates are far
  // outside the most recent 60 sales.
  for (let i = 0; i < 300; i++) {
    const terminal = i % 2 ? right : left;
    const units = 1 + (i % 3);
    const seen = i % 7 === 0 ? units + 2 : i % 5 === 0 ? units - 1 : units;
    const saleId = "s" + String(i).padStart(4, "0");
    rows.push({
      organization_id: org, branch_code: branch, terminal_id: terminal, sale_id: saleId,
      opened_at: new Date(start + i * 96 * 60_000 - 60_000).toISOString(),
      received_at: new Date(start + i * 96 * 60_000).toISOString(),
      registered_units: units, cancelled_units: 0, total_amount: 2.99,
      has_item_cancellation: false, has_payment_record: true, is_reversed: false,
      pdv_sale_clips: seen > 0 ? [{ camera_id: camera, zone_id: zones[terminal], part_count: 1, status: "ready",
        analysis_probable_items: seen, expires_at: "2099-01-01T00:00:00Z" }] : [],
    });
    if (seen > 0 && seen !== units) expected.add([org, branch, terminal, saleId].join(":"));
  }
  // A clearly "inconsistent" sale of another organization must never leak.
  rows.push({ ...rows[0]!, organization_id: otherOrg, sale_id: "foreign", registered_units: 1,
    pdv_sale_clips: [{ ...rows[0]!.pdv_sale_clips[0]!, analysis_probable_items: 9 }] });
  const tables: Record<string, unknown> = {
    pdv_customer_visibility_floors: [],
    pdv_legal_read_budgets: [{ enabled: true }],
    pdv_legal_sync_checkpoints: [{ branch_code: branch, status: "enabled" }],
    pdv_legal_camera_bindings: [left, right].map(terminal_id => ({ organization_id: org, branch_code: branch, terminal_id,
      camera_id: camera, status: "draft", zone_id: zones[terminal_id] })),
    cameras: [{ id: camera, name: "Câmera PDV", pairing_status: "paired" }],
    camera_entitlements: [{ camera_id: camera, monitoring_allowed: true }],
    camera_zones: [],
  };
  let saleQueries = 0;
  t.mock.method(globalThis, "fetch", async (request: string | URL) => {
    const url = new URL(request);
    const table = url.pathname.split("/").at(-1)!;
    if (table === "pdv_legal_connections") return Response.json([{ organization_id: org, status: "paused" }]);
    if (table !== "pdv_legal_sale_records") { assert.ok(table in tables, table); return Response.json(tables[table]); }
    saleQueries++;
    const q = url.searchParams;
    assert.equal(q.get("organization_id"), "eq." + org);
    assert.ok(q.get("select")?.includes("pdv_sale_clips!inner("), "embedded clip join");
    assert.equal(q.get("pdv_sale_clips.camera_id"), "eq." + camera);
    assert.equal(q.get("pdv_sale_clips.part_count"), null);
    assert.equal(q.get("pdv_sale_clips.status"), "eq.ready");
    assert.equal(q.get("is_reversed"), "eq.false");
    const limit = Number(q.get("limit"));
    // 200-row batches; a same-millisecond tie bucket is bounded at 1000 (+1 to detect overflow).
    assert.ok(limit > 0 && (limit <= 200 || limit === 1001), "bounded scan");
    const received = q.getAll("received_at");
    const pass = (value: string, cond: string) => {
      const [op, ...rest] = cond.split("."); const ref = Date.parse(rest.join("."));
      const v = Date.parse(value);
      return op === "gte" ? v >= ref : op === "lte" ? v <= ref : op === "lt" ? v < ref : op === "gt" ? v > ref : true;
    };
    const zone = q.get("pdv_sale_clips.zone_id")!.slice(3);
    const data = rows.filter(r => "eq." + r.organization_id === q.get("organization_id") &&
      "eq." + r.branch_code === q.get("branch_code") && "eq." + r.terminal_id === q.get("terminal_id") &&
      received.every(c => pass(String(r.received_at), c)))
      .map((r): Row => ({ ...r, pdv_sale_clips: r.pdv_sale_clips.filter(c => c.zone_id === zone && c.status==="ready") }))
      .filter(r => r.pdv_sale_clips.length > 0)
      .sort((a, b) => Date.parse(String(b.received_at)) - Date.parse(String(a.received_at)) || String(b.sale_id).localeCompare(String(a.sale_id)))
      .slice(0, limit);
    return Response.json(data);
  });
  const found: string[] = [];
  let cursor: PdvSalesCursor | null = null;
  let pages = 0;
  do {
    const result = await loadPdvMonitoringSales({ organizationId: org, fromIso: "2026-11-01T00:00:00Z",
      toIso: "2026-11-22T00:00:00Z", visualReview: "difference", cursor });
    assert.equal(result.connected, true);
    assert.equal(result.reviewScope, "server_range");
    assert.ok(result.sales.length <= PDV_DIFFERENCE_PAGE_SIZE);
    found.push(...result.sales.map(s => s.key.split(":").map(decodeURIComponent).join(":")));
    cursor = result.nextCursor ?? null;
    pages++;
  } while (cursor && pages < 10);
  assert.ok(expected.size > 30, "needs more than one page");
  assert.equal(new Set(found).size, found.length, "no duplicates across pages");
  assert.deepEqual(new Set(found), expected);
  assert.ok(pages >= 2);
  assert.ok(!found.some(key => key.includes("foreign")));
  assert.ok(saleQueries < 40, "bounded number of queries");
  const counted=await loadPdvMonitoringSales({organizationId:org,fromIso:"2026-11-01T00:00:00Z",toIso:"2026-11-22T00:00:00Z",visualReview:"difference",countReviewTotal:true});
  assert.equal(counted.reviewTotal,expected.size);
  assert.equal(counted.sales.length,PDV_DIFFERENCE_PAGE_SIZE);
  assert.ok(counted.nextCursor);
    // Terminal filter keeps only that terminal.
  const leftOnly = await loadPdvMonitoringSales({ organizationId: org, fromIso: "2026-11-01T00:00:00Z",
    toIso: "2026-11-22T00:00:00Z", visualReview: "difference", terminalFilter: left });
  assert.ok(leftOnly.sales.length > 0 && leftOnly.sales.every(s => s.terminalId === left));
});

test("Avisos catalog offers the PDV difference kind by Push/WhatsApp/SMS with a data-minimal Push text and authorized link", () => {
  const kind = getAvisoKind("pdv_item_difference");
  assert.equal(kind?.label, "Possível diferença entre produtos observados e registrados no caixa");
  assert.equal(kind?.source, "intelligent");
  // WhatsApp/SMS template {{1}}: identical in MonitorIA and minhAi, marked as an estimate.
  assert.equal(AVISO_LABELS.pdv_item_difference, "Possível diferença no caixa (estimativa visual)");
  const base = { name: "Diferença no caixa", alertCode: "pdv_item_difference", cameraId: "all", cooldownMinutes: 0, dailyLimit: 0, monthlyCreditLimit: 0 };
  assert.equal(AvisoRuleInput.safeParse({ ...base, channel: "push" }).success, true);
  assert.equal(AvisoRuleInput.safeParse({ ...base, channel: "whatsapp" }).success, true);
  assert.equal(AvisoRuleInput.safeParse({ ...base, channel: "sms" }).success, true);
  const detail = "Possível inconsistência — revisar vídeo. PDV direito · 21/11 01:43. Caixa: 1 unidade registrada. IA: até 4 possíveis produtos observados.";
  assert.equal(pushText(kind!.label, { alertCode: "pdv_item_difference", detail }), detail);
  assert.equal(pushText(kind!.label, { alertCode: "pdv_item_difference", detail: "bad\u0000" }), kind!.label);
  assert.equal(pushText("Loja abriu", { alertCode: "establishment_opened", detail }), "Loja abriu");
  const href = pdvSaleReceiptHref(org, { branchCode: branch, terminalId: right, saleId: "1611213617", receivedAt: "2026-11-21T04:43:19+00:00" });
  assert.equal(href, "/dashboard/events/pdv-sale?key=" + encodeURIComponent([org, branch, right, "1611213617"].join(":")) + "&at=" + encodeURIComponent("2026-11-21T04:43:19.000Z"));
  assert.equal(pdvSaleReceiptHref(org, { branchCode: branch, terminalId: "../x", saleId: "1", receivedAt: "2026-11-21T04:43:19Z" }), null);
  assert.equal(pdvSaleReceiptHref("not-an-org", { branchCode: branch, terminalId: right, saleId: "1", receivedAt: "2026-11-21T04:43:19Z" }), null);
});
