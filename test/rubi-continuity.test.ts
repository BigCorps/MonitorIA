import test from "node:test";
import assert from "node:assert/strict";
import {collectContext, marginMs, outsideCheckout, reviewSlice, type Asset, type Clip, type Moment} from "../src/pdv-legal/rubi-continuity";
import {dailyCandidates, unplacedCancellations, type DailyCandidateScope, type DailyFact, type DailyWindow} from "../src/pdv-legal/rubi-daily-review";

const uuid=(n:number)=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const day="2026-12-31", start=Date.parse(day+"T00:00:00-03:00"),end=start+86_400_000;
const center=start+36_000_000, now=center+900_000;
const iso=(time:number)=>new Date(time).toISOString();
const at=(offset:number)=>iso(center+offset);
const scope:DailyCandidateScope={from:iso(start),to:iso(end),competitors:[],cancellationFromMs:start};
const windowAt=(n:number,a:number,b:number):DailyWindow=>({id:uuid(n),started_at:at(a),ended_at:at(b),chapter_count:1,status:"completed"});
const fact=(n:number,t=0,channel:string|null="tef",status="Sucesso"):DailyFact=>({id:uuid(n),at:at(t),channel,status});
const left=windowAt(1,-65_000,-4_758),right=windowAt(2,18_305,65_000);
const sale=fact(3);

test("shows an isolated paid checkout as context only and preserves cancellation handling",()=>{
 const periods=[left,right],facts=[sale,fact(4,0,"tef","Cancelada"),fact(5,0,"tef","Pendente"),
  fact(6,0,"ecommerce"),fact(7,0,"unknown"),fact(8,0,null)];
 assert.deepEqual(outsideCheckout(periods,facts,true,scope),[{at:at(0),before:left.id,after:right.id}]);
 assert.deepEqual(unplacedCancellations(periods,facts,true,scope),[at(0)]);
 assert.deepEqual([...dailyCandidates(periods,facts,true,scope).values()].map(v=>v.kind),["unmatched","unmatched"]);
});
test("closed boundaries, overlapping periods and invisible competitors all reserve the timestamp",()=>{
 const exact=[windowAt(4,0,1),windowAt(5,-1,0),windowAt(6,-1,1)];
 for(const row of exact){
  assert.deepEqual(outsideCheckout([row],[sale],true,scope),[]);
  assert.deepEqual(outsideCheckout([left,right],[sale],true,{...scope,competitors:[row]}),[]);
 }
 assert.deepEqual(outsideCheckout(exact,[sale],true,scope),[]);
 const crossing={...left,started_at:iso(start-1),ended_at:iso(start+1000)};
 assert.deepEqual(outsideCheckout([],[{...sale,at:iso(start)}],true,{...scope,competitors:[crossing]}),[]);
});
test("keeps the first, last and simultaneous sales even without navigation targets",()=>{
 const facts=[fact(10,160_000),fact(11,-160_000),fact(12,160_000)];
 const gaps=outsideCheckout([left,right],facts,true,scope);
 assert.deepEqual(gaps.map(r=>r.at),[at(-160_000),at(160_000),at(160_000)]);
 assert.ok(gaps.every(r=>!r.before&&!r.after));
 assert.equal(outsideCheckout([],facts,true,scope).length,3);
});
test("navigation uses nearest unique visible neighbours at most sixty seconds away",()=>{
 assert.equal(marginMs,60_000);
 const a=windowAt(10,-65_000,-60_000),b=windowAt(11,60_000,70_000);
 assert.deepEqual(outsideCheckout([b,a],[sale],true,scope),[{at:sale.at,before:a.id,after:b.id}]);
 assert.deepEqual(outsideCheckout([b,right,a,left],[sale],true,scope),[{at:sale.at,before:left.id,after:right.id}]);
 const ties=outsideCheckout([left,right,{...left,id:uuid(51)},{...right,id:uuid(52)}],[sale],true,scope);
 assert.equal(ties.length,1); assert.ok(!ties[0].before&&!ties[0].after);
 const far=outsideCheckout([windowAt(8,-70_000,-60_001),windowAt(9,60_001,70_000)],[sale],true,{...scope,competitors:[left,right]});
 assert.equal(far.length,1); assert.ok(!far[0].before&&!far[0].after);
});
test("incomplete, malformed, duplicated or out-of-day fiscal data fails closed",()=>{
 assert.deepEqual(outsideCheckout([],[sale],false,scope),[]);
 for(const extra of [sale,{...fact(9),id:""},{...fact(9),at:"bad"},{...fact(9),at:iso(end)},
  {...fact(9),at:iso(start-1)},fact(9,0,"tef","invalid")]){
  assert.deepEqual(outsideCheckout([],[sale,extra],true,scope),[]);
 }
 for(const bad of [{cancellationFromMs:null},{cancellationFromMs:undefined},{cancellationFromMs:center+1},
  {from:iso(start+1),to:iso(end+1)},{to:iso(end-1)},{competitors:[windowAt(9,2,1)]}]){
  assert.deepEqual(outsideCheckout([],[sale],true,{...scope,...bad}),[]);
 }
 assert.deepEqual(outsideCheckout([{...left,id:"bad"}],[sale],true,scope),[]);
 assert.equal(outsideCheckout([],[sale],true,{...scope,cancellationFromMs:center}).length,1);
});

