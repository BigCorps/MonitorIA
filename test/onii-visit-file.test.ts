import assert from "node:assert/strict";
import test from "node:test";
import {compareOniiDailySnapshots} from "../src/pdv/onii-daily-snapshot";
import {oniiImportPayload, parseOniiDailyFile} from "../src/pdv/onii-fiscal-import";
import {parseOniiVisitFile, prepareOniiDailyImport} from "../src/pdv/onii-visit-file";

const headers = [
  "Data / Hora (GMT -3)", "ID Transação", "Status", "Loja", "Item", "Cód. de Barras", "Qtd",
  "Preço Un.", "Total Item", "Total Carrinho", "Total Pago", "Crédito Pré-pago",
  "Demais formas de pagto.", "Modalidade", "Desconto (cashback)", "Desconto (cupom)",
  "Desconto Promoção", "E-mail", "Formato Transação",
];
const scope = {
  organizationId: "00000000-0000-4000-8000-000000000001",
  moduleId: "00000000-0000-4000-8000-000000000002", branchCode: "A",
  terminalId: "1", exportStore: "Loja", headers,
};
const row = (id: string, format: string, status = "Sucesso", method = "pix", lines = 1) => {
  const total = String(10 * lines);
  return ["2026-12-20 14:02:05", id.repeat(24), status, "Loja", "Produto", "123", "2", "5", "10",
    total, total, "0", total, method, "0", "0", "0", "private@example.invalid", format];
};
const file = (table: string[][]) => new TextEncoder().encode(table.map(r => r.join(";")).join("\n"));

test("Onii review reads the format independently of payment, status and column order", () => {
  const source = file([
    [...headers.slice(0, -1), "  FORMATO   Transação  ".normalize("NFD")],
    row("1", " TeF "), row("2", "eCommerce", "Sucesso", "credit"),
    row("3", "tef", "Cancelada"), row("4", "ecommerce", "Pendente"),
  ].map(r => r.reverse()));
  const {snapshot, channels} = parseOniiVisitFile(source, "daily.CSV", scope);
  assert.equal(channels.size, 4);
  for (const t of snapshot.transactions) {
    assert.equal(channels.get(t.identity), ["1", "3"].includes(t.sourceSaleId[0]) ? "tef" : "ecommerce");
    assert.equal(channels.has(t.sourceSaleId), false);
  }
  assert.equal(oniiImportPayload(snapshot).filter(t => t.receipt).length, 2);
  assert.doesNotMatch(JSON.stringify([snapshot, [...channels]]), /private@example/);
  const other = parseOniiVisitFile(source, "daily.csv", {...scope, terminalId: "2"});
  for (const key of other.channels.keys()) assert.equal(channels.has(key), false);
});

test("missing, unsupported or unapproved format is unknown even with Pix", () => {
  const present = row("1", "ecommerce");
  const noFormat = headers.slice(0, -1);
  const cases = [
    parseOniiVisitFile(file([noFormat, present.slice(0, -1)]), "daily.csv", scope),
    parseOniiVisitFile(file([headers, present]), "daily.csv", {...scope, headers: noFormat}),
    parseOniiVisitFile(file([headers, row("1", ""), row("2", "pix"), row("3", "private@example.invalid")]), "daily.csv", scope),
  ];
  for (const {snapshot, channels} of cases) {
    for (const t of snapshot.transactions) assert.equal(channels.get(t.identity), "unknown");
    assert.doesNotMatch(JSON.stringify([snapshot, [...channels]]), /private@example/);
  }
});

test("mixed or incomplete formats never resolve from row order, even on a repeated item", () => {
  for (const values of [["tef", "ecommerce", "tef"], ["", "tef", "tef"], ["tef", "tef", "new"]]) {
    const lines = values.map(v => row("1", v, "Sucesso", "debit", 3));
    for (const rows of [lines, [...lines].reverse()]) {
      const {snapshot, channels} = parseOniiVisitFile(file([headers, ...rows]), "file.csv", scope);
      assert.deepEqual([...channels.values()], ["unknown"]);
      assert.equal(snapshot.transactions[0].paidQuantityMilli, "6000");
    }
  }
});

