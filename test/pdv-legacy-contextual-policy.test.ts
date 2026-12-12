import test from "node:test";
import assert from "node:assert/strict";
import {legacyContextReceipt,legacyContextFrameBudgets,legacyContextJobSchema} from "../src/pdv-legal/legacy-contextual-policy";
const scope={branchCode:"1",terminalId:"2",saleId:"42"};
const item={lineId:"1",productCode:"1",name:"Pote de vidro",unit:"UN",quantity:"2.000",cancelledQuantity:"0.000",unitPrice:"1.0000",totalAmount:"2.00",discount:"0.00",recordedAt:null,cancelledAt:null};
const receipt={...scope,source:"syndata",registeredUnits:"2.000",cancelledUnits:"0.000",totalAmount:"2.00",hasPaymentRecord:true,isReversed:false,fiscalDetails:{version:1,items:[item]}};
const hash="a".repeat(64);
test("contextual fiscal input carries names and integer units only, not money or payment",()=>{
 const good=legacyContextReceipt(receipt,scope,hash);
 assert.deepEqual(good?.items,[{name:"Pote de vidro",quantity:2,cancelled:false}]);
 assert.equal(good?.fiscal.registeredUnits,2);
 for(const bad of [{...receipt,terminalId:"1"},{...receipt,isReversed:true},{...receipt,hasPaymentRecord:false},{...receipt,registeredUnits:"3.000"},{...receipt,fiscalDetails:{version:1,items:[{...item,unit:"M"}]}},{...receipt,fiscalDetails:{version:1,items:[{...item,quantity:"2.500"}]}}])assert.equal(legacyContextReceipt(bad,scope,hash),null);
});
test("one chronological review budget covers each of up to four parts",()=>{
 for(let n=1;n<=4;n++){const b=legacyContextFrameBudgets(n);assert.equal(b.reduce((a,b)=>a+b,0),12);assert.ok(b.every(x=>x>=3));}
 assert.deepEqual(legacyContextFrameBudgets(5),[]);
 assert.equal(legacyContextJobSchema.safeParse({}).success,false);
});
