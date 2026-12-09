import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {parseTemporalZone,maskTemporalZoneImage,sameTemporalZone,resolveTemporalZone,combineTemporalZones} from "../src/pdv-legal/temporal-zone";
import {processPdvTemporalSession,temporalVisualDigest,type StoredTemporalVisual,type TemporalSessionDependencies} from "../src/pdv-legal/temporal-session-executor";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const square=[{x:.25,y:.25},{x:.75,y:.25},{x:.75,y:.75},{x:.25,y:.75}];
const zone=parseTemporalZone(id(1),id(2),square);
const sequence={version:1 as const,organizationId:id(3),cameraId:id(4),sessionId:id(5),zoneId:id(2),branchId:"37766",terminalId:"8CFE728B0857",startedAt:"2030-01-01T12:00:00Z",endedAt:"2030-01-01T12:00:01Z",clock:{status:"unverified" as const,offsetSeconds:0,uncertaintyMs:null},coverage:{sessionComplete:false,maximumGapMs:1000},frames:[{evidenceId:id(6),sequence:0,offsetMs:0},{evidenceId:id(7),sequence:1,offsetMs:1000}]};
test("authorized polygon preserves inside pixels and makes all outside pixels exactly black",async()=>{
 const original=await sharp({create:{width:32,height:24,channels:3,background:{r:220,g:40,b:70}}}).jpeg().toBuffer();
 const masked=await maskTemporalZoneImage(original,zone);
 const {data,info}=await sharp(masked).raw().toBuffer({resolveWithObject:true});
 assert.equal(info.width,32);assert.equal(info.height,24);assert.ok(masked.length<=262144);
 for(let y=0;y<24;y++)for(let x=0;x<32;x++){
  const pixel=[...data.subarray((y*32+x)*3,(y*32+x+1)*3)];
  if(x>=8&&x<24&&y>=6&&y<18)assert.ok(pixel[0]!>200);else assert.deepEqual(pixel,[0,0,0]);
 }
});
test("degenerate, crossing, foreign context and aborted masks fail closed",async()=>{
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:0},{x:.5,y:0}]));
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:1},{x:0,y:1},{x:1,y:0}]));
 assert.throws(()=>parseTemporalZone(id(1),id(2),[{x:-1,y:0},{x:1,y:0},{x:0,y:1}]));
 const original=await sharp({create:{width:16,height:16,channels:3,background:"red"}}).jpeg().toBuffer();
 await assert.rejects(maskTemporalZoneImage(original,{...zone,context:{...zone.context,polygonHash:"a".repeat(64)}}));
 await assert.rejects(maskTemporalZoneImage(original,zone,AbortSignal.abort()));
 assert.equal(sameTemporalZone(zone.context,parseTemporalZone(id(8),id(2),square).context),false);
 assert.equal(sameTemporalZone(zone.context,parseTemporalZone(id(1),id(2),[{x:0,y:0},{x:1,y:0},{x:1,y:1}]).context),false);
});
test("zone resolver is tenant/camera/active-profile scoped and rejects malformed database polygon",async()=>{
 const reads:{table:string;filters:Record<string,unknown>}[]=[];
 const admin={from(table:string){const filters:Record<string,unknown>={};reads.push({table,filters});const query={select(){return query;},eq(k:string,v:unknown){filters[k]=v;return query;},abortSignal(){return query;},async maybeSingle(){return {error:null,data:table==="camera_zones"?{camera_profile_id:id(1),polygon:[{x:2,y:0},{x:1,y:0},{x:1,y:1}]}:{id:id(1)}};}};return query;}};
 assert.equal(await resolveTemporalZone(admin as never,sequence),null);
 assert.equal(reads[0]!.filters.organization_id,sequence.organizationId);assert.equal(reads[0]!.filters.id,sequence.zoneId);
 assert.equal(reads[1]!.filters.camera_id,sequence.cameraId);assert.equal(reads[1]!.filters.organization_id,sequence.organizationId);assert.equal(reads[1]!.filters.is_active,true);
});
test("changed or missing zone proof cannot reuse stored observations or call provider",async()=>{
 let calls=0;
 const visual:StoredTemporalVisual={version:1,digest:temporalVisualDigest(sequence),sequence,zoneContext:zone.context,analysis:{status:"inconclusive",result:null,reason:"timeout",usage:{status:"unknown",provider:"deepinfra",model:"test",responseId:null,inputTokens:null,cachedInputTokens:null,outputTokens:null,latencyMs:1,providerCalls:1,estimatedCostUsd:null}}};
 const deps:TemporalSessionDependencies={enabled:true,zoneContext:parseTemporalZone(id(8),id(2),square).context,authorize:async()=>true,storage:{loadVisual:async()=>visual,claim:async()=>null,commitVisual:async()=>false,recordFailure:async()=>{}},resolveFrames:async()=>[],analyze:async()=>{calls++;return visual.analysis;}};
 assert.equal((await processPdvTemporalSession(sequence,deps)).status,"unavailable");assert.equal(calls,0);
 assert.equal((await processPdvTemporalSession(sequence,{...deps,zoneContext:zone.context})).status,"reused");
 assert.equal((await processPdvTemporalSession(sequence,{...deps,storage:{...deps.storage,loadVisual:async()=>({...visual,zoneContext:undefined})}})).status,"unavailable");
});
test("invalid masking input stops the executor before any provider invocation",async()=>{
 let calls=0;
 const now=Date.now();
 const deps:TemporalSessionDependencies={enabled:true,zoneContext:zone.context,authorize:async()=>true,
  storage:{loadVisual:async()=>null,claim:async()=>({token:id(9),deadline:new Date(now+60000).toISOString()}),commitVisual:async()=>false,recordFailure:async()=>{}},
  resolveFrames:async()=>{await maskTemporalZoneImage(Buffer.alloc(16),{...zone,polygon:[{x:0,y:0},{x:1,y:0},{x:.5,y:0}]});return [];},
  analyze:async()=>{calls++;throw new Error("must not call");}};
 assert.equal((await processPdvTemporalSession(sequence,deps)).status,"unavailable");assert.equal(calls,0);
});

