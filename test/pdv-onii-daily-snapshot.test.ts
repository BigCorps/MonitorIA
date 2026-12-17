import test from "node:test";
import assert from "node:assert/strict";
import {normalizeOniiDailyRows,compareOniiDailySnapshots} from "../src/pdv/onii-daily-snapshot";
const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Cliente/Nome social","E-mail","Celular","Item","Cód. de Barras","Qtd","Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.","Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção"];
const scope={organizationId:"10000000-0000-4000-8000-000000000001",moduleId:"20000000-0000-4000-8000-000000000001",branchCode:"A",terminalId:"1",exportStore:"Loja A",headers};
const row=(id="A",status="Sucesso",item="Produto A",sku="001",q="1",price="2.50",line="2.50",cart="5.00")=>["2026-12-17 23:59:59.152",id,status,"Loja A","CONSUMIDOR EXEMPLO","example@example.invalid","55555555",item,sku,q,price,line,cart,cart,"0",cart,"pix","0","",""];
const normalize=(...r:string[][])=>normalizeOniiDailyRows([headers,...r],scope);
test("price, quantity, multiplicity, UTC rollover and exclusion of private/unknown fields",()=>{
 const r=normalize(row(),row());
 assert.equal(r.localDate,"2026-12-17");assert.equal(r.rows,2);
 const t=r.transactions[0];assert.equal(t.sourceTransactionAt,"2026-12-18T02:59:59.152Z");
 assert.equal(t.paidCents,"500");assert.equal(t.paidQuantityMilli,"2000");assert.equal(t.items[0].occurrences,2);
 assert.equal(t.paymentCompletionAt,null);assert.equal(t.itemCancellationDetails,"not_reported");
 assert.ok(!JSON.stringify(r).match(/CONSUMIDOR EXEMPLO|example@example|55555555/));
});
test("cancelled and refused transactions never produce paid values",()=>{
 for(const state of ["Cancelada","Recusada"]){
  const r=normalize(row("A",state),row("A",state)).transactions[0];
  assert.equal(r.status,state);assert.equal(r.paidCents,null);assert.equal(r.paidQuantityMilli,null);
  assert.equal(r.paymentMethod,null);assert.equal(r.attemptedQuantityMilli,"2000");assert.equal(r.reportedTotalCents,"500");
 }
});
test("repeat export is stable even with shuffled rows; newly added ID is one candidate",()=>{
 const a=row(),b=row("A","Sucesso","Produto B","002"),c=row("B","Sucesso","Produto C","003","2","2.50","5.00");
 const first=normalize(a,b);const again=normalize(b,a);
 assert.deepEqual(compareOniiDailySnapshots(first,again),{state:"qualified_snapshot",duplicates:1,conflicts:0,missing:0,newCandidates:0,blockedNew:0});
 assert.equal(compareOniiDailySnapshots(first,normalize(c,b,a)).newCandidates,1);
});
test("status revision or item correction blocks new receipts and missing ID is not deletion",()=>{
 const a=row(),b=row("B"),base=normalize(a,a,b,b);
 const changed=row("A","Cancelada"),c=row("C");
 assert.deepEqual(compareOniiDailySnapshots(base,normalize(changed,changed,b,b,c,c)),{state:"review_required",duplicates:1,conflicts:1,missing:0,newCandidates:0,blockedNew:1});
 assert.equal(compareOniiDailySnapshots(base,normalize(a,a)).missing,1);
});
test("invalid store, tenant, header, timestamps, mixed dates and duplicated zero-value items fail closed",()=>{
 const a=row();const changed=[...a];changed[3]="Loja B";
 assert.throws(()=>normalize(changed,changed),/unbound_store/);
 assert.throws(()=>normalizeOniiDailyRows([headers,a,a],{...scope,moduleId:"bad"}),/invalid_scope/);
 assert.throws(()=>normalizeOniiDailyRows([headers.slice(1),a.slice(1),a.slice(1)],scope),/invalid_layout/);
 const invalid=[...a];invalid[0]="2026-02-30 10:00:00";assert.throws(()=>normalize(invalid,invalid),/invalid_time/);
 const next=[...a];next[0]="2026-12-18 10:00:00";assert.throws(()=>normalize(a,next),/mixed_local_dates/);
 const zero=row("A","Sucesso","Grátis","004","1","0","0","0");
 assert.throws(()=>normalize(zero,zero),/ambiguous_free_item/);
});
test("bad item arithmetic, repeated row exceeding whole cart, changed status in same transaction, discounts and payment imbalance reject report",()=>{
 const a=row();assert.throws(()=>normalize(a,a,a),/cart_mismatch/);
 const wrong=[...a];wrong[11]="2.51";assert.throws(()=>normalize(wrong,wrong),/item_total_mismatch/);
 assert.throws(()=>normalize(a,row("A","Cancelada")),/inconsistent_transaction/);
 const discount=[...a];discount[17]="1";assert.throws(()=>normalize(discount,discount),/discount_requires_review/);
 const payment=[...a];payment[15]="1";assert.throws(()=>normalize(payment,payment),/payment_mismatch/);
});
test("snapshot comparison rejects another org, terminal, or date",()=>{
 const a=row(),prior=normalize(a,a);
 for(const s of [{...prior,organizationId:"another"},{...prior,terminalId:"2"},{...prior,localDate:"2026-12-18"}])assert.throws(()=>compareOniiDailySnapshots(prior,s),/scope_changed/);
});
