import test from "node:test";
import assert from "node:assert/strict";
import {scanPresentationPage,matchesPresentation} from "../src/pdv-legal/presentation-review-page";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
import type {PdvSaleVisualInfo} from "../src/pdv-legal/sale-visual-evidence";
const now=Date.parse("2026-12-14T18:00:00Z");
const sale=(n:number):PdvMonitoringSale=>({key:"sale-"+n,cameraId:"camera",cameraName:"Camera",branchCode:"37766",terminalId:"R",zoneId:"right",openedAt:"2026-12-14T10:00:00Z",receivedAt:new Date(now-60000*n).toISOString(),registeredUnits:5,cancelledUnits:0,totalAmount:10,hasItemCancellation:false,hasPaymentRecord:true,isReversed:false});
function visual(state:"compatible"|"difference"|"unverified"|"pending"):PdvSaleVisualInfo{
 const fiscal={registeredUnits:5,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
 return {image:null,images:[],videos:[],description:"fixture",movements:[],shared:false,status:"inconclusive",videoStatus:"ready",localPreview:{
 status:state==="pending"?"pending":state==="unverified"?"inconclusive":"candidate",first:null,second:null,description:"fixture",needsReview:state!=="compatible"&&state!=="pending",
 ...(state==="pending"?{}:{final:{state,found:state==="compatible"?5:state==="difference"?7:2,summary:"fixture",fiscal,method:"contextual_review"}})}};
}
test("V4 presentation, not obsolete clip estimates, controls all visual filters",()=>{
 const s=sale(1);
 assert.equal(matchesPresentation(s,visual("difference"),"difference",now),true);
 assert.equal(matchesPresentation(s,visual("compatible"),"difference",now),false);
 assert.equal(matchesPresentation(s,visual("compatible"),"review",now),false);
 assert.equal(matchesPresentation(s,visual("difference"),"review",now),true);
 assert.equal(matchesPresentation(s,visual("unverified"),"review",now),true);
 assert.equal(matchesPresentation(s,visual("pending"),"review",now),false);
 assert.equal(matchesPresentation(s,visual("compatible"),"apparently_ok",now),true);
 assert.equal(matchesPresentation(s,visual("pending"),"missing",now),false);
});
test("scan crosses unmatching fiscal pages and advances only examined cursor",async()=>{
 const rows=Array.from({length:90},(_,i)=>sale(i+1));
 const read=async(cursor:{key:string;receivedAt:string}|null)=>{
  const start=cursor?rows.findIndex(s=>s.key===cursor.key)+1:0;
  const sales=rows.slice(start,start+20),last=sales.at(-1);
  return {connected:true,sales,reviewScope:"server_range" as const,nextCursor:last&&start+20<rows.length?{key:last.key,receivedAt:last.receivedAt}:null};
 };
 const evidence=async(sales:readonly PdvMonitoringSale[])=>new Map(sales.map(s=>[s.key,visual(Number(s.key.slice(5))>=45?"difference":"compatible")]));
 const first=await scanPresentationPage({filter:"difference",limit:20,read,evidence,now});
 assert.deepEqual(first.sales.map(s=>s.key),rows.slice(44,64).map(s=>s.key));
 assert.equal(first.nextCursor?.key,"sale-64");
 assert.equal(first.reviewTotal,null);
 const second=await scanPresentationPage({filter:"difference",limit:20,read,evidence,now,cursor:first.nextCursor});
 assert.deepEqual(second.sales.map(s=>s.key),rows.slice(64,84).map(s=>s.key));
 const third=await scanPresentationPage({filter:"difference",limit:20,read,evidence,now,cursor:second.nextCursor});
 assert.deepEqual(third.sales.map(s=>s.key),rows.slice(84).map(s=>s.key));
 assert.equal(third.nextCursor,null);
});
test("scan cap never invents exact zero when older authorized rows remain",async()=>{
 const row=sale(1);
 const out=await scanPresentationPage({filter:"difference",maxBatches:1,now,read:async()=>({connected:true,sales:[row],nextCursor:{key:row.key,receivedAt:row.receivedAt}}),evidence:async()=>new Map([[row.key,visual("compatible")]])});
 assert.equal(out.sales.length,0);assert.equal(out.reviewTotal,null);assert.ok(out.nextCursor);
});

test("estimate-review filter excludes processing, divergence, compatibility and missing video",()=>{
 const s=sale(1);
 assert.equal(matchesPresentation(s,visual("unverified"),"estimate_review",now),true);
 for(const state of ["pending","compatible","difference"] as const)assert.equal(matchesPresentation(s,visual(state),"estimate_review",now),false);
 assert.equal(matchesPresentation(s,{...visual("unverified"),videoStatus:"incomplete"},"estimate_review",now),false);
 const withoutCount={...visual("unverified"),localPreview:undefined,comparison:undefined};
 assert.equal(matchesPresentation(s,withoutCount,"estimate_review",now),true);
 assert.equal(matchesPresentation(s,{...withoutCount,reviewPending:true},"estimate_review",now),false);
});
test("estimate review matches before slicing pages, even beyond the first 40 sales",async()=>{
 const rows=Array.from({length:70},(_,i)=>sale(i+1));
 const read=async(cursor:{key:string;receivedAt:string}|null)=>{
  const start=cursor?rows.findIndex(s=>s.key===cursor.key)+1:0;
  const sales=rows.slice(start,start+20),last=sales.at(-1);
  return {connected:true,sales,reviewScope:"server_range" as const,nextCursor:last&&start+20<rows.length?{key:last.key,receivedAt:last.receivedAt}:null};
 };
 const evidence=async(sales:readonly PdvMonitoringSale[])=>new Map(sales.map(s=>[s.key,visual(Number(s.key.slice(5))>45?"unverified":"compatible")]));
 const first=await scanPresentationPage({filter:"estimate_review",limit:20,read,evidence,now});
 assert.deepEqual(first.sales.map(s=>s.key),rows.slice(45,65).map(s=>s.key));
 const second=await scanPresentationPage({filter:"estimate_review",limit:20,read,evidence,now,cursor:first.nextCursor});
 assert.deepEqual(second.sales.map(s=>s.key),rows.slice(65).map(s=>s.key));
 assert.equal(second.nextCursor,null);
});
