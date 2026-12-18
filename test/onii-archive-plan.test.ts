import test from "node:test";
import assert from "node:assert/strict";
import {planOniiArchiveWindows} from "../src/pdv/onii-archive-plan";
const anchor="2026-12-17T22:00:00.000Z",id="a".repeat(24),other="b".repeat(24);
const receipt={sale_id:id,sale_received_at:anchor};
const paid={sale_id:id,fact:{sourceTransactionAt:anchor,status:"Sucesso"}};
const rights={start:"2026-12-17T19:26:17Z",end:"2026-12-18T19:26:17Z",visibleFrom:null};
test("Onii plans only scoped paid receipts and marks the window at the export anchor",()=>{
 assert.deepEqual(planOniiArchiveWindows([receipt],[paid],rights),[{saleId:id,start:"2026-12-17T21:57:50.000Z",end:"2026-12-17T22:00:10.000Z"}]);
 assert.deepEqual(planOniiArchiveWindows([receipt],[paid],{...rights,start:"2026-12-17T21:59:00Z"}),[]);
 assert.deepEqual(planOniiArchiveWindows([receipt],[paid],{...rights,end:anchor}),[]);
 assert.deepEqual(planOniiArchiveWindows([receipt],[{...paid,fact:{...paid.fact,status:"Cancelada"}}],rights),[]);
});
test("Onii rejects windows with unrelated fiscal anchors, even canceled or pending",()=>{
 for(const status of ["Sucesso","Cancelada","Pendente"]){
  assert.deepEqual(planOniiArchiveWindows([receipt],[paid,{sale_id:other,fact:{sourceTransactionAt:"2026-12-17T21:59:40Z",status}}],rights),[]);
 }
 assert.deepEqual(planOniiArchiveWindows([receipt],[paid,{sale_id:other,fact:{sourceTransactionAt:"bad",status:"Pendente"}}],rights),[]);
});
test("Onii rejects same-time anchors and includes exact boundary overlaps",()=>{
 for(const time of [anchor,"2026-12-17T21:57:50.000Z","2026-12-17T22:00:10.000Z"]){
  assert.deepEqual(planOniiArchiveWindows([receipt],[paid,{sale_id:other,fact:{sourceTransactionAt:time,status:"Pendente"}}],rights),[]);
 }
});
