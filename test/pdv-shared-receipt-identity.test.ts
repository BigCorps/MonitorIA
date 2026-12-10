import test from "node:test";
import assert from "node:assert/strict";
import {parseSharedReceiptKey,validReceiptBinding,validReceiptSaleId} from "../src/pdv/shared-receipt-identity";
const moduleId="00000000-0000-4000-8000-000000000001";
const saleId="a".repeat(64);
test("legacy Syndata fiscal identities remain numeric",()=>{
 assert.equal(validReceiptBinding("syndata","12","3"),true);
 assert.equal(validReceiptBinding("syndata","0","3"),false);
 assert.equal(validReceiptBinding("syndata","test-store","3"),false);
 assert.equal(validReceiptBinding("syndata","12","terminal_1"),false);
 assert.deepEqual(parseSharedReceiptKey("syndata:"+moduleId+":123"),{provider:"syndata",moduleId,saleId:"123"});
 assert.equal(parseSharedReceiptKey("syndata:"+moduleId+":"+saleId),null);
});
test("webhook store and terminal identities are bounded and case sensitive",()=>{
 assert.equal(validReceiptBinding("mini_marketing","test-store","POINT_N950__AB123"),true);
 assert.equal(validReceiptBinding("mini_marketing","test-store","A".repeat(61)),false);
 assert.equal(validReceiptBinding("mini_marketing","test/store","POINT"),false);
 assert.equal(validReceiptSaleId("mini_marketing",saleId),true);
 assert.equal(validReceiptSaleId("mini_marketing","123"),false);
 assert.deepEqual(parseSharedReceiptKey("mini_marketing:"+moduleId+":"+saleId),{provider:"mini_marketing",moduleId,saleId});
});
test("invalid, unknown and ambiguous keys fail closed",()=>{
 for(const key of ["","mini_marketing:invalid:"+saleId,"other:"+moduleId+":123",
 "mini_marketing:"+moduleId+":%ZZ","mini_marketing:"+moduleId+":"+saleId+":extra"]){
  assert.equal(parseSharedReceiptKey(key),null);
 }
});
