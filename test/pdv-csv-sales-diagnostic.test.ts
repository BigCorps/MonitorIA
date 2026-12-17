import test from "node:test";
import assert from "node:assert/strict";
import {diagnoseSalesCsv} from "../src/pdv/csv-sales-diagnostic";
const diagnose=(s:string)=>diagnoseSalesCsv(new TextEncoder().encode(s));
test("detects Brazilian exports and reports repeated receipts without claiming sales count",()=>{
 const d=diagnose('ID Venda;Data;Hora;Quantidade;Status;Produto;Meio de pagamento\n0001;14/12/2026;08:15;2;Pago;"Pão; queijo";PIX\n0001;14/12/2026;08:15;1;Pago;Leite;PIX');
 assert.equal(d.delimiter,";");assert.equal(d.rows,2);assert.deepEqual(d.blocking,[]);
 assert.equal(d.fields.find(f=>f.key==="product")?.state,"found");
 assert.ok(d.warnings.some(w=>w.includes("repetidos")));
});
test("recognizes preamble, separate time, missing status and duplicate quantity candidates",()=>{
 const d=diagnose("Relatório diário\nID Venda,Hora,Quantidade,Qtd\n1,09:23,2,2");
 assert.equal(d.headerRow,2);assert.ok(d.blocking.includes("Data da venda"));assert.ok(d.blocking.includes("Situação da venda"));assert.equal(d.fields.find(f=>f.key==="quantity")?.state,"ambiguous");
});
test("missing values are not silently inferred",()=>{
 const d=diagnose("ID Venda;Data hora;Quantidade;Status\n1;2026-12-14 08:00;2;\n2;2026-12-14 09:00;1;Pago");
 assert.equal(d.fields.find(f=>f.key==="status")?.state,"review");assert.ok(d.blocking.includes("Situação da venda"));
});
test("rejects ragged rows and invalid CSV",()=>{
 assert.throws(()=>diagnose("ID Venda;Quantidade\n1;2\n2;3;4"));
 assert.throws(()=>diagnose('ID Venda;Quantidade\n"1;2'));
 assert.throws(()=>diagnose(""));
});
test("handles Latin-1 and decimal comma without exposing row values",()=>{
 const raw=Buffer.from("ID Venda;Data hora;Quantidade;Status;Produto\n1;14/12/2026 08:00;1,5;Pago;Açúcar","latin1");
 const d=diagnoseSalesCsv(raw);assert.equal(d.encoding,"Windows-1252");assert.deepEqual(d.blocking,[]);assert.ok(!JSON.stringify(d).includes("Açúcar"));
});

test("recognizes camelCase supplier headers and requires unknown critical fields",()=>{
 const d=diagnose("saleId;paidAt;quantity;paymentStatus\n1;2026-12-16 10:00;2;Paid");
 assert.deepEqual(d.blocking,[]);
});
test("duplicate header is a structural blocker even if unrelated to fiscal fields",()=>{
 const d=diagnose("ID Venda;Data hora;Quantidade;Status;Extra;Extra\n1;14/12/2026 08:00;2;Pago;a;b");
 assert.ok(d.blocking.includes("Cabeçalhos únicos"));
});

test("Onii transaction report identifies amount and modality without claiming payment or quantities",()=>{
 const d=diagnose("Data / Hora (GMT -3);ID Transação;Status;Loja;Total Carrinho;Total Pago;Modalidade;Formato Transação;E-mail\n2026-12-15 08:00:03.123;t1;Sucesso;Loja A;10.50;10.50;pix;ecommerce;redacted@example.invalid\n2026-12-15 08:05:05.123;t2;Recusada;Loja A;6.30;6.30;;tef;redacted@example.invalid");
 assert.equal(d.fields.find(f=>f.key==="receivedAt")?.state,"review");
 assert.equal(d.fields.find(f=>f.key==="total")?.state,"found");
 assert.equal(d.fields.find(f=>f.key==="payment")?.state,"review");
 assert.deepEqual(d.blocking,["Conclusão da venda","Quantidade de produtos"]);
 assert.ok(d.warnings.some(w=>w.includes("recusadas")));
 assert.ok(!JSON.stringify(d).includes("redacted@example.invalid"));
});
test("generic Modalidade header is not a confirmed payment method",()=>{
 const d=diagnose("ID Venda;Data hora;Quantidade;Status;Modalidade\n1;2026-12-15 08:00;1;Pago;online");
 assert.equal(d.fields.find(f=>f.key==="payment")?.state,"missing");
});

test("Onii item export maps products and barcode but keeps transaction time unverified",()=>{
 const d=diagnose("Data / Hora (GMT -3);ID Transação;Status;Loja;Item;Cód. de Barras;Qtd;Preço Un.;Total Item;Total Carrinho;Total Pago;Modalidade;Formato Transação\n2026-12-15 08:00:03;id1;Sucesso;Loja;Arroz;789001;2;5;10;10;10;pix;tef");
 for(const key of ["product","sku","quantity","unitPrice","itemTotal"])assert.equal(d.fields.find(f=>f.key===key)?.state,"found");
 assert.equal(d.fields.find(f=>f.key==="receivedAt")?.state,"review");
 assert.ok(d.blocking.includes("Conclusão da venda"));
});
