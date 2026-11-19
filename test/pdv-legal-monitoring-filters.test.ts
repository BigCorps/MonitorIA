import assert from "node:assert/strict";
import test from "node:test";
import { loadPdvMonitoringSales } from "../src/pdv-legal/monitoring-sales";

const org = "00000000-0000-4000-8000-000000000001";
const camera = "00000000-0000-4000-8000-000000000030";
const branch = "37766";
const counter1 = "8CFE728B0857";
const counter2 = "FC77706E2048";
const fromIso = "2026-11-18T03:00:00Z";
const countDayFromIso = "2026-11-19T03:00:00Z";
const toIso = "2026-11-20T03:00:00Z";

test("filtros fiscais escopam lista e contagens aos caixas autorizados, inclusive com zero vendas", async (t) => {
  const previous = process.env;
  process.env = {
    ...previous,
    NEXT_PUBLIC_SUPABASE_URL: "https://synthetic.example",
    SUPABASE_SERVICE_ROLE_KEY: "synthetic",
    PDV_LEGAL_MONITORING_ENABLED: "true",
    PDV_LEGAL_PILOT_ORGANIZATION_ID: org,
    PDV_LEGAL_VERIFIED_TERMINALS_JSON: JSON.stringify([
      {organizationId: org, branchId: branch, terminalIds: [counter1, counter2]},
    ]),
  };
  t.after(() => { process.env = previous; });

  const base = {organization_id: org, branch_code: branch, received_at: countDayFromIso};
  const sales = [
    {...base, terminal_id: counter1, sale_id: "cancelled", has_item_cancellation: true, is_reversed: false},
    {...base, terminal_id: counter1, sale_id: "regular", has_item_cancellation: false, is_reversed: false},
    {...base, terminal_id: counter2, sale_id: "reversed", has_item_cancellation: false, is_reversed: true},
    {...base, organization_id: camera, terminal_id: counter1, sale_id: "other-org", has_item_cancellation: true},
    {...base, branch_code: "other", terminal_id: counter1, sale_id: "other-branch", has_item_cancellation: true},
  ];
  const saleRequests: {method: string; query: URLSearchParams}[] = [];
  let connected = true;
  const tables: Record<string, unknown> = {
    pdv_customer_visibility_floors: [],
    pdv_legal_read_budgets: [{enabled: true}],
    pdv_legal_sync_checkpoints: [{branch_code: branch, status: "enabled"}],
    pdv_legal_camera_bindings: [counter1, counter2, "AAAAAAAAAAAA"].map((terminal_id, index) => ({
      ...base, terminal_id, camera_id: camera, status: "draft",
      zone_id: `00000000-0000-4000-8000-00000000004${index}`,
    })),
    cameras: [{id: camera, name: "Câmera", pairing_status: "paired"}],
    camera_entitlements: [{camera_id: camera, monitoring_allowed: true}],
    camera_zones: [],
  };
  t.mock.method(globalThis, "fetch", async (request: string | URL, init?: RequestInit) => {
    const url = new URL(request);
    assert.equal(url.origin, "https://synthetic.example");
    const table = url.pathname.split("/").at(-1)!;
    if (table === "pdv_legal_connections") {
      return Response.json(connected ? [{organization_id: org, status: "paused"}] : []);
    }
    if (table !== "pdv_legal_sale_records") {
      assert.ok(table in tables, table);
      return Response.json(tables[table]);
    }

    const query = url.searchParams;
    saleRequests.push({method: init?.method ?? "GET", query});
    assert.equal(query.get("organization_id"), "eq." + org);
    assert.equal(query.get("branch_code"), "eq." + branch);
    assert.ok([counter1, counter2].some(id => query.get("terminal_id") === "eq." + id));
    const matching = sales.filter(sale => Object.entries(sale).every(([key, value]) => {
      const condition = query.get(key);
      return !condition?.startsWith("eq.") || condition === "eq." + String(value);
    }));
    return init?.method === "HEAD"
      ? new Response(null, {headers: {"content-range": "*/" + matching.length}})
      : Response.json(matching);
  });

  const input = {organizationId: org, fromIso, toIso, countDayFromIso};
  for (const [terminalFilter, fiscalFilter, expected] of [
    [counter1, "all", ["regular", "cancelled"]],
    ["", "cancelled", ["cancelled"]],
    ["", "reversed", ["reversed"]],
    ["", "regular", ["regular"]],
    [counter1, "reversed", []],
    ["AAAAAAAAAAAA", "all", []],
  ] as const) {
    saleRequests.length = 0;
    const result = await loadPdvMonitoringSales({...input, terminalFilter, fiscalFilter});
    assert.equal(result.connected, true);
    assert.deepEqual(result.terminals?.map(terminal => terminal.id), [counter1, counter2]);
    assert.deepEqual(result.sales.map(sale => sale.key.split(":").at(-1)), expected);
    assert.equal(result.totalSalesCount, expected.length);
    assert.equal(result.selectedDaySalesCount, expected.length);
    if (terminalFilter === "AAAAAAAAAAAA") assert.equal(saleRequests.length, 0);
    else {
      assert.ok(saleRequests.some(request => request.method === "HEAD"));
      for (const {query} of saleRequests) {
        if (terminalFilter) assert.equal(query.get("terminal_id"), "eq." + terminalFilter);
        if (fiscalFilter === "cancelled") assert.equal(query.get("has_item_cancellation"), "eq.true");
        if (fiscalFilter === "reversed") assert.equal(query.get("is_reversed"), "eq.true");
      }
    }
  }

  connected = false;
  saleRequests.length = 0;
  assert.deepEqual(await loadPdvMonitoringSales(input), {connected: false, sales: []});
  assert.equal(saleRequests.length, 0);
});
