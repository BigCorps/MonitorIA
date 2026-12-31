import {test} from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {periodPart,periodPartCount,parsePeriodMediaRef,periodMediaRef,periodReviewAnchor,projectPeriodReview,periodReviewUploadPlan,publishPeriodReview,periodReviewKey,readPeriodReview,type PeriodReviewRow} from "../src/pdv-legal/rubi-period-review";
import {createRubiVisitAuthority,authorityScopeDigest,type RubiBindings} from "../src/pdv-legal/rubi-visit-authority";
import type {CatalogStore} from "../src/pdv-legal/rubi-visit-catalog";
const uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=Date.parse("2026-12-31T16:00:00Z"),from=now-180000,to=from+155000;
const iso=(n:number)=>new Date(n).toISOString();
const bindings:RubiBindings={organizationId:uuid(1),siteId:uuid(2),moduleId:uuid(3),zoneId:uuid(4),branchCode:"rubi",terminalId:"1",zonePolygonHash:"b".repeat(64),cameras:[{agentId:uuid(5),profileId:uuid(6),planCode:"ordinary"},{agentId:uuid(7),profileId:uuid(8),planCode:"intensive"}]};
const scope=[9,10].map(n=>({organization:uuid(1),unit:"unit",establishment:"site",installation:"install",camera:uuid(n),scope:"c".repeat(64),repository:"private"}));
const row:PeriodReviewRow={id:uuid(11),organization_id:uuid(1),site_id:uuid(2),camera_id:uuid(9),session_type:"visitor_stay",status:"closed_by_inactivity",started_at:iso(from),ended_at:iso(to),chapter_count:2};
const a=periodReviewAnchor(row,bindings,uuid(9),now)!;
const cl=[{sha256:"a".repeat(64),byteSize:15000000,durationSeconds:155.1},{sha256:"b".repeat(64),byteSize:16000000,durationSeconds:154.9}];
const final=cl.map((x,i)=>({...x,etag:"etag"+i}));
const sig=new AbortController().signal;
function store(){const rows=new Map<string,{body:string;etag:string}>();let seq=0;const port:CatalogStore={read:async k=>rows.get(k)??null,cas:async(k,p,b)=>{if((rows.get(k)?.etag??null)!==p)return false;rows.set(k,{body:b,etag:'"etag'+(++seq)+'"'});return true;}};return {port,rows};}
test("closed inactivity period eligible irrespective of number of visitors, not open or foreign",()=>{
 assert.ok(a);assert.ok(periodReviewAnchor({...row,status:"completed",chapter_count:1},bindings,uuid(9),now));
 for(const r of [{...row,status:"open"},{...row,organization_id:uuid(333)},{...row,camera_id:uuid(10)},{...row,ended_at:iso(from+9999)},{...row,started_at:iso(now-500000),ended_at:iso(now-1000)}])assert.equal(periodReviewAnchor(r,bindings,uuid(9),now),null);
 assert.notEqual(periodReviewAnchor({...row,chapter_count:3},bindings,uuid(9),now)?.revision,a.revision);
});
test("two independent clips, variable duration, immutable keys and no civil claim",()=>{
 const p=projectPeriodReview(a,uuid(1),scope,cl,now,false)!;
 const f=projectPeriodReview(a,uuid(1),scope,final,now,true)!;
 assert.ok(p);assert.ok(f);assert.deepEqual(periodReviewUploadPlan(p),periodReviewUploadPlan(f));assert.equal(periodReviewUploadPlan(p).kind,"approximate_window");
 assert.notEqual(f.expected[0].object.object,f.expected[1].object.object);
 for(const bad of [[cl[0],cl[0]], [cl[0],{...cl[1],durationSeconds:140}], [cl[0],{...cl[1],byteSize:100*1024*1024}]])assert.equal(projectPeriodReview(a,uuid(1),scope,bad,now,false),null);
 assert.equal(projectPeriodReview(a,uuid(666),scope,cl,now,false),null);
});
test("publication passes actual independent authority, authenticated association and idempotency",async()=>{
 const p=projectPeriodReview(a,uuid(1),scope,final,now,true)!,sd=authorityScopeDigest(scope,bindings),kp=generateKeyPairSync("ed25519"),pk=kp.publicKey.export({format:"der",type:"spki"});
 const states=store(),assoc=store();
 const auth=createRubiVisitAuthority({enabled:true,scope,bindings,publicKeySpki:pk},states.port,async()=>now+60000,async()=>now+60000,()=>now)!;
 const catalog={publish:async(s:typeof p.slot,resolve:typeof auth.publication,signal:AbortSignal)=>{const v=await resolve(s,signal);return v?.kind==="approximate_window"?{state:"published",receipt:"d".repeat(64),sourceRelease:false as const}:null;}};
 const run=(x=p,check=async()=>true)=>publishPeriodReview(x,sd,kp.privateKey,pk,auth,catalog,assoc.port,check,sig,()=>now);
 const receipt=await run();assert.ok(receipt);assert.equal(receipt.sourceRelease,false);assert.deepEqual(await run(),receipt);
 const saved=assoc.rows.get(periodReviewKey(sd,a))!;assert.equal(readPeriodReview(saved.body,sd,a,pk,now)?.association.subject,"period_review");
 assert.equal(readPeriodReview(saved.body.replace("period_review","verified_visit"),sd,a,pk,now),null);
 const changed=projectPeriodReview(a,uuid(1),scope,[final[0],{...final[1],sha256:"e".repeat(64)}],now,true)!;
 assert.equal(await run(changed),null);assert.equal(await run(p,async()=>false),null);
});

