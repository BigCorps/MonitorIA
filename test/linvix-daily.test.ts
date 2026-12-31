import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { parseLinvixDaily } from "../src/pdv/linvix-daily";
import { readSalesXlsxRows } from "../src/pdv/xlsx-sales-diagnostic";

// Synthetic two-sheet workbook. No exported customer rows or third-party fixtures.
function zip(files: Record<string, string>) {
  const chunks: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [path, body] of Object.entries(files)) {
    const name = Buffer.from(path),
      data = Buffer.from(body),
      compressed = deflateRawSync(data);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4);
    central.writeUInt32LE(offset, 42);
    chunks.push(header, name, compressed);
    directory.push(central, name);
    offset += header.length + name.length + compressed.length;
  }
  const index = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, index, end]);
}

const day = "2024-02-29";
const block = [
  ["Faturamento", "OS", "Pedido", "Nota", "Data", "Hora", "Cliente", "Fantasia", "Contato", "Vendedor"],
  ["042", "", "19", "", "29/02/2024", "23:59:59", "OMITIR", "OMITIR", "OMITIR", "OMITIR"],
  [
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
  ],
  ["00009", "Item A", "UN", "1.0", "", "", "OMITIR", "OMITIR", "1.05", "1.05", "OMITIR"],
  ["00009", "Item A", "UN", "1.0", "", "", "OMITIR", "OMITIR", "1.05", "1.05", "OMITIR"],
  ["TOTAIS:", "", "", "2.0", "", "", "", "", "", "2.10"],
  ["Pagamento:", "TEF Pix Integrado: R$ R$ 2,10\n"],
];
const totals = [
  ["--", "Valor vendido", "Valor descontos", "Peso", "Volumes", "Itens", "Valor medio", "Valor final"],
  ["Produtos", "2.10", "0", "", "2.0", "2.0", "", "2.10"],
  ["Servicos", "0", "0", "", "0", "0", "", "0"],
  ["Total", "2.10", "0", "", "2.0", "2.0", "", "2.10"],
  ["Outros", "Valor"],
  ["Valor vendas", "2.10"],
  ["Desconto prod.", "0"],
  ["Desconto serv.", "0"],
  ["Desconto pag.", "0"],
  ["Frete", "0"],
  ["Outras despesas", "0"],
  ["Ticket medio"],
  ["Unitario medio"],
  ["Valor final", "2.10"],
  ["Devolucoes", "Valor"],
  ["Total", "0"],
  ["Liq.", "2.10"],
  ["Desconto comercial"],
  ["Desconto", "0", "0"],
  ["Venda liquida", "2.10"],
  ["Margem"],
  ["Custo total"],
  ["Lucro bruto"],
];

function worksheet(rows: string[][], merges = "") {
  const body = rows
    .map((row, index) => {
      const cells = row
        .map((v, i) => {
          const ref = String.fromCharCode(65 + i) + (index + 1);
          return v ? '<c r="' + ref + '" t="inlineStr"><is><t>' + v + "</t></is></c>" : "";
        })
        .join("");
      return '<row r="' + (index + 1) + '">' + cells + "</row>";
    })
    .join("");
  return "<worksheet><sheetData>" + body + "</sheetData>" + merges + "</worksheet>";
}

function sample(edit?: (rows: string[][], summary: string[][]) => void, xml?: (value: string) => string) {
  const rows = structuredClone(block),
    summary = structuredClone(totals);
  edit?.(rows, summary);
  const files = {
    "xl/workbook.xml":
      '<workbook><sheets><sheet name="Vendas Detalhadas" r:id="r1"/>' +
      '<sheet name="Totalizadores" r:id="r2"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml" Type="/worksheet"/>' +
      '<Relationship Id="r2" Target="worksheets/sheet2.xml" Type="/worksheet"/></Relationships>',
    "xl/worksheets/sheet1.xml": worksheet(
      rows,
      '<mergeCells><mergeCell ref="J2:K2"/><mergeCell ref="B7:M7"/></mergeCells>',
    ),
    "xl/worksheets/sheet2.xml": worksheet(summary),
  };
  return zip(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, xml ? xml(v) : v])));
}

test("Linvix 1004 keeps repeated rows, units, leading zeros and UTC−03 payment date only", () => {
  const file = sample();
  assert.throws(() => readSalesXlsxRows(file));
  const report = parseLinvixDaily(file, day);
  assert.equal(report.localDate, day);
  assert.equal(report.sales.length, 1);
  assert.equal(report.lines, 2);
  assert.equal(report.unitsMilli, 2000);
  assert.equal(report.totalCents, 210);
  const sale = report.sales[0];
  assert.equal(sale.sourceSaleId, "042");
  assert.equal(sale.paymentCompletionAt, "2024-03-01T02:59:59.000Z");
  assert.deepEqual(
    sale.fiscalDetails.items?.map((i) => [i.productCode, i.quantity, i.totalAmount]),
    [
      ["00009", "1.000", "1.05"],
      ["00009", "1.000", "1.05"],
    ],
  );
  assert.equal(sale.fiscalDetails.payments?.[0].method, "pix");
  assert.ok(!JSON.stringify(report).includes("OMITIR"));
});

