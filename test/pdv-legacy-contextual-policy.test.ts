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

import {selectLegacyContextIndices} from "../src/pdv-legal/counter-review-selection";
import {contextualEvidenceCount,contextualObservedCount} from "../src/pdv-legal/local-pdv-v4-policy";
test("legacy third-pass sampling spans the entire checkout even when no activity was detected",()=>{
 const offsets=Array.from({length:64},(_,i)=>Math.round(250+i*54467/63));
 const samples=offsets.map((offsetMs,i)=>({evidenceId:String(i),sha256:String(i),offsetMs,score:0}));
 const selected=selectLegacyContextIndices(samples,24).map(i=>samples[i]!.offsetMs);
 assert.equal(selected.length,24);
 assert.equal(selected[0],offsets[0]);assert.equal(selected.at(-1),offsets.at(-1));
 assert.ok(selected.filter(t=>t<10000).length<=7);
 assert.ok(selected.filter(t=>t>40000).length>=5);
 assert.ok(selected.every((n,i)=>i===0||n>selected[i-1]!));
});
test("24-frame evidence is opt-in for legacy; no regression for V4's default 12-frame contract",()=>{
 const result={visibility:"sufficient",uncertainty:"none",distinctGroups:[{description:"small items",quantity:7,frameNumbers:[15,24]}],zeroObserved:false,zeroEvidenceFrames:[]};
 assert.equal(contextualEvidenceCount(result,24),null);
 assert.equal(contextualEvidenceCount(result,24,24),7);
 assert.equal(contextualObservedCount(result,23,24),null);
 assert.equal(contextualEvidenceCount({...result,visibility:"partial"},24,24),null);
});

test("Onii accepts its scoped paid receipt ID without weakening Syndata or including financial fields",()=>{
 const oniiScope={branchCode:"rubi",terminalId:"1",saleId:"ab".repeat(12)};
 const oniiReceipt={...receipt,...oniiScope,source:"onii"};
 assert.deepEqual(legacyContextReceipt(oniiReceipt,oniiScope,hash)?.items,[{name:"Pote de vidro",quantity:2,cancelled:false}]);
 assert.equal(legacyContextReceipt({...oniiReceipt,source:"syndata"},oniiScope,hash),null);
 assert.equal(legacyContextReceipt({...oniiReceipt,hasPaymentRecord:false},oniiScope,hash),null);
 assert.equal(legacyContextReceipt({...oniiReceipt,saleId:"42"},{...oniiScope,saleId:"42"},hash),null);
 const id="6f993444-13a0-4433-82c1-efcbd46ed1b1";
 const job={...oniiScope,key:"receipt",permit:"12",revision:1,clips:[{id,hash,digest:hash,part:0,zoneId:id}]};
 assert.equal(legacyContextJobSchema.safeParse(job).success,true);
 assert.equal(legacyContextJobSchema.safeParse({...job,saleId:"42"}).success,false);
});