test("opt-in protocol binds every part to the parent revision, canonical milliseconds and common expiry",()=>{
 const long={...row,started_at:iso(now-2976650),ended_at:iso(now-1)};
 const parent=periodReviewAnchor(long,bindings,uuid(9),now,true)!;
 assert.equal(periodReviewAnchor(long,bindings,uuid(9),now),null);
 assert.equal(periodPartCount(parent),13);
 assert.equal(periodPart(parent),null);
 for(const i of [-1,0.1,13,Infinity])assert.equal(periodPart(parent,i),null);
 assert.equal(periodPart(a),a);assert.equal(periodPart(a,0),null);
 const keys=new Set<string>();
 let cursor=parent.fromMs;
 for(let index=0;index<13;index++){
  const segment=periodPart(parent,index)!;
  assert.equal(segment.fromMs,cursor);cursor=segment.toMs;
  const durationSeconds=(segment.toMs-segment.fromMs)/1000;
  const out=projectPeriodReview(segment,uuid(1),scope,cl.map(c=>({...c,durationSeconds})),now,false)!;
  assert.equal(out.expected[0].expiresMs,parent.fromMs+7*86400000);
  assert.equal(out.expected[1].expiresMs,out.expected[0].expiresMs);
  assert.equal(projectPeriodReview(segment,uuid(1),scope,cl.map(c=>({...c,durationSeconds})),out.expected[0].expiresMs,false),null);
  keys.add(periodReviewKey("d".repeat(64),segment));
  assert.equal(periodPart(segment,0),null);
  assert.notEqual(periodPart({...parent,revision:"0".repeat(64)},index)?.revision,segment.revision);
 }
 assert.equal(cursor,parent.toMs);assert.equal(keys.size,13);
});
test("immutable media path keeps the first thumbnail and rejects alternate part encodings",()=>{
 const rev="d".repeat(64);
 assert.equal(periodMediaRef(rev,0),rev);
 for(const index of [0,1,12,449])assert.deepEqual(parsePeriodMediaRef(periodMediaRef(rev,index)),{index,revision:rev});
 for(const prefix of ["0-","01-","450-","-1-","2/","2.0-"])assert.equal(parsePeriodMediaRef(prefix+rev),null);
});
