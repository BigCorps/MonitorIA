// Focused PR115 proofs (no agent behavior change): one zone revoked while the
// other keeps capturing, and durable retries that never change identities.
import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';
import {PdvActivityCaptureManager} from '../agent/src/integrations/activity-capture';
import {resolveIntegrationCaptures,assignmentForCapture} from '../agent/src/integrations/capture-selection';
import {PdvSequenceOutbox} from '../agent/src/integrations/sequence-outbox';
import {uploadPdvSequence} from '../agent/src/integrations/sequence-upload';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const IDEAL='FC77706E2048',LIFE='8CFE728B0857';
const start=Date.now();const polygon=(left:number,right:number)=>[{x:left,y:0},{x:right,y:0},{x:right,y:1},{x:left,y:1}];
function slot(n:number){return {assignment:{contractVersion:1,integrationId:id(1),organizationId:id(1),cameraId:id(2),zoneId:id(n),branchId:'37766',terminalId:n===3?IDEAL:LIFE,enabled:true,validFrom:new Date(start-1000).toISOString(),expiresAt:new Date(start+3600000).toISOString(),capabilities:['pdv_temporal_v1'],consentReference:'test-only',maxGapMs:500},zone:{version:1,zoneId:id(n),profileId:id(2),polygon:n===3?polygon(0,.45):polygon(.55,1)}};}
function camera(){return {id:id(2),activeProfileId:id(2),monitoringEnabled:true,clipEnabled:true,integrationCaptures:[slot(3),slot(4)]};}

test('revoking LIFE keeps IDEAL capturing new windows on the same decoder; LIFE never re-opens or borrows IDEAL',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'linux-revoke-continue-'));let now=start,geometries=0;const c=camera(),callbacks=new Set<(f:any)=>void>(),queued:any[]=[];
 const source={subscribeIntegration:(f:any)=>{callbacks.add(f);return()=>callbacks.delete(f);},onIntegrationInterrupted:()=>()=>{},integrationSourceSize:async()=>{geometries++;return {width:160,height:90,generation:1};},buildIntegrationClip:async(r:any)=>{const dir=path.join(root,r.requestId);await mkdir(dir);const file=path.join(dir,'clip.mp4');await writeFile(file,'synthetic');return {path:file};}};
 const manager=new PdvActivityCaptureManager({platform:'linux',enabled:()=>true,now:()=>now,cameraFor:k=>k===c.id?c:undefined,sourceFor:()=>source as any,outbox:async()=>({enqueue:async(v:any)=>{queued.push(v);return {status:'queued'};}} as any)});
 const emit=(offset:number)=>{for(let ms=0;ms<=14500;ms+=250){const bytes=new Uint8Array(160*90).fill(100);if(ms>=3250&&ms<=5000)for(let y=10;y<45;y++)for(const [lo,hi] of [[10,60],[100,145]])for(let x=lo!;x<hi!;x++)bytes[y*160+x]=ms%500?230:20;for(const cb of [...callbacks])cb({capturedAt:new Date(start+offset+ms).toISOString(),bytes,generation:1,monotonicMs:offset+ms});}};
 try{
  await manager.sync([c]);assert.equal(callbacks.size,2);
  c.integrationCaptures=c.integrationCaptures.filter(s=>s.assignment.terminalId===IDEAL);await manager.sync([c]);
  assert.equal(manager.snapshot().watching,1);assert.equal(callbacks.size,1,'only the IDEAL consumer remains subscribed');assert.equal(geometries,1,'surviving zone is not re-subscribed or re-probed');
  for(let round=0;round<3;round++){now=start+round*61000;emit(round*61000);await manager.drain();}
  assert.equal(queued.length,3,JSON.stringify(manager.snapshot()));
  assert.ok(queued.every(v=>v.expected.terminalId===IDEAL&&v.authenticatedAssignment.terminalId===IDEAL&&v.expected.zoneId===id(3)));
  assert.equal(new Set(queued.map(v=>v.sessionId)).size,3);assert.equal(manager.snapshot().droppedAuthorization,0);
 }finally{manager.stop();await rm(root,{recursive:true,force:true});}
});