test("review slice clips margins at BRT midnight and at the current instant",()=>{
 assert.deepEqual(reviewSlice(day,start,start,now),{a:start,b:start+60_000});
 assert.deepEqual(reviewSlice(day,now,now,now),{a:now-60_000,b:now});
 assert.deepEqual(reviewSlice(day,end-1,end-1,end+1),{a:end-60_001,b:end-1});
 assert.deepEqual(reviewSlice(day,center,center+480_000,now),{a:center-60_000,b:center+540_000});
 for(const [a,b] of [[start-1,start],[center,center+480_001],[end-1,end],[center,center-1],[now,now+1],[NaN,center]]){
  assert.equal(reviewSlice(day,a,b,now),null);
 }
 assert.equal(reviewSlice("2026-12-29",start-172_800_000,start-172_800_000,now),null);
});

const s={org:uuid(100),site:uuid(101),general:uuid(102),checkout:uuid(103)};
const range={a:center,b:center+60_000};
const base={organization_id:s.org,camera_id:s.checkout,event_id:uuid(110)};
const valid={expires_at:at(1_000_000),deleted_at:null};
const event:Moment={...valid,id:base.event_id,site_id:s.site,organization_id:s.org,camera_id:s.checkout,started_at:at(540),ended_at:at(50_000)};
const photo:Asset={...base,...valid,id:uuid(111),status:"ready",kind:"event_keyframe",captured_at:at(2500),mime_type:"image/jpeg",byte_size:1024};
const mp4:Asset={...photo,id:uuid(112),kind:"preserved_clip",mime_type:"video/mp4",captured_at:null};
const clip:Clip={...base,storage_asset_id:mp4.id,status:"ready",clip_starts_at:at(-2460),clip_ends_at:at(53_000)};
const collect=(events:Moment[],assets:Asset[],clips:Clip[])=>collectContext(s,range,events,assets,clips,now);