test("channel-only changes do not change the canonical facts, receipt or replay identity", () => {
  const source = file([headers, row("1", "tef"), row("2", "ecommerce", "Pendente")]);
  const original = parseOniiDailyFile(source, "daily.csv", scope);
  const changed = parseOniiVisitFile(file([headers, row("1", "ecommerce"), row("2", "tef", "Pendente")]), "daily.csv", scope);
  assert.deepEqual(changed.snapshot, original);
  assert.deepEqual(oniiImportPayload(changed.snapshot), oniiImportPayload(original));
  assert.equal(compareOniiDailySnapshots(original, changed.snapshot).duplicates, 2);
});

test("review fails closed on invalid files, duplicate headers, wrong store and broken totals", () => {
  const line = row("1", "tef");
  const valid = file([headers, line]);
  assert.throws(() => parseOniiVisitFile(valid, "daily.xml", scope), /onii_invalid_file/);
  assert.throws(() => parseOniiVisitFile(valid, "daily.xlsx", scope));
  assert.throws(() => parseOniiVisitFile(valid, "daily.csv", {...scope, exportStore: "Other"}), /onii_unbound_store/);
  const duplicate = file([headers.concat("formato transação"), line.concat("tef")]);
  assert.throws(() => parseOniiVisitFile(duplicate, "daily.csv", scope), /onii_invalid_layout/);
  line[8] = "55";
  assert.throws(() => parseOniiVisitFile(file([headers, line]), "daily.csv", scope), /onii_item_total_mismatch/);
});

const enabled = {version: 1, enabled: true};
const prepare = (rows: string[][], review: unknown) =>
  prepareOniiDailyImport(file([headers, ...rows]), "daily.csv", scope, review);

test("daily import without explicit module opt-in keeps the original RPC payload exactly", () => {
  const input = [row("1", "tef"), row("2", "ecommerce", "Pendente")];
  const snapshot = parseOniiDailyFile(file([headers, ...input]), "daily.csv", scope);
  const original = {snapshot, rows: oniiImportPayload(snapshot)};
  for (const config of [undefined, null, true, 1, [], {}, {enabled: true}, {version: 1},
    {version: 1, enabled: false}, {version: 1, enabled: "true"}, {version: "1", enabled: true},
    {version: 2, enabled: true}]) {
    assert.deepEqual(prepare(input, config), original);
  }
});

test("opt-in adds only the private channel to each scoped RPC row, including non-sales", () => {
  const input = [row("1", "tef"), row("2", "ecommerce", "Pendente"), row("3", "TEF", "Cancelada"),
    row("4", "eCommerce", "Recusada"), row("5", "unsupported"), row("6", "ecommerce", "expired")];
  const {snapshot, rows} = prepare(input, enabled);
  const original = prepare(input, undefined);
  assert.deepEqual(snapshot, original.snapshot);
  assert.deepEqual(rows.map(({fact, receipt}) => ({fact, receipt})), original.rows);
  const expected = ["tef", "ecommerce", "tef", "ecommerce", "unknown", "ecommerce"];
  assert.equal(rows.length, expected.length);
  for (const r of rows) {
    assert.deepEqual(Object.keys(r).sort(), ["fact", "receipt", "reviewChannel"]);
    assert.equal(r.reviewChannel, expected[Number(r.fact.sourceSaleId[0]) - 1]);
    assert.equal(r.receipt !== null, r.fact.status === "Sucesso");
  }
  assert.doesNotMatch(JSON.stringify(rows), /private@example|unsupported/);
});

test("daily replay is order-independent and inconsistent formats keep one unknown basket", () => {
  const input = [row("1", "tef", "Sucesso", "pix", 2), row("2", "tef", "Pendente"),
    row("1", "ecommerce", "Sucesso", "pix", 2)];
  const initial = prepare(input, enabled);
  assert.deepEqual(prepare([...input].reverse(), enabled), initial);
  assert.equal(initial.rows.length, 2);
  const paid = initial.rows.find(r => r.receipt);
  assert.equal(paid?.reviewChannel, "unknown");
  assert.equal(paid?.receipt?.registeredUnits, "4.000");
  const corrected = prepare([input[0], input[1], input[0]], enabled);
  assert.equal(corrected.rows.find(r => r.receipt)?.reviewChannel, "tef");
  assert.equal(compareOniiDailySnapshots(initial.snapshot, corrected.snapshot).duplicates, 2);
  assert.deepEqual(oniiImportPayload(initial.snapshot), oniiImportPayload(corrected.snapshot));
});