test('durable dual-terminal retries keep session ID, evidence IDs, offsets and terminal identical across failure and restart',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'linux-retry-identity-'));let now=start;const c=camera();
 try{
  const media=path.join(root,'clip.mp4');
  execFileSync(process.env.MONITORIA_FFMPEG_PATH||'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc=size=160x90:rate=10:duration=12','-c:v','mpeg4','-q:v','8',media],{timeout:20000});
  const bytes=execFileSync('cat',[media]);const sha=createHash('sha256').update(bytes).digest('hex');
  const bodies:{session:string;terminal:string;zone:string;ids:string[];offsets:number[];imagesSha:string}[]=[];let failNext=2;
  const upload=(input:any)=>uploadPdvSequence(input,{nowMs:()=>now,send:(async(_b:any,_t:any,_p:any,req:any)=>{const body=JSON.parse(req.body);bodies.push({session:body.sequence.sessionId,terminal:body.sequence.terminalId,zone:body.sequence.zoneId,ids:body.sequence.frames.map((f:any)=>f.evidenceId),offsets:body.sequence.frames.map((f:any)=>f.offsetMs),imagesSha:createHash('sha256').update(JSON.stringify(body.images)).digest('hex')});if(failNext>0){failNext--;return {ok:false};}return {ok:true};}) as any});
  const queueDir=path.join(root,'queue');const selections=resolveIntegrationCaptures(c,true,start,'linux');assert.equal(selections.length,2);
  const q1=new PdvSequenceOutbox(queueDir,{now:()=>now,upload});
  for(const [i,s] of selections.entries())assert.equal((await q1.enqueue({enabled:true,authenticatedAssignment:s.assignment,expected:s.scope,sessionId:id(20+i),startedAt:new Date(start).toISOString(),endedAt:new Date(start+12000).toISOString(),filePath:media,sha256:sha})).status,'queued');
  // Re-enqueue of the same session is idempotent, and changing its terminal is a conflict, never a second item.
  assert.equal((await q1.enqueue({enabled:true,authenticatedAssignment:selections[0]!.assignment,expected:selections[0]!.scope,sessionId:id(20),startedAt:new Date(start).toISOString(),endedAt:new Date(start+12000).toISOString(),filePath:media,sha256:sha})).status,'queued');
  assert.equal((await q1.enqueue({enabled:true,authenticatedAssignment:selections[1]!.assignment,expected:selections[1]!.scope,sessionId:id(20),startedAt:new Date(start).toISOString(),endedAt:new Date(start+12000).toISOString(),filePath:media,sha256:sha})).status,'conflict');
  assert.equal((await readdir(queueDir)).length,2);
  const context={enabled:true,apiBaseUrl:'https://synthetic.invalid',agentToken:'synthetic-never-sent',assignmentFor:(_c:string,e:any)=>assignmentForCapture(c,e,'linux')};
  assert.equal((await q1.drain(context)).status,'unavailable');assert.equal((await q1.drain(context)).status,'unavailable');
  const q2=new PdvSequenceOutbox(queueDir,{now:()=>now,upload});assert.equal((await q2.drain(context)).status,'idle','persisted backoff survives restart');
  now+=31000;assert.equal((await q2.drain(context)).status,'submitted');assert.equal((await q2.drain(context)).status,'submitted');assert.deepEqual(await readdir(queueDir),[]);
  assert.equal(bodies.length,4);
  for(const session of [id(20),id(21)]){
   const attempts=bodies.filter(b=>b.session===session);assert.equal(attempts.length,2,'one failed + one successful attempt per session');
   assert.deepEqual(attempts[0],attempts[1],'retry body identity (session, terminal, zone, evidence IDs, offsets, image bytes) is stable');
   assert.ok(attempts[0]!.ids.length>4&&attempts[0]!.ids.length<=64,`PDV sequence uses 5..64 images, got ${attempts[0]!.ids.length}`);
  }
  assert.deepEqual(bodies.filter(b=>b.session===id(20)).map(b=>b.terminal),[IDEAL,IDEAL]);
  assert.deepEqual(bodies.filter(b=>b.session===id(21)).map(b=>b.terminal),[LIFE,LIFE]);
  assert.equal(new Set(bodies.flatMap(b=>b.ids)).size,bodies[0]!.ids.length,'evidence IDs are content-derived (media SHA + frame index), never random per attempt; server storage paths are namespaced by session');
 }finally{await rm(root,{recursive:true,force:true});}
});
