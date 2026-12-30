import { parseLocalFiscalDetails, type LocalFiscalDetails } from "./local-fiscal-details";
import { readLinvixXlsxRows } from "./xlsx-sales-diagnostic";

export type LinvixSale = {
  sourceSaleId: string;
  paymentCompletionAt: string;
  unitsMilli: number;
  totalCents: number;
  fiscalDetails: LocalFiscalDetails;
};
export type LinvixDaily = {
  version: 1;
  localDate: string;
  lines: number;
  unitsMilli: number;
  totalCents: number;
  sales: LinvixSale[];
};

const saleHeader = [
  "Faturamento",
  "OS",
  "Pedido",
  "Nota",
  "Data",
  "Hora",
  "Cliente",
  "Fantasia",
  "Contato",
  "Vendedor",
];
const itemHeader = [
  "Código",
  "Descrição",
  "Und",
  "Qtd",
  "Peso",
  "Peso Total",
  "Custo unitário",
  "Custo total",
  "Valor unitário",
  "Valor total",
  "Lucro unitário",
  "Lucro total",
  "Markup",
];
const totalHeader = [
  "--",
  "Valor vendido",
  "Valor descontos",
  "Peso",
  "Volumes",
  "Itens",
  "Valor medio",
  "Valor final",
];
const totalLabels = [
  "--",
  "Produtos",
  "Servicos",
  "Total",
  "Outros",
  "Valor vendas",
  "Desconto prod.",
  "Desconto serv.",
  "Desconto pag.",
  "Frete",
  "Outras despesas",
  "Ticket medio",
  "Unitario medio",
  "Valor final",
  "Devolucoes",
  "Total",
  "Liq.",
  "Desconto comercial",
  "Desconto",
  "Venda liquida",
  "Margem",
  "Custo total",
  "Lucro bruto",
];
const methods = new Map<string, "pix" | "credit" | "debit" | "voucher">([
  ["TEF Pix Integrado", "pix"],
  ["TEF Crédito", "credit"],
  ["TEF Débito", "debit"],
  ["TEF Voucher", "voucher"],
]);

function check(ok: unknown, error = "linvix_invalid_layout"): asserts ok {
  if (!ok) throw new Error(error);
}

function header(row: string[] | undefined, columns: string[]) {
  check(row && columns.every((label, i) => label === row[i]) && !row.slice(columns.length).some(Boolean));
}

function scaled(raw: string, places = 2) {
  const m = /^(\d{1,11})(?:\.(\d{1,15}))?$/.exec(raw);
  check(m, "linvix_invalid_decimal");
  const fraction = (m[2] ?? "").replace(/0+$/, "");
  check(fraction.length <= places, "linvix_invalid_decimal");
  return BigInt(m[1] + fraction.padEnd(places, "0"));
}

function decimal(value: bigint, places: number) {
  const text = value.toString().padStart(places + 1, "0");
  return text.slice(0, -places) + "." + text.slice(-places);
}

function exact(value: bigint) {
  check(value <= BigInt(Number.MAX_SAFE_INTEGER), "linvix_too_large");
  return Number(value);
}

function receivedAt(day: string, date: string, time: string) {
  check(date === day.split("-").reverse().join("/"), "linvix_wrong_day");
  check(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time), "linvix_invalid_time");
  return new Date(day + "T" + time + "-03:00").toISOString();
}

// The confirmed 1004 export labels the single TEF settlement with "R$ R$".
// Split payments or other labels need qualification before they can be imported.
function payment(row: string[] | undefined, paid: bigint) {
  check(row?.[0] === "Pagamento:" && !row.slice(2).some(Boolean));
  const m = /^([^:\r\n]+): (?:R\$ ){1,2}((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})$/.exec(row[1]);
  check(m, "linvix_unverified_payment");
  const code = methods.get(m[1]);
  check(code, "linvix_unverified_payment");
  check(scaled(m[2].replace(/\./g, "").replace(",", ".")) === paid, "linvix_payment_mismatch");
  return {
    lineId: "1",
    code,
    label: code === "voucher" ? "Vale" : null,
    method: code === "voucher" ? "other" : code,
    amount: decimal(paid, 2),
    change: "0.00",
    discount: "0.00",
  };
}