test("matches exact clip bounds even if the event starts after the receipt, preserving both angles",()=>{
 const general={...event,id:uuid(115),camera_id:s.general,started_at:at(3000)};
 const view={...photo,id:uuid(116),event_id:general.id,camera_id:s.general,captured_at:at(3100)};
 const result=collect([general,event],[view,photo,mp4],[clip]);
 assert.deepEqual(result.map(v=>v.camera),["Caixa","Geral"]);
 assert.equal(result[0].clipId,mp4.id); assert.equal(result[0].imageId,photo.id);
 assert.equal(result[0].from,center-2460); assert.equal(result[0].to,center+53_000);
 assert.equal(result[1].imageId,view.id); assert.equal(result[1].clipId,undefined);
});
test("records hidden by row-level policies cannot be inferred from related rows",()=>{
 assert.deepEqual(collect([],[mp4,photo],[clip]),[]);
 assert.deepEqual(collect([event],[],[clip]),[]);
 assert.deepEqual(collect([event],[mp4],[]),[]);
 assert.equal(collect([event],[mp4,photo],[])[0].imageId,photo.id);
 assert.equal(collect([event],[mp4,photo],[])[0].clipId,undefined);
});
test("isolates organization, site, camera and event at every join",()=>{
 for(const bad of [{site_id:uuid(201)},{camera_id:uuid(202)},{organization_id:uuid(203)},{id:"invalid"}]){
  assert.deepEqual(collect([{...event,...bad}],[mp4,photo],[clip]),[]);
 }
 for(const bad of [{camera_id:s.general},{organization_id:uuid(204)},{event_id:uuid(205)}]){
  assert.deepEqual(collect([event],[{...mp4,...bad},{...photo,...bad}],[clip]),[]);
  assert.deepEqual(collect([event],[mp4],[{...clip,...bad}]),[]);
 }
 for(const bad of [{org:"org"},{checkout:s.general},{site:"site"}]){
  assert.deepEqual(collectContext({...s,...bad},range,[event],[photo,mp4],[clip],now),[]);
 }
});
test("ready unexpired media and a valid event are both required",()=>{
 for(const bad of [{deleted_at:at(1)},{expires_at:iso(now)},{expires_at:"invalid"}]){
  assert.deepEqual(collect([{...event,...bad}],[photo,mp4],[clip]),[]);
  assert.deepEqual(collect([event],[{...photo,...bad},{...mp4,...bad}],[clip]),[]);
 }
 for(const bad of [{status:"failed"},{byte_size:0},{mime_type:"text/html"},{kind:"preview"},{id:"bad"}]){
  assert.deepEqual(collect([event],[{...photo,...bad},{...mp4,...bad}],[clip]),[]);
 }
 for(const ended_at of [null,at(539),iso(now+1)])assert.deepEqual(collect([{...event,ended_at}],[photo,mp4],[clip]),[]);
});
test("ambiguous and unavailable clips fall back only to scoped frames, without repeating events",()=>{
 const alt={...mp4,id:uuid(119)},video2={...clip,storage_asset_id:alt.id};
 for(const requests of [[clip,video2],[{...clip,status:"failed"}],[{...clip,storage_asset_id:uuid(121)}]]){
  const rows=collect([event,event],[mp4,alt,photo],requests);
  assert.equal(rows.length,1);assert.equal(rows[0].clipId,undefined);assert.equal(rows[0].imageId,photo.id);
 }
});
test("frame dates must be inside both the event and the requested interval",()=>{
 const startPhoto={...photo,id:uuid(125),kind:"analysis_frame",captured_at:at(540)};
 const rows=collect([event],[photo,startPhoto],[]);
 assert.equal(rows[0].from,center+540);assert.equal(rows[0].to,center+2500);assert.equal(rows[0].imageId,startPhoto.id);
 for(const captured_at of [null,at(539),at(50_001),"invalid"])assert.deepEqual(collect([event],[{...photo,captured_at}],[]),[]);
 const long={...event,started_at:at(-10_000),ended_at:at(65_000)};
 assert.deepEqual(collect([long],[{...photo,captured_at:at(-1)},{...photo,captured_at:at(60_001)}],[]),[]);
});
test("a video must overlap the selected range and the event, never just one",()=>{
 for(const [a,b] of [[-10,-1],[0,539],[50_001,52_000],[3000,3000],[5000,4000]]){
  assert.deepEqual(collect([event],[mp4],[{...clip,clip_starts_at:at(a),clip_ends_at:at(b)}]),[]);
 }
 const long={...event,started_at:at(-10_000)};
 assert.deepEqual(collect([long],[mp4],[{...clip,clip_ends_at:at(-1)}]),[]);
 assert.deepEqual(collectContext(s,{a:center,b:now+1},[event],[mp4,photo],[clip],now),[]);
});
test("rejects impossible civil days even if the JS date parser rolls them forward",()=>{
 const normalized=Date.parse("2027-03-02T00:00:00-03:00");
 assert.equal(reviewSlice("2027-02-30",normalized,normalized,normalized+1),null);
 assert.deepEqual(reviewSlice("2027-03-02",normalized,normalized,normalized+1),{a:normalized,b:normalized+1});
});
test("future MP4 bounds reject the video without suppressing a valid still",()=>{
 const future={...clip,clip_ends_at:iso(now+1)};
 assert.deepEqual(collect([event],[mp4],[future]),[]);
 const fallback=collect([event],[mp4,photo],[future]);
 assert.equal(fallback[0].imageId,photo.id);
 assert.equal(fallback[0].clipId,undefined);
});
test("events and clips straddling BRT midnight never attach to a single day",()=>{
 const later=end+120_000, expiry=iso(later+600_000);
 const frame={...photo,captured_at:iso(start+500),expires_at:expiry};
 const media={...mp4,expires_at:expiry};
 const m={...event,started_at:iso(start),ended_at:iso(start+10_000),expires_at:expiry};
 const request={...clip,clip_starts_at:iso(start),clip_ends_at:iso(start+10_000)};
 const first={a:start,b:start+60_000};
 assert.equal(collectContext(s,first,[m],[media,frame],[request],later).length,1);
 assert.deepEqual(collectContext(s,first,[{...m,started_at:iso(start-1)}],[media,frame],[request],later),[]);
 assert.deepEqual(collectContext(s,first,[m],[media],[{...request,clip_starts_at:iso(start-1)}],later),[]);
 const last={a:end-60_000,b:end-1};
 const m2={...m,started_at:iso(end-10_000),ended_at:iso(end-1)};
 const request2={...request,clip_starts_at:m2.started_at,clip_ends_at:m2.ended_at};
 assert.equal(collectContext(s,last,[m2],[media],[request2],later).length,1);
 assert.deepEqual(collectContext(s,last,[{...m2,ended_at:iso(end)}],[media],[request2],later),[]);
 assert.deepEqual(collectContext(s,last,[m2],[media],[{...request2,clip_ends_at:iso(end)}],later),[]);
});
