import test from "node:test";
import assert from "node:assert/strict";
import {prepareDailySalesCsv,type DailyCsvProfile} from "../src/pdv/csv-daily-adapter";
const headers=["id","date","hour","qty","cancel","state","store","terminal","total"];
const p:DailyCsvProfile={version:1,revision:1,organizationId:"10000000-0000-4000-8000-000000000001",moduleId:"20000000-0000-4000-8000-000000000001",
 delimiter:";",encoding:"UTF-8",headerRow:1,headers,columns:{saleId:"id",date:"date",closedAt:"hour",quantity:"qty",cancelledQty:"cancel",status:"state",branch:"store",terminal:"terminal",total:"total"},
 dateFormat:"dmy",localOffset:"-03:00",decimalSeparator:",",granularity:"sale",quantitySemantics:"gross",cancellationQuantity:"column",
 statuses:[{value:"Pago",state:"paid"},{value:"Cancelado",state:"void"},{value:"Aberto",state:"unpaid"}],
 bindings:[{branchCode:"1",terminalId:"01",csvBranch:"Loja A",csvTerminal:"01"},{branchCode:"1",terminalId:"02",csvBranch:"Loja A",csvTerminal:"02"}]};
const file=(rows:string[],h:readonly string[]=headers)=>new TextEncoder().encode([h.join(";"),...rows].join("\n"));
const row="0001;16/12/2026;09:15;3,5;1,25;Pago;Loja A;01;19,90";
test("maps explicit scoped receipts, preserves leading zeros and exact decimal/time semantics",()=>{
 const r=prepareDailySalesCsv(file([row,row.replace(";01;",";02;")]),p);
 assert.equal(r.newReceipts.length,2);assert.notEqual(r.newReceipts[0].key,r.newReceipts[1].key);
 const a=r.newReceipts[0].receipt;
 assert.equal(a.saleId,"0001");assert.equal(a.receivedAt,"2026-12-16T12:15:00.000Z");
 assert.equal(a.registeredUnits,"2.250");assert.equal(a.cancelledUnits,"1.250");assert.equal(a.totalAmount,"19.90");
 assert.equal(a.hasItemCancellation,true);
});
test("exact repeated receipt rows do not multiply products; retries are duplicates and changed values conflict",()=>{
 const start=prepareDailySalesCsv(file([row,row]),p);
 assert.equal(start.newReceipts[0].receipt.registeredUnits,"2.250");
 const old=new Map(start.newReceipts.map(c=>[c.key,c]));
 assert.equal(prepareDailySalesCsv(file([row]),p,old).duplicates,1);
 const changed=prepareDailySalesCsv(file([row.replace("19,90","20,00")]),p,old);
 assert.equal(changed.conflicts,1);assert.equal(changed.newReceipts.length,0);
});
test("unknown status, invalid calendar day and conflicting duplicate row reject entire sale",()=>{
 const result=prepareDailySalesCsv(file([row,row.replace("3,5","4,5"),row.replace("0001","0002").replace("Pago","Desconhecido"),row.replace("0001","0003").replace("16/12/2026","31/02/2026")]),p);
 assert.equal(result.rejected,3);assert.equal(result.rejectedRows,4);assert.equal(result.newReceipts.length,0);
 assert.equal(result.errors.conflicting_item,1);assert.equal(result.errors.unknown_status,1);assert.equal(result.errors.invalid_time,1);
});
test("changed file structure, unbound terminal and ambiguous profile fail closed",()=>{
 assert.throws(()=>prepareDailySalesCsv(file([row],headers.map(x=>x==="qty"?"quantity":x)),p),/header_changed/);
 assert.throws(()=>prepareDailySalesCsv(file([row.replace(";01;",";99;")]),p),/unbound_terminal/);
 assert.throws(()=>prepareDailySalesCsv(file([row]),{...p,bindings:[...p.bindings,p.bindings[0]]}),/ambiguous_scope/);
});
test("void and unpaid are not fiscal payment; invalid full cancellation fails",()=>{
 const r=prepareDailySalesCsv(file([row.replace("3,5;1,25;Pago","3,5;3,5;Cancelado"),row.replace("0001","0002").replace("Pago","Aberto"),row.replace("0001","0003").replace("Pago","Cancelado")]),p);
 assert.equal(r.newReceipts.length,2);assert.ok(r.newReceipts.every(c=>!c.receipt.hasPaymentRecord&&c.receipt.receivedAt===null));
 assert.equal(r.rejected,1);
 assert.deepEqual(r.newReceipts.map(c=>c.state),["void","unpaid"]);
 assert.ok(r.newReceipts.every(c=>c.sourceClosedAt==="2026-12-16T12:15:00.000Z"));
});
test("groups by unique item identity, preserves validated line details, rejects conflicting lines",()=>{
 const h=[...headers,"line","sku","product","unit","price","lineTotal","discount"];
 const q:DailyCsvProfile={...p,headers:h,granularity:"item",columns:{...p.columns,itemId:"line",sku:"sku",product:"product",unit:"unit",unitPrice:"price",itemTotal:"lineTotal",discount:"discount"}};
 const a=row+";1;A;Arroz;UN;5,0000;15,00;0,00",b=row.replace("3,5;1,25","2;0")+";2;B;Leite;UN;2,4500;4,90;0,00";
 const r=prepareDailySalesCsv(file([a,b,a],h),q);
 assert.equal(r.newReceipts[0].receipt.registeredUnits,"4.250");assert.equal(r.newReceipts[0].receipt.fiscalDetails?.items?.length,2);
 assert.equal(prepareDailySalesCsv(file([a,a.replace("Arroz","Feijao")],h),q).rejected,1);
});
test("payment metadata must reconcile totals and never invent payment method",()=>{
 const h=[...headers,"payId","method","amount","change","payDiscount"];
 const q:DailyCsvProfile={...p,headers:h,columns:{...p.columns,paymentId:"payId",paymentCode:"method",paymentAmount:"amount",change:"change",paymentDiscount:"payDiscount"},paymentMethods:[{code:"PIX",method:"pix",label:"Pix"}]};
 const good=row+";1;PIX;19,90;0,00;0,00";
 assert.equal(prepareDailySalesCsv(file([good],h),q).newReceipts[0].receipt.fiscalDetails?.payments?.[0].method,"pix");
 assert.equal(prepareDailySalesCsv(file([good.replace("PIX","???")],h),q).rejected,1);
 assert.equal(prepareDailySalesCsv(file([good.replace("PIX;19,90","PIX;20,00")],h),q).rejected,1);
});