test("shared mask preserves only the two surfaces; the divider stays black",async()=>{
 const left=parseTemporalZone(id(1),id(2),[{x:.125,y:.25},{x:.375,y:.25},{x:.375,y:.75},{x:.125,y:.75}]);
 const right=parseTemporalZone(id(1),id(9),[{x:.625,y:.25},{x:.875,y:.25},{x:.875,y:.75},{x:.625,y:.75}]);
 const combined=combineTemporalZones(left,right);
 assert.equal(combined.context.zoneId,left.context.zoneId);
 assert.equal(sameTemporalZone(combined.context,left.context),false);
 const image=await sharp({create:{width:32,height:24,channels:3,background:"red"}}).jpeg().toBuffer();
 const {data}=await sharp(await maskTemporalZoneImage(image,combined)).raw().toBuffer({resolveWithObject:true});
 for(let y=0;y<24;y++)for(let x=0;x<32;x++){
  const pixel=[...data.subarray((y*32+x)*3,(y*32+x+1)*3)];
  if(y>=6&&y<18&&((x>=4&&x<12)||(x>=20&&x<28)))assert.ok(pixel[0]!>200);
  else assert.deepEqual(pixel,[0,0,0]);
 }
 await assert.rejects(maskTemporalZoneImage(image,{...combined,additionalPolygons:[]}));
 assert.throws(()=>combineTemporalZones(left,parseTemporalZone(id(8),id(9),square)));
});

test("local counter crop magnifies the authorized region without leaking outside pixels",async()=>{
 const image=await sharp({create:{width:80,height:60,channels:3,background:"red"}}).jpeg().toBuffer();
 const triangular=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.75,y:.25},{x:.25,y:.75}]);
 const original=await sharp(await maskTemporalZoneImage(image,triangular)).raw().toBuffer({resolveWithObject:true});
 const cropped=await sharp(await maskTemporalZoneImage(image,triangular,undefined,262144,true)).raw().toBuffer({resolveWithObject:true});
 assert.equal(cropped.info.width,40);assert.equal(cropped.info.height,30);
 for(let y=0;y<30;y++)for(let x=0;x<40;x++){
  const a=(y*40+x)*3,b=((y+15)*80+x+20)*3;
  assert.deepEqual(cropped.data.subarray(a,a+3),original.data.subarray(b,b+3));
 }
 assert.deepEqual([...cropped.data.subarray(-3)],[0,0,0]);
 assert.ok(cropped.data[0]!>200);
});

test("native focused checkout preserves fine source pixels and exact mask before integer zoom",async()=>{
 const width=1600,height=1000;
 const raw=Buffer.alloc(width*height*3);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const p=(y*width+x)*3;
  // Outside the checkout bounding box: a distinctive foreign color.
  if(x<400||x>=560||y<250||y>=450){raw[p+1]=255;continue;}
  raw[p]=(x+y)%2===0?255:0;raw[p+2]=(x+y)%2===0?0:255;
 }
 const input=await sharp(raw,{raw:{width,height,channels:3}}).png().toBuffer();
 const triangle=parseTemporalZone(id(1),id(2),[{x:.25,y:.25},{x:.35,y:.25},{x:.25,y:.45}]);
 const focused=await maskTemporalZoneImage(input,triangle,undefined,96*1024,true,true);
 const image=await sharp(focused).raw().toBuffer({resolveWithObject:true});
 assert.equal(image.info.width,480);assert.equal(image.info.height,600);
 assert.ok(focused.length<=96*1024);
 // Distinct adjacent native pixels survive; no artificial detail generation.
 assert.deepEqual([...image.data.subarray(0,3)],[255,0,0]);
 assert.deepEqual([...image.data.subarray(9,12)],[0,0,255]);
 assert.deepEqual([...image.data.subarray(-3)],[0,0,0]);
 for(let i=1;i<image.data.length;i+=3)assert.equal(image.data[i],0);
 await assert.rejects(maskTemporalZoneImage(input,{...triangle,context:{...triangle.context,polygonHash:"f".repeat(64)}},undefined,96*1024,true,true));
 await assert.rejects(maskTemporalZoneImage(input,triangle,AbortSignal.abort(),96*1024,true,true));
});
