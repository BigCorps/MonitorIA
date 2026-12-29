import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { prepareOniiDailyImport } from "../src/pdv/onii-visit-file";

const headers = [
  "Data / Hora (GMT -3)", "ID Transação", "Status", "Loja", "Item", "Cód. de Barras",
  "Qtd", "Preço Un.", "Total Item", "Total Carrinho", "Total Pago", "Crédito Pré-pago",
  "Demais formas de pagto.", "Modalidade", "Desconto (cashback)", "Desconto (cupom)", "Desconto Promoção",
];
const scope = {
  moduleId: "11111111-1111-4111-a111-111111111111", organizationId: "22222222-2222-4222-a222-222222222222",
  branchCode: "01", terminalId: "02", exportStore: "Unidade A", headers,
};
const row = ["2026-01-10 10:30:45", "123456789012345678901234", "Sucesso", "Unidade A",
  "Produto", "1234567890123", "1", "5", "5", "5", "5", "0", "5", "pix", "0", "0", "0"];
const parse = (...rows: string[][]) => prepareOniiDailyImport(
  Buffer.from([headers, ...rows].map(r => r.join(";")).join("\n")), "teste.csv", scope, null,
);

test("one wrong store or another day invalidates the whole batch", () => {
  const import1 = parse(row);
  assert.equal(import1.rows.length, 1);
  assert.deepEqual(parse(row), import1);
  const wrong = row.slice();
  wrong[3] = "Unidade B";
  assert.throws(() => parse(row, wrong), /onii_unbound_store/);
  const otherDate = row.slice();
  otherDate[0] = "2026-01-11 10:30:45";
  assert.throws(() => parse(row, otherDate), /onii_mixed_local_dates/);
});

test("both entry points share exactly the existing fiscal loop and camera checks", () => {
  const migration = (file: string) => readFileSync("supabase/migrations/" + file + ".sql", "utf8");
  const prior = migration("20261224125900_onii_visit_channel");
  const current = migration("20261229015500_delegated_report_upload");
  const loop = prior.slice(prior.indexOf(" -- Optional, non-fiscal hint."), prior.indexOf(" return jsonb_build_object('added'"));
  assert.ok(loop.length > 4500 && current.includes(loop));
  assert.match(current, /if p_upload_hash is null then\s+if not exists\(select 1 from public.organization_members/);
  assert.match(current, /session_hash=p_upload_hash and actor_id=p_user and revoked_at is null\s+and redeemed_at is not null and expires_at>clock_timestamp\(\) for share/);
  assert.ok(current.includes("import_onii_daily_sales_scoped(p_org,p_module,p_user,p_date,p_rows,null,null,null)"));
  assert.ok(current.includes("alter table public.pdv_upload_grants enable row level security"));
  assert.ok(current.includes("revoke all on public.pdv_upload_grants from public, anon, authenticated, service_role"));
});
