import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { listReportTargets, selectReportTargets } from "../src/pdv/delegated-report-targets";

const headers = [
  "Data / Hora (GMT -3)", "ID Transação", "Status", "Loja", "Item", "Cód. de Barras",
  "Qtd", "Preço Un.", "Total Item", "Total Carrinho", "Total Pago", "Crédito Pré-pago",
  "Demais formas de pagto.", "Modalidade", "Desconto (cashback)", "Desconto (cupom)", "Desconto Promoção",
];
function candidate(n = 1) {
  const id = `00000000-0000-0000-0000-00000000000${n}`;
  const org = `00000000-0000-0000-0000-00000000001${n}`;
  return {
    id, organization_id: org, site_id: `s${n}`, branch_code: "B", revision: 3,
    organization: { id: org, name: `Cliente ${n}` },
    site: { id: `s${n}`, organization_id: org, name: "Centro" },
    terminals: [{ module_id: id, terminal_id: "01" }],
    store: `Loja ${n}`, headers, review: { version: 1, enabled: true },
  };
}

test("selects only scoped report fields and orders by customer and site", () => {
  const a = candidate();
  const result = selectReportTargets([candidate(2), a]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0], {
    id: a.id, label: "Cliente 1 · Centro · Onii", organizationId: a.organization_id,
    branchCode: "B", terminalId: "01", exportStore: a.store, headers,
    review: a.review, revision: 3,
  });
});

test("rejects missing, mismatched or ambiguous tenant, site and terminal bindings", () => {
  const a = candidate(), b = candidate(2);
  for (const patch of [
    { organization: null }, { site: null }, { organization: b.organization },
    { site: b.site }, { site: { ...a.site, organization_id: b.organization_id } },
    { terminals: [] }, { terminals: b.terminals }, { terminals: [...a.terminals, ...b.terminals] },
    { revision: 0 }, { branch_code: "" }, { store: " " }, { headers: null },
    { headers: [1] }, { headers: headers.slice(1) }, { headers: [...headers, "Loja"] },
  ]) assert.deepEqual(selectReportTargets([{ ...a, ...patch }]), []);
});

test("suppresses both sides of store or display-label collisions across organizations", () => {
  const a = candidate(), b = candidate(2), c = candidate(3);
  for (const collision of [
    { ...b, store: " LOJA  1 " },
    { ...b, store: a.store, terminals: [] },
    { ...b, organization: { ...b.organization, name: a.organization.name } },
  ]) {
    const selected = selectReportTargets([a, collision, c]);
    assert.deepEqual(selected.map(t => t.id), [c.id]);
  }
});

function mockClient(respond: (params: URLSearchParams) => Response) {
  return createClient("https://example.invalid", "fake-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async url => respond(new URL(String(url)).searchParams) },
  });
}

test("queries only active file modules and never requests token values or the entire config", async () => {
  const client = mockClient(params => {
    assert.equal(params.get("provider"), "eq.onii");
    assert.equal(params.get("enabled"), "eq.true");
    assert.equal(params.get("paused"), "eq.false");
    assert.equal(params.get("activated_at"), "not.is.null");
    assert.equal(params.get("token_hash"), "is.null");
    assert.equal(params.get("config->>kind"), "eq.onii_daily_file_v1");
    assert.equal(params.get("terminals.limit"), "2");
    assert.doesNotMatch(params.get("select")!, /token_hash|\bconfig(?!->)/);
    return Response.json([candidate()], { headers: { "Content-Range": "0-0/1" } });
  });
  assert.deepEqual(await listReportTargets(client), selectReportTargets([candidate()]));
});

test("fails closed on partial data or database errors without exposing backend details", async () => {
  for (const response of [
    Response.json([candidate()], { headers: { "Content-Range": "0-0/2" } }),
    Response.json([candidate()]), Response.json({ message: "private" }, { status: 400 }),
  ]) await assert.rejects(listReportTargets(mockClient(() => response)), { message: "report_targets_unavailable" });
});
