import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  isPdvDifferenceCandidate, pdvDifferencePage, scanPdvDifferenceTerminal, type PdvSalesCursor,
} from "../src/pdv-legal/monitoring-sales";
import { comparePdvSaleItems } from "../src/pdv-legal/sale-visual-comparison";
import { pdvNoticeAuthorizationFromEnv } from "../src/avisos/pdv-notice-authorization";

type Row = { received_at: string; sale_id: string; terminal: string; candidate: boolean };
// Deterministic pseudo-random shuffle: the "database" returns ties in an
// arbitrary order (collation-independent), like a real planner may.
function shuffled<T>(items: T[], seed: number) {
  const out = [...items]; let x = seed;
  for (let i = out.length - 1; i > 0; i--) { x = (x * 1103515245 + 12345) % 2147483648; const j = x % (i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}
function fakeDb(rows: Row[], seed: number) {
  let calls = 0;
  const bucketTs = (iso: string) => Math.floor(Date.parse(iso));
  return {
    calls: () => calls,
    fetchBefore: async (upper: string, limit: number) => {
      calls++;
      const upperMs = Date.parse(upper);
      // Ordered only by timestamp; ties come back shuffled.
      const groups = new Map<number, Row[]>();
      for (const r of rows.filter(r => bucketTs(r.received_at) < upperMs))
        groups.set(bucketTs(r.received_at), [...(groups.get(bucketTs(r.received_at)) ?? []), r]);
      return [...groups.entries()].sort((a, b) => b[0] - a[0]).flatMap(([, g]) => shuffled(g, seed++)).slice(0, limit);
    },
    fetchBucket: async (from: string, to: string, limit: number) => {
      calls++;
      return shuffled(rows.filter(r => bucketTs(r.received_at) >= Date.parse(from) && bucketTs(r.received_at) < Date.parse(to)), seed++).slice(0, limit);
    },
  };
}
async function paginate(rows: Row[], terminals: string[], options: { batchRows?: number; maxBatches?: number; pageSize?: number } = {}) {
  const dbs = terminals.map((t, i) => fakeDb(rows.filter(r => r.terminal === t), 7 + i));
  const pageSize = options.pageSize ?? 30;
  const seen: string[] = [];
  let cursor: PdvSalesCursor | null = null, pages = 0;
  do {
    const results = await Promise.all(dbs.map(db => scanPdvDifferenceTerminal<Row, { receivedAt: string; key: string }>({
      cursor, toIso: "2026-12-01T00:00:00Z", ...db, ...options, pageSize,
      toSale: r => ({ receivedAt: r.received_at, key: `org:37766:${r.terminal}:${encodeURIComponent(r.sale_id)}` }),
      isCandidate: r => r.candidate,
    })));
    assert.ok(results.every(r => !r.failed));
    const page = pdvDifferencePage(results, pageSize);
    assert.ok(page.sales.length <= pageSize);
    seen.push(...page.sales.map(s => s.key));
    cursor = page.nextCursor; pages++;
  } while (cursor && pages < 500);
  assert.ok(pages < 500, "pagination terminates");
  return { seen, pages };
}
const expectedKeys = (rows: Row[]) => rows.filter(r => r.candidate).map(r => `org:37766:${r.terminal}:${encodeURIComponent(r.sale_id)}`);

test("hundreds of sales with the SAME received_at across 200-row batches and two terminals: zero lost, zero duplicated", async () => {
  const rows: Row[] = [];
  const same = "2026-11-21T04:43:19.000Z";
  // 450 ties on terminal A and 260 on B at the exact same instant, plus
  // neighbours before/after; ~1/3 are candidates; odd sale ids (punctuation, case).
  for (let i = 0; i < 450; i++) rows.push({ received_at: same, sale_id: `${i % 3 ? "a" : "B"}-${i}.x`, terminal: "A", candidate: i % 3 === 0 });
  for (let i = 0; i < 260; i++) rows.push({ received_at: same, sale_id: `${1000 - i}`, terminal: "B", candidate: i % 2 === 0 });
  for (let i = 0; i < 300; i++) rows.push({ received_at: new Date(Date.parse(same) - (i + 1) * 1000).toISOString(), sale_id: "older" + i, terminal: i % 2 ? "A" : "B", candidate: i % 4 === 0 });
  for (let i = 0; i < 50; i++) rows.push({ received_at: new Date(Date.parse(same) + (i + 1) * 1).toISOString(), sale_id: "newer" + i, terminal: "B", candidate: i % 5 === 0 });
  for (const batchRows of [200, 37]) {
    const { seen } = await paginate(rows, ["A", "B"], { batchRows, maxBatches: 3 });
    assert.equal(new Set(seen).size, seen.length, "no duplicates");
    assert.deepEqual([...seen].sort(), expectedKeys(rows).sort(), "no losses");
    // Global order is total and deterministic: (time desc, key desc).
    for (let i = 1; i < seen.length; i++) assert.notEqual(seen[i - 1], seen[i]);
  }
});

test("microsecond timestamps inside one millisecond are never split across a batch boundary", async () => {
  const rows: Row[] = [];
  for (let i = 0; i < 250; i++) rows.push({ received_at: `2026-11-21T04:43:19.123${String(i % 1000).padStart(3, "0")}+00:00`, sale_id: "u" + i, terminal: "A", candidate: true });
  for (let i = 0; i < 250; i++) rows.push({ received_at: new Date(Date.parse("2026-11-21T04:43:19.123Z") - 1 - i).toISOString(), sale_id: "v" + i, terminal: "A", candidate: i % 2 === 0 });
  const { seen } = await paginate(rows, ["A"], { batchRows: 200, maxBatches: 2 });
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual([...seen].sort(), expectedKeys(rows).sort());
});

test("an oversized tie bucket or a database error is reported, never silently skipped", async () => {
  const rows: Row[] = Array.from({ length: 30 }, (_, i) => ({ received_at: "2026-11-21T04:43:19.000Z", sale_id: "t" + i, terminal: "A", candidate: true }));
  const db = fakeDb(rows, 1);
  const tooBig = await scanPdvDifferenceTerminal<Row, { receivedAt: string; key: string }>({
    cursor: null, toIso: "2026-12-01T00:00:00Z", ...db, batchRows: 10, maxBucketRows: 20,
    toSale: r => ({ receivedAt: r.received_at, key: r.sale_id }), isCandidate: () => true,
  });
  assert.equal(tooBig.failed, true);
  const broken = await scanPdvDifferenceTerminal<Row, { receivedAt: string; key: string }>({
    cursor: null, toIso: "2026-12-01T00:00:00Z", fetchBefore: async () => null, fetchBucket: async () => [],
    toSale: r => ({ receivedAt: r.received_at, key: r.sale_id }), isCandidate: () => true,
  });
  assert.equal(broken.failed, true);
});

test("every server-side candidate is displayed as a possible inconsistency (never discarded again)", () => {
  const now = Date.parse("2026-11-21T05:00:00Z");
  const binding = { cameraId: "c", zoneId: "z" };
  for (let units = 0; units <= 6; units++) for (let seen = 0; seen <= 9; seen++) for (const cancelled of [0, 1, 2]) for (const limited of [true, false]) {
    const row = { registered_units: units, cancelled_units: cancelled, has_item_cancellation: cancelled > 0, is_reversed: false, has_payment_record: true,
      pdv_sale_clips: [{ camera_id: "c", zone_id: "z", part_count: 1, status: "ready", analysis_probable_items: seen, analysis_count_limited: limited, expires_at: "2026-11-22T00:00:00Z" }] };
    const candidate = isPdvDifferenceCandidate(row, binding, now);
    const shown = comparePdvSaleItems({ registeredUnits: units, cancelledUnits: cancelled, possibleItems: seen > 0 ? seen : null,
      limited, videoReady: true, hasPaymentRecord: true, hasItemCancellation: cancelled > 0 }).status === "possible_difference";
    assert.equal(shown, candidate, JSON.stringify({ units, seen, cancelled, limited }));
  }
  const page = readFileSync("app/dashboard/events/page.tsx", "utf8");
  assert.match(page, /mergePdvTimelinePage\(result\.rows,pdv\.sales,/);
  assert.match(page, /const selectedSales=merged\.flatMap\(item=>item\.kind==="sale"&&item\.sale\?\[item\.sale\]:\[\]\)/);
  assert.match(page, /const pdvVisibleSales=selectedSales;/);
  assert.match(page, /pdvSales=\{pdvVisibleSales\}/);
  const evidence = readFileSync("src/pdv-legal/sale-visual-evidence.ts", "utf8");
  assert.match(evidence, /const estimate=pdvReceiptVisualEstimate\(sale\.localReceipt\?parts:parts\.map/);
});

test("PDV notice authorization snapshot mirrors the dashboard environment gates and fails closed", () => {
  const org = "551ce365-83ed-40b4-9b28-574e0adb228f", other = "00000000-0000-4000-8000-000000000099";
  const list = JSON.stringify([{ organizationId: org, branchId: "37766", terminalIds: ["FC77706E2048", "8CFE728B0857"] },
    { organizationId: other, branchId: "1", terminalIds: ["AAAAAAAAAAAA"] }, { organizationId: org, branchId: "0", terminalIds: ["BBBBBBBBBBBB"] }]);
  assert.deepEqual(pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "false", PDV_LEGAL_VERIFIED_TERMINALS_JSON: list }), { enabled: false, terminals: [] });
  assert.deepEqual(pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_VERIFIED_TERMINALS_JSON: list }), { enabled: false, terminals: [] });
  const all = pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "true", PDV_LEGAL_VERIFIED_TERMINALS_JSON: list });
  assert.deepEqual(all.terminals.map(t => t.organizationId + ":" + t.branchCode + ":" + t.terminalId).sort(),
    [`${org}:37766:8CFE728B0857`, `${org}:37766:FC77706E2048`, `${other}:1:AAAAAAAAAAAA`].sort());
  const pilot = pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "true", PDV_LEGAL_PILOT_ORGANIZATION_ID: org, PDV_LEGAL_VERIFIED_TERMINALS_JSON: list });
  assert.ok(pilot.terminals.every(t => t.organizationId === org) && pilot.terminals.length === 2);
  // Terminal removed from the list => no longer authorized.
  const removed = pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "true",
    PDV_LEGAL_VERIFIED_TERMINALS_JSON: JSON.stringify([{ organizationId: org, branchId: "37766", terminalIds: ["8CFE728B0857"] }]) });
  assert.ok(!removed.terminals.some(t => t.terminalId === "FC77706E2048"));
  for (const bad of ["not json", "x".repeat(10001), "{}"])
    assert.deepEqual(pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "true", PDV_LEGAL_VERIFIED_TERMINALS_JSON: bad }).terminals, []);
  // The cron publishes the snapshot right after its secret check, before any scan/send.
  const route = readFileSync("app/api/cron/avisos/route.ts", "utf8");
  const secret = route.indexOf("return response({ok:false,error:\"unauthorized\"},401)");
  const sync = route.indexOf("syncPdvNoticeAuthorization(createAdminClient(),process.env)");
  const batch = route.indexOf("runAvisoBatch(");
  assert.ok(secret > 0 && sync > secret && batch > sync);
});