test("Linvix 1004 preserves exact fractional quantities and distinguishes vouchers", () => {
  const file = sample((rows) => {
    rows[3][3] = "0.5";
    rows[3][8] = "2.10";
    rows[4][3] = "1.50";
    rows[4][8] = "0.70";
    rows[6][1] = "TEF Voucher: R$ 2,10";
  });
  const { fiscalDetails } = parseLinvixDaily(file, day).sales[0];
  assert.deepEqual(
    fiscalDetails.items?.map((i) => i.quantity),
    ["0.500", "1.500"],
  );
  assert.equal(fiscalDetails.payments?.[0].code, "voucher");
  assert.equal(fiscalDetails.payments?.[0].method, "other");
});

test("Linvix 1004 reconciles separate blocks and orders by payment time", () => {
  const file = sample((rows, summary) => {
    const second = structuredClone(block);
    second[1][0] = "043";
    second[1][5] = "00:00:01";
    second[6][1] = "TEF Débito: R$ R$ 2,10";
    rows.push(...second);
    for (const row of summary) {
      if (row[1] === "2.10") row[1] = "4.20";
      if (row[7] === "2.10") row[7] = "4.20";
      if (row[4] === "2.0") row[4] = row[5] = "4.0";
    }
  });
  const result = parseLinvixDaily(file, day);
  assert.deepEqual(
    result.sales.map((s) => s.sourceSaleId),
    ["043", "042"],
  );
  assert.equal(result.totalCents, 420);
  assert.equal(result.lines, 4);
  assert.equal(result.unitsMilli, 4000);
});

test("Linvix 1004 rejects duplicate sales, incorrect day, partial or ambiguous blocks", () => {
  assert.throws(() => parseLinvixDaily(sample(), "2024-02-28"), /linvix_wrong_day/);
  assert.throws(() => parseLinvixDaily(sample(), "2024-02-31"), /linvix_invalid_day/);
  assert.throws(
    () =>
      parseLinvixDaily(
        sample((rows) => rows.push(...block)),
        day,
      ),
    /linvix_duplicate_sale/,
  );
  for (const [row, col, value] of [
    [1, 5, "24:00:00"],
    [2, 0, "Outro"],
    [3, 3, "0.0001"],
    [3, 8, "1.04"],
    [3, 9, "1.051"],
    [5, 3, "1"],
    [5, 9, "2.11"],
    [6, 1, "TEF Débito: R$ 2,11"],
    [6, 1, "Outro: R$ 2,10"],
    [6, 1, "TEF Pix Integrado: R$ 1,05\nTEF Crédito: R$ 1,05"],
  ] as const) {
    assert.throws(
      () =>
        parseLinvixDaily(
          sample((rows) => {
            rows[row][col] = value;
          }),
          day,
        ),
      /linvix_/,
    );
  }
  assert.throws(
    () =>
      parseLinvixDaily(
        sample((rows) => rows.pop()),
        day,
      ),
    /linvix_/,
  );
});

test("Linvix 1004 checks totalizers independently including services, discounts and returns", () => {
  for (const [row, col] of [
    [1, 5],
    [2, 7],
    [3, 4],
    [3, 7],
    [8, 1],
    [15, 1],
    [19, 1],
  ]) {
    const file = sample((_, summary) => {
      summary[row][col] = "1";
    });
    assert.throws(() => parseLinvixDaily(file, day), /linvix_summary_mismatch/);
  }
});

test("Linvix 1004 does not relax formula, hidden sheet, relationship or merge protections", () => {
  for (const [from, to] of [
    ["Totalizadores", "Outra"],
    ['name="Totalizadores"', 'name="Totalizadores" state="hidden"'],
    ['<row r="2">', '<row r="2" hidden="1">'],
    ["J2:K2", "I4:J4"],
    ["B7:M7", "B7:M9"],
    ["J2:K2", "J4:K4"],
    ["sheet2.xml", "sheet1.xml"],
    ['Id="r2"', 'Id="r2" TargetMode="External"'],
    ["<is><t>Valor vendido", "<f>1+1</f><is><t>Valor vendido"],
    ["<is><t>Item A", "<f>1+1</f><is><t>Item A"],
  ]) {
    const file = sample(undefined, (xml) => xml.replace(from, to));
    assert.throws(() => parseLinvixDaily(file, day), /linvix_invalid_file/);
  }
});
