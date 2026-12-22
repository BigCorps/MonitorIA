import test from "node:test";
import assert from "node:assert/strict";
import {normalizeOniiDailyRows,compareOniiDailySnapshots,oniiDailyVariations} from "../src/pdv/onii-daily-snapshot";
import {oniiImportPayload,parseOniiDailyFile} from "../src/pdv/onii-fiscal-import";
import {projectModuleSale} from "../src/lib/pdv-module-sales";
import {localMonitoringSale} from "../src/pdv/local-monitoring-sale";
const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção","E-mail"];
const scope={organizationId:"00000000-0000-4000-8000-000000000001",moduleId:"00000000-0000-4000-8000-000000000002",branchCode:"store-1",terminalId:"1",exportStore:"Loja",headers};
const row=(status:string,id:string)=>["2026-12-17 17:00:00.123",id,status,"Loja","Produto","001","2","5,00","10,00","10,00","10,00","0","10","pix","0","0","0","private@example.invalid"];
test("only paid Onii receipts project into the shared fiscal presentation, without PII or invented payment timestamps",()=>{
 const snapshot=normalizeOniiDailyRows([headers,row("Sucesso","abcdefabcdefabcdefabcdef"),row("Pendente","111111111111111111111111")],scope);
 const data=oniiImportPayload(snapshot);
 assert.ok(!JSON.stringify(data).includes("private@example"));
 assert.equal(data.length,2);
 const paid=data.find(x=>x.receipt)!;
 assert.equal(data.find(x=>x.fact.status==="Pendente")?.receipt,null);
 assert.equal(paid.receipt?.receivedAt,null);
 assert.equal(paid.receipt?.sourceTransactionAt,"2026-12-17T20:00:00.123Z");
 const sale=projectModuleSale({id:scope.moduleId,provider:"onii",branch_code:scope.branchCode},{module_id:scope.moduleId,terminal_id:"1",sale_id:paid.fact.sourceSaleId,revision:1,receipt:paid.receipt},[{module_id:scope.moduleId,terminal_id:"1",camera_id:"c",zone_id:"z"}]);
 assert.ok(sale);
 assert.equal(sale.evidenceStatus,"not_verified");
 assert.equal(sale.fiscalDetails?.items?.[0].quantity,"2.000");
 assert.equal(localMonitoringSale(sale,"Caixa")?.localReceipt?.provider,"onii");
 assert.equal(compareOniiDailySnapshots(snapshot,snapshot).duplicates,2);
});
test("invalid store, empty status and inconsistent total fail closed",()=>{
 for(const [index,value] of [[3,"other"],[2,""],[8,"11"]] as const){const r=row("Sucesso","abcdefabcdefabcdefabcdef");r[index]=value;assert.throws(()=>normalizeOniiDailyRows([headers,r],scope));}
});

test("Onii expired retains the reported amounts as a non-sale even when Total Pago is populated",()=>{
 const expired=row("expired","222222222222222222222222");
 // Onii can report Total Pago and payment method even when the transaction expired.
 const snapshot=normalizeOniiDailyRows([headers,row("Sucesso","abcdefabcdefabcdefabcdef"),expired],scope);
 const payload=oniiImportPayload(snapshot);
 const fact=payload.find(x=>x.fact.status==="expired")!;
 assert.equal(fact.fact.reportedTotalCents,"1000");
 assert.equal(fact.fact.reportedOtherPaymentCents,"1000");
 assert.equal(fact.fact.paidCents,null);
 assert.equal(fact.fact.paidQuantityMilli,null);
 assert.equal(fact.fact.paymentMethod,null);
 assert.equal(fact.receipt,null);
 assert.equal(payload.filter(x=>x.receipt!==null).length,1);
 assert.equal(compareOniiDailySnapshots(snapshot,snapshot).duplicates,2);
});

test("new Onii states are never paid even if the report has paid amounts",()=>{
 const unknown=row("Validar","222222222222222222222222");
 unknown[13]="novo método";
 const snapshot=normalizeOniiDailyRows([headers,row("Sucesso","abcdefabcdefabcdefabcdef"),unknown],scope);
 const data=oniiImportPayload(snapshot);
 const entry=data.find(x=>x.fact.status==="Validar")!;
 assert.equal(entry.fact.reportedTotalCents,"1000");
 assert.equal(entry.fact.reportedPaymentMethod,"novo método");
 assert.equal(entry.fact.paidCents,null);
 assert.equal(entry.fact.paidQuantityMilli,null);
 assert.equal(entry.fact.paymentMethod,null);
 assert.equal(entry.receipt,null);
 assert.deepEqual(oniiDailyVariations(snapshot),{layoutChanged:false,unrecognizedStatuses:1,unrecognizedPaymentMethods:1});
 assert.equal(data.filter(x=>x.receipt!==null).length,1);
 assert.equal(compareOniiDailySnapshots(snapshot,snapshot).duplicates,2);
});
test("unrecognized payment method is unknown, not guessed, only for reconciled exact Sucesso",()=>{
 const r=row("Sucesso","abcdefabcdefabcdefabcdef");r[13]="new-payment";
 const snapshot=normalizeOniiDailyRows([headers,r],scope);
 const entry=oniiImportPayload(snapshot)[0];
 assert.equal(entry.fact.reportedPaymentMethod,"new-payment");
 assert.equal(entry.fact.paymentMethod,"unknown");
 assert.equal(entry.receipt?.fiscalDetails.payments?.[0].method,"unknown");
 r[12]="9";assert.throws(()=>normalizeOniiDailyRows([headers,r],scope),/onii_payment_mismatch/);
});
test("new/reordered/ignored headers and harmless decimal trailing zeroes preserve existing fiscal snapshots, including CSV",()=>{
 const original=row("Sucesso","abcdefabcdefabcdefabcdef");
 const baseline=normalizeOniiDailyRows([headers,original],scope);
 const reorder=[...headers.keys()].filter(i=>i!==17).reverse();
 const h=reorder.map(i=>i===0?" Data/Hora (GMT -3) ":headers[i]).concat("new optional column");
 const r=reorder.map(i=>i===10?"10,0000":original[i]).concat("unused");
 const normalized=normalizeOniiDailyRows([h,r],scope);
 assert.deepEqual(normalized.transactions,baseline.transactions);
 assert.equal(oniiDailyVariations(normalized).layoutChanged,true);
 const csv=new TextEncoder().encode([h,r].map(line=>line.join(";")).join("\n"));
 assert.deepEqual(parseOniiDailyFile(csv,"file.csv",scope).transactions,baseline.transactions);
 assert.throws(()=>normalizeOniiDailyRows([h.concat("status"),r.concat("Sucesso")],scope),/onii_invalid_layout/);
 assert.throws(()=>normalizeOniiDailyRows([h.filter(x=>x!=="Total Pago"),r],scope),/onii_invalid_layout/);
 const invalid=[...original];invalid[10]="10,0001";assert.throws(()=>normalizeOniiDailyRows([headers,invalid],scope),/onii_invalid_decimal/);
});
