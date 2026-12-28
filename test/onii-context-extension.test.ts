import test from "node:test";
import assert from "node:assert/strict";
import {oniiContextWindow,selectOniiContextClips} from "../src/pdv/onii-context-window";
import {saleCustomerPresentation} from "../src/pdv-legal/sale-customer-presentation";
const at="2026-12-23T22:11:21.214Z";
const bound=oniiContextWindow(at)!;
const window={startedAt:bound.start,endedAt:bound.end};
const fiscal={startedAt:bound.start,endedAt:"2026-12-23T22:11:31.214Z"};
const clip=(assetId:string,startedAt:string,endedAt:string)=>({assetId,startedAt,endedAt});
test("Onii context includes subsequent movement without claiming it is the sale",()=>{
 assert.equal(bound.start,"2026-12-23T22:09:11.214Z");
 assert.equal(bound.end,"2026-12-23T22:13:21.214Z");
 const actual=clip("extended","2026-12-23T22:10:24.863Z","2026-12-23T22:12:47.863Z");
 const redundant=clip("inside","2026-12-23T22:10:30Z","2026-12-23T22:11:20Z");
 const after=clip("later","2026-12-23T22:11:32Z","2026-12-23T22:12:00Z");
 assert.deepEqual(selectOniiContextClips([after,actual,redundant,actual],window,[fiscal]),[{...actual,contextOnly:true},{...after,contextOnly:true}]);
});
test("context works without fiscal clip, rejects invalid bounds and caps candidate set",()=>{
 const good=clip("id",at,"2026-12-23T22:13:20Z");
 assert.equal(oniiContextWindow("invalid"),null);
 assert.deepEqual(selectOniiContextClips([good,clip("bad","no","no"),clip("outside","2026-12-23T22:13:22Z","2026-12-23T22:14:00Z")],window,[]),[{...good,contextOnly:true}]);
 assert.deepEqual(selectOniiContextClips(Array.from({length:17},(_,i)=>({...good,assetId:String(i)})),window,[]),[]);
});
test("Onii title expresses uncertainty while preserving fiscal counts and review navigation",()=>{
 const base={receivedAt:at,registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false};
 const sale={...base,localReceipt:{provider:"onii" as const,moduleId:"module",saleId:"sale"}};
 const comparison={status:"possible_difference" as const,title:"",summary:"Estimativa parcial",possibleItems:3,fiscalUnits:2,recommendVideo:true,partialEvidence:true};
 const visual={status:"analyzed" as const,videoStatus:"ready" as const,comparison};
 assert.equal(saleCustomerPresentation(sale,visual).title,"Possível divergência");
 assert.equal(saleCustomerPresentation(sale,visual).state,"difference");
 assert.equal(saleCustomerPresentation(sale,visual).sold,2);
 assert.equal(saleCustomerPresentation(base,visual).title,"Divergência");
 assert.equal(saleCustomerPresentation(sale,{...visual,comparison:{...comparison,status:"no_clear_difference",possibleItems:2}}).title,"Estimativa compatível");
});

test("after-anchor footage takes priority when multiple prior clips compete for the display cap",()=>{
 const later=clip("post","2026-12-23T22:11:32Z","2026-12-23T22:12:00Z");
 const earlier=Array.from({length:5},(_,i)=>clip("pre"+i,"2026-12-23T22:09:00Z","2026-12-23T22:09:30Z"));
 const chosen=selectOniiContextClips([...earlier,later],window,[fiscal]);
 assert.equal(chosen.length,4);
 assert.ok(chosen.some(c=>c.assetId==="post"));
});