test("a transient database failure on one terminal never makes later pages skip its sales", async () => {
  const rows: Row[] = [];
  for (let i = 0; i < 500; i++) rows.push({ received_at: new Date(Date.parse("2026-11-20T00:00:00Z") + i * 60_000).toISOString(), sale_id: "a" + i, terminal: "A", candidate: i % 7 === 0 });
  for (let i = 0; i < 500; i++) rows.push({ received_at: new Date(Date.parse("2026-11-20T00:00:30Z") + i * 60_000).toISOString(), sale_id: "b" + i, terminal: "B", candidate: true });
  const a = fakeDb(rows.filter(r => r.terminal === "A"), 3), b = fakeDb(rows.filter(r => r.terminal === "B"), 5);
  let aCalls = 0;
  // Terminal A fails on its 1st and 4th database round-trip, then recovers.
  const flakyA = { ...a, fetchBefore: async (u: string, l: number) => (++aCalls === 1 || aCalls === 4) ? null : a.fetchBefore(u, l) };
  const seen: string[] = [];
  let cursor: PdvSalesCursor | null = null, pages = 0, failures = 0;
  do {
    const results = await Promise.all([flakyA, b].map(db => scanPdvDifferenceTerminal<Row, { receivedAt: string; key: string }>({
      cursor, toIso: "2026-12-01T00:00:00Z", ...db, batchRows: 50, maxBatches: 3,
      toSale: r => ({ receivedAt: r.received_at, key: `org:37766:${r.terminal}:${r.sale_id}` }), isCandidate: r => r.candidate,
    })));
    failures += results.filter(r => r.failed).length;
    const page = pdvDifferencePage(results, 30);
    seen.push(...page.sales.map(s => s.key));
    cursor = page.nextCursor; pages++;
  } while (cursor && pages < 500);
  assert.ok(failures >= 1, "the failure path was exercised");
  assert.equal(new Set(seen).size, seen.length);
  assert.deepEqual([...seen].sort(), rows.filter(r => r.candidate).map(r => `org:37766:${r.terminal}:${r.sale_id}`).sort());
});

