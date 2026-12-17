import test from "node:test";
import assert from "node:assert/strict";
import {reconcileOniiReports} from "../src/pdv/onii-report-reconciliation";
const h=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)"];
const ih=[...h,"Item","Cód. de Barras","Qtd","Total Item"];
const row=(id:string,state="Sucesso")=>["2026-12-15 10:00:00",id,state,"Loja A","10.00","10.00","0","10.00","pix","0","0"];
const a=row("A"),b=row("B","Cancelada"),c=row("C","Recusada");
const items=[[...a,"Produto A","001","2","5.00"],[...a,"Produto B","002","1","5.00"],[...b,"Produto A","001","2","10.00"],[...c,"Produto A","001","1","10.00"]];
test("matches receipt totals once and separates non-success values from success",()=>{
 const r=reconcileOniiReports([h,a,b,c],[ih,...items]);
 assert.equal(r.state,"reconciled_sample");assert.equal(r.fiscalActivationAllowed,false);
 assert.deepEqual(r.byStatus.Sucesso,{transactions:1,itemRows:2,quantityMilli:"3000",reportedTotalCents:"1000"});
 assert.deepEqual(r.byStatus.Cancelada,{transactions:1,itemRows:1,quantityMilli:"2000",reportedTotalCents:"1000"});
 assert.deepEqual(r.byStatus.Recusada,{transactions:1,itemRows:1,quantityMilli:"1000",reportedTotalCents:"1000"});
 assert.ok(!JSON.stringify(r).includes("Produto A"));
});
test("blocks missing or orphan rows, mismatched state/totals and repeated SKU instead of guessing line identity",()=>{
 const s=[h,a,b,c];
 assert.equal(reconcileOniiReports(s,[ih,...items.slice(0,3)]).missingItems,1);
 assert.equal(reconcileOniiReports(s,[ih,...items,[...row("D"),"P","001","1","1"]]).orphanRows,1);
 assert.equal(reconcileOniiReports(s,[ih,...items,[...a,"Produto A","001","2","5"]]).repeatedSkuRows,1);
 const changed=[...items[0]];changed[2]="Recusada";
 assert.equal(reconcileOniiReports(s,[ih,changed,...items.slice(1)]).inconsistentRows,1);
 assert.equal(reconcileOniiReports(s,[ih,...items.slice(1)]).cartMismatches,1);
});
test("rejects duplicate summaries, unsupported states and missing headers",()=>{
 assert.throws(()=>reconcileOniiReports([h,a,a],[ih,...items]),/duplicate_summary/);
 assert.throws(()=>reconcileOniiReports([h,row("A","Outro")],[ih,...items]),/invalid_identity_or_status/);
 assert.throws(()=>reconcileOniiReports([h.slice(1),a.slice(1)],[ih,...items]),/invalid_layout/);
});
