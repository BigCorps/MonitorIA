import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import type {SupabaseClient} from "@supabase/supabase-js";
import {expandedCheckout,checkoutHull} from "../src/pdv-legal/expanded-checkout-policy";
import {exclusiveCheckoutWindow,maskExpandedCheckout} from "../src/pdv-legal/expanded-checkout-review";
import {requiresContextualReview,contextualEvidenceCount} from "../src/pdv-legal/local-pdv-v4-policy";
const left=[[.260,.625],[.467,.585],[.490,.903],[.389,.940],[.382,.898],[.272,.921]];
const right=[[.478,.584],[.661,.539],[.683,.814],[.500,.875]];
const zones=new Map([["left",{polygon:left,profileId:"v6",zoneHash:"a"}],["right",{polygon:right,profileId:"v6",zoneHash:"b"}]]);
const scopes=[{branchId:"37766",terminalId:"L",zoneIds:["left"]},{branchId:"37766",terminalId:"R",zoneIds:["right"]}];
const clip={id:"clip",zone_id:"right",branch_code:"37766",terminal_id:"R",requested_start_at:"2026-12-12T16:11:40Z",requested_end_at:"2026-12-12T16:14:00Z",actual_duration_seconds:140,byte_size:10000,content_sha256:"a".repeat(64)};
test("shared checkout uses both frozen polygons, not full camera or another branch",()=>{
 const area=expandedCheckout(scopes,zones,clip);
 assert.ok(area);
 assert.deepEqual(area.zoneIds,["right","left"]);
 assert.deepEqual(area.otherTerminals,["L"]);
 assert.equal(Math.min(...area.polygon.map(p=>p[0]!)),.260);
 assert.equal(Math.max(...area.polygon.map(p=>p[0]!)),.683);
 assert.equal(Math.min(...area.polygon.map(p=>p[1]!)),.539);
 assert.equal(Math.max(...area.polygon.map(p=>p[1]!)),.940);
 assert.equal(expandedCheckout(scopes.slice(1),zones,clip),null);
 assert.equal(expandedCheckout([{...scopes[0]!,branchId:"other"},scopes[1]!],zones,clip),null);
 const changed=new Map(zones);changed.set("left",{...zones.get("left")!,profileId:"v7"});
 assert.equal(expandedCheckout(scopes,changed,clip),null);
 assert.deepEqual(checkoutHull([[0,0],[2,0],[1,1]]),[]);
});
test("mask retains both checkout surfaces, excludes the store outside the envelope",async()=>{
 const area=expandedCheckout(scopes,zones,clip)!;
 const image=await sharp({create:{width:640,height:480,channels:3,background:"#f03030"}}).jpeg().toBuffer();
 const result=await maskExpandedCheckout(image,area);
 const {data,info}=await sharp(result).raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,Math.ceil(.683*640)-Math.floor(.260*640));
 assert.equal(info.height,Math.ceil(.940*480)-Math.floor(.539*480));
 const pixel=(x:number,y:number)=>{const i=(y*info.width+x)*info.channels;return [...data.subarray(i,i+3)];};
 const leftInterior=pixel(45,100),rightInterior=pixel(220,80);
 assert.ok(leftInterior[0]!>180&&leftInterior[1]!<100);
 assert.ok(rightInterior[0]!>180&&rightInterior[1]!<100);
 assert.ok(pixel(2,2).every(n=>n<90));
});
function fakeDb(batches:unknown[],receipts:unknown[],error=false){
 return {from(name:string){const reply={data:name==="pdv_legal_sync_batches"?batches:receipts,error:error?{message:"test"}:null};const chain={select:()=>chain,eq:()=>chain,lt:()=>chain,gt:()=>chain,in:()=>chain,gte:()=>chain,or:()=>chain,limit:()=>chain,abortSignal:async()=>reply};return chain;}} as unknown as SupabaseClient;
}
test("complete fiscal window and no competing terminal receipt are required",async()=>{
 const area=expandedCheckout(scopes,zones,clip)!;
 const full=[{window_from:"2026-12-12T16:11:00Z",window_to:"2026-12-12T16:15:00Z"}];
 assert.equal(await exclusiveCheckoutWindow(fakeDb(full,[]),"org",clip,area),true);
 assert.equal(await exclusiveCheckoutWindow(fakeDb(full,[{sale_id:"other"}]),"org",clip,area),false);
 assert.equal(await exclusiveCheckoutWindow(fakeDb([],[]),"org",clip,area),false);
 assert.equal(await exclusiveCheckoutWindow(fakeDb(full,[],true),"org",clip,area),false);
});
test("expanded scope never creates a third call on independent agreement; ambiguous evidence cannot certify a count",()=>{
 const fiscal={registeredUnits:10,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
 const route={fiscal,qwen:10,qwenLimited:false,luna:10,lunaLimited:false,simultaneous:10};
 assert.equal(requiresContextualReview(route),false);
 assert.equal(requiresContextualReview({...route,qwen:2,luna:3}),false); // same-call visual snapshot already matches
 assert.equal(requiresContextualReview({...route,qwen:2,luna:3,simultaneous:4}),true);
 assert.equal(contextualEvidenceCount({visibility:"partial",distinctGroups:[{description:"Possível outra compra",quantity:10,frameNumbers:[1,2]}],zeroObserved:false,zeroEvidenceFrames:[],uncertainty:"identity_ambiguous"},4),null);
});