test("pilot organization uses the dashboard's exact raw comparison and sync only runs in production", async () => {
  const org = "551ce365-83ed-40b4-9b28-574e0adb228f";
  const list = JSON.stringify([{ organizationId: org, branchId: "37766", terminalIds: ["FC77706E2048"] }]);
  for (const pilot of [" ", org + "\n", " " + org])
    assert.deepEqual(pdvNoticeAuthorizationFromEnv({ PDV_LEGAL_MONITORING_ENABLED: "true", PDV_LEGAL_PILOT_ORGANIZATION_ID: pilot,
      PDV_LEGAL_VERIFIED_TERMINALS_JSON: list }).terminals, [], JSON.stringify(pilot));
  const { syncPdvNoticeAuthorization } = await import("../src/avisos/pdv-notice-authorization");
  const calls: unknown[] = [];
  const db = { rpc: async (name: string, args: Record<string, unknown>) => { calls.push([name, args]); return { error: null }; } };
  const env = { PDV_LEGAL_MONITORING_ENABLED: "true", PDV_LEGAL_VERIFIED_TERMINALS_JSON: list };
  assert.equal(await syncPdvNoticeAuthorization(db, { ...env, VERCEL_ENV: "preview" }), "skipped");
  assert.equal(await syncPdvNoticeAuthorization(db, env), "skipped");
  assert.equal(calls.length, 0);
  assert.equal(await syncPdvNoticeAuthorization(db, { ...env, VERCEL_ENV: "production" }), "synced");
  assert.deepEqual(calls, [["aviso_pdv_sync_authorization", { p_enabled: true,
    p_terminals: [{ organizationId: org, branchCode: "37766", terminalId: "FC77706E2048" }] }]]);
  assert.equal(await syncPdvNoticeAuthorization({ rpc: async () => ({ error: { message: "x" } }) }, { ...env, VERCEL_ENV: "production" }), "unavailable");
});