function reconcile(rows: string[][], units: bigint, lines: number, cents: bigint) {
  header(rows[0], totalHeader);
  check(rows.length === totalLabels.length && totalLabels.every((label, i) => rows[i][0] === label));
  // Do not interpret returns, services, discounts or surcharges as product sales.
  const match = (i: number, j: number, value: bigint, places = 2) =>
    check(scaled(rows[i][j], places) === value, "linvix_summary_mismatch");
  for (const i of [1, 2, 3]) {
    const service = i === 2;
    match(i, 1, service ? 0n : cents);
    match(i, 2, 0n);
    match(i, 4, service ? 0n : units, 3);
    match(i, 5, service ? 0n : BigInt(lines), 0);
    match(i, 7, service ? 0n : cents);
  }
  for (const label of [
    "Desconto prod.",
    "Desconto serv.",
    "Desconto pag.",
    "Frete",
    "Outras despesas",
    "Desconto",
  ]) {
    match(totalLabels.indexOf(label), 1, 0n);
  }
  match(totalLabels.indexOf("Desconto"), 2, 0n);
  match(totalLabels.indexOf("Devolucoes") + 1, 1, 0n);
  for (const label of ["Valor vendas", "Valor final", "Liq.", "Venda liquida"]) {
    match(totalLabels.indexOf(label), 1, cents);
  }
}

/**
 * Linvix 1004 qualification only. The caller must bind an authorized site and
 * terminal separately. Neither customer nor seller identifies the store.
 * Use this layout only where Hora is confirmed to mean payment in UTC−03.
 * No opening time, cancellation history or cross-store identity is implied.
 */
export function parseLinvixDaily(buffer: Buffer, expectedDay: string): LinvixDaily {
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(expectedDay) &&
      Number.isFinite(Date.parse(expectedDay)) &&
      new Date(expectedDay).toISOString().slice(0, 10) === expectedDay,
    "linvix_invalid_day",
  );
  let report: ReturnType<typeof readLinvixXlsxRows>;
  try {
    report = readLinvixXlsxRows(buffer);
  } catch {
    throw new Error("linvix_invalid_file");
  }
  const { details, totals } = report;
  check(details.length && details[0].length === itemHeader.length);
  const ids = new Set<string>();
  const sales: LinvixSale[] = [];
  let index = 0,
    lines = 0,
    units = 0n,
    cents = 0n;
  while (index < details.length) {
    header(details[index++], saleHeader);
    const meta = details[index++];
    check(meta && !meta.slice(saleHeader.length).some(Boolean));
    const sourceSaleId = meta[0];
    check(/^(?!0+$)\d{1,40}$/.test(sourceSaleId), "linvix_invalid_sale_id");
    check(!ids.has(sourceSaleId), "linvix_duplicate_sale");
    ids.add(sourceSaleId);
    const paymentCompletionAt = receivedAt(expectedDay, meta[4], meta[5]);
    header(details[index++], itemHeader);
    const items: NonNullable<LocalFiscalDetails["items"]> = [];
    let quantity = 0n,
      price = 0n;
    while (index < details.length && details[index][0] !== "TOTAIS:") {
      const row = details[index++];
      const [productCode, name, unit] = row;
      check(
        items.length < 100 &&
          /^[\p{L}\d._/-]{1,80}$/u.test(productCode) &&
          name &&
          unit &&
          !/[\u0000-\u001f\u007f]/.test(name + unit),
        "linvix_invalid_product",
      );
      const q = scaled(row[3], 3),
        p = scaled(row[8], 4),
        line = scaled(row[9]);
      check(q > 0n && line > 0n && q * p === line * 100000n, "linvix_item_mismatch");
      quantity += q;
      price += line;
      // Repeated SKUs are separate item rows. Keep original codes and units.
      items.push({
        lineId: String(items.length + 1),
        productCode,
        name,
        unit,
        quantity: decimal(q, 3),
        cancelledQuantity: "0.000",
        unitPrice: decimal(p, 4),
        totalAmount: decimal(line, 2),
        discount: "0.00",
        recordedAt: null,
        cancelledAt: null,
      });
    }
    const subtotal = details[index++];
    check(items.length && subtotal && subtotal[0] === "TOTAIS:");
    check(scaled(subtotal[3], 3) === quantity && scaled(subtotal[9]) === price, "linvix_sale_mismatch");
    const paid = payment(details[index++], price);
    const fiscalDetails = parseLocalFiscalDetails(
      { version: 1, items, payments: [paid] },
      {
        registeredUnits: decimal(quantity, 3),
        cancelledUnits: "0.000",
        totalAmount: decimal(price, 2),
      },
    );
    check(fiscalDetails, "linvix_invalid_fiscal_details");
    sales.push({
      sourceSaleId,
      paymentCompletionAt,
      unitsMilli: exact(quantity),
      totalCents: exact(price),
      fiscalDetails,
    });
    lines += items.length;
    units += quantity;
    cents += price;
  }
  reconcile(totals, units, lines, cents);
  sales.sort(
    (a, b) =>
      a.paymentCompletionAt.localeCompare(b.paymentCompletionAt) ||
      a.sourceSaleId.localeCompare(b.sourceSaleId),
  );
  return {
    version: 1,
    localDate: expectedDay,
    lines,
    unitsMilli: exact(units),
    totalCents: exact(cents),
    sales,
  };
}
