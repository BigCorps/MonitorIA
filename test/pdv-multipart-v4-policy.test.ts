import assert from "node:assert/strict";
import test from "node:test";
import {multipartManifest,multipartSamplesCover,type MultipartClip} from "../src/pdv-legal/multipart-v4-policy";
import {finalizeV4Sale,matchesPaidFiscalCount,requiresContextualReview} from "../src/pdv-legal/local-pdv-v4-policy";
const now=Date.parse("2026-12-14T19:00:00Z"),start=now-600000;
const make=(i:number,count=2):MultipartClip=>({id:"clip-"+i,organization_id:"org",camera_id:"camera",agent_id:"agent",zone_id:"right",
 branch_code:"37766",terminal_id:"FC77706E2048",sale_id:"sale",part_index:i,part_count:count,status:"ready",visual_submitted:false,local_module_id:null,
 expires_at:new Date(now+86400000).toISOString(),content_sha256:String(i+1).repeat(64),byte_size:100000,actual_duration_seconds:180,
 requested_start_at:new Date(start+i*180000).toISOString(),requested_end_at:new Date(start+(i+1)*180000).toISOString()});
const rows=[make(0),make(1)];
test("manifest is stable in chronological order and bound to every source",()=>{
 const m=multipartManifest(rows,now)!;
 assert.ok(m);assert.equal(m.anchorId,"clip-0");assert.equal(m.manifest[1]?.startMs,180000);
 assert.equal(m.manifestSha256,multipartManifest([...rows].reverse(),now)?.manifestSha256);
 assert.notEqual(m.manifestSha256,multipartManifest([rows[0]!,{...rows[1]!,content_sha256:"f".repeat(64)}],now)?.manifestSha256);
});
test("reject incomplete, mismatched, stale, duplicate and temporally discontinuous receipts",()=>{
 assert.equal(multipartManifest(rows.slice(0,1),now),null);
 for(const change of [{agent_id:"other"},{terminal_id:"other"},{camera_id:"other"},{zone_id:"other"},{sale_id:"other"},
 {organization_id:"other"},{status:"unavailable"},{expires_at:new Date(now).toISOString()},{part_index:0},{part_count:3},
 {actual_duration_seconds:169},{visual_submitted:true},{local_module_id:"local"},{content_sha256:"1".repeat(64)},
 {requested_start_at:new Date(start+181000).toISOString()}])assert.equal(multipartManifest([rows[0]!,{...rows[1]!,...change}],now),null,JSON.stringify(change));
});
test("sample coverage uses the actual part boundary and global chronology",()=>{
 const p=multipartManifest(rows,now)!.manifest;
 assert.ok(multipartSamplesCover(p,[{partIndex:0,offsetMs:5000},{partIndex:1,offsetMs:185000}],6));
 assert.equal(multipartSamplesCover(p,[{partIndex:0,offsetMs:5000},{partIndex:0,offsetMs:6000}],6),false);
 assert.equal(multipartSamplesCover(p,[{partIndex:1,offsetMs:185000},{partIndex:0,offsetMs:5000}],6),false);
 assert.equal(multipartSamplesCover(p,[{partIndex:0,offsetMs:180000},{partIndex:1,offsetMs:185000}],6),false);
});
test("one fiscal decision uses one consolidated count, not a sum of clips",()=>{
 const fiscal={registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)};
 assert.equal(matchesPaidFiscalCount(fiscal,2),true);
 assert.equal(requiresContextualReview({fiscal,qwen:2,qwenLimited:false,luna:null,lunaLimited:true,simultaneous:null}),false);
 assert.equal(finalizeV4Sale({fiscal,independentCount:2,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:true}).state,"compatible");
 assert.equal(finalizeV4Sale({fiscal,independentCount:2,contextualRequired:false,contextualCount:null,receiptUnchanged:true,completeVideo:false}).state,"unverified");
});
