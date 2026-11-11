import test from "node:test";import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm,access} from "node:fs/promises";
import os from "node:os";import path from "node:path";
import {PdvActivityCaptureManager,captureAssignmentForSequence} from "../agent/src/integrations/activity-capture";
const first="00000000-0000-4000-8000-000000000001",second="00000000-0000-4000-8000-000000000002",time=Date.parse("2026-10-28T12:00:00Z");
const polygon=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
function camera(id:string){return {id,activeProfileId:id,monitoringEnabled:true,clipEnabled:true,integrationCaptureAssignment:{contractVersion:1,integrationId:id,organizationId:first,cameraId:id,zoneId:id,branchId:"37766",terminalId:id===first?"8CFE728B0857":"8CFE728B0858",enabled:true,validFrom:new Date(time-1000).toISOString(),expiresAt:new Date(time+300000).toISOString(),capabilities:["pdv_temporal_v1"],consentReference:"ref",maxGapMs:500},integrationCaptureZone:{version:1,zoneId:id,profileId:id,polygon}};}
function frame(ms:number,moving=false){const bytes=new Uint8Array(160*90).fill(100);if(moving)for(let y=10;y<45;y++)for(let x=10;x<60;x++)bytes[y*160+x]=ms%500?230:20;return {capturedAt:new Date(time+ms).toISOString(),bytes,generation:1,monotonicMs:ms};}
async function fixture(){const root=await mkdtemp(path.join(os.tmpdir(),"pdv-activity-manager-"));let enabled=true,now=time,builds=0,queued=0;
 const cameras=[camera(first),camera(second)],sources=new Map(cameras.map(c=>{const callbacks=new Set<(f:any)=>void>(),interrupts=new Set<()=>void>();return [c.id,{callbacks,interrupts,subscribeIntegration:(f:any)=>{callbacks.add(f);return ()=>callbacks.delete(f);},onIntegrationInterrupted:(f:any)=>{interrupts.add(f);return ()=>interrupts.delete(f);},integrationSourceSize:async()=>({width:160,height:90,generation:1}),buildIntegrationClip:async(request:any)=>{builds++;assert.equal(request.requestId,request.eventId);const directory=path.join(root,request.requestId);await mkdir(directory);const file=path.join(directory,"clip.mp4");await writeFile(file,"synthetic local video");return {path:file};}}];}));
 const manager=new PdvActivityCaptureManager({enabled:()=>enabled,cameraFor:id=>cameras.find(c=>c.id===id),sourceFor:id=>sources.get(id) as any??null,now:()=>now,outbox:async()=>({enqueue:async(input:any)=>{queued++;assert.equal(input.enabled,true);assert.equal(input.expected.cameraId,cameras.find(c=>c.id===input.expected.cameraId)?.id);assert.equal(input.sha256.length,64);await access(input.filePath);return {status:"queued"};}} as any)});
 function emit(id:string,offset=0){const source=sources.get(id)!;for(let t=0;t<=14500;t+=250)for(const cb of source.callbacks)cb(frame(t+offset,t>=3250&&t<=5000));}
 return {root,manager,cameras,sources,emit,setEnabled(v:boolean){enabled=v;},setNow(v:number){now=v;},get builds(){return builds;},get queued(){return queued;}};
}
test("independent concurrent camera windows queue durably and clean temporary clips",async()=>{const f=await fixture();try{await f.manager.sync(f.cameras);f.emit(first);f.emit(second);assert.equal(f.manager.snapshot().queued,2);assert.equal(f.manager.snapshot().droppedBackpressure,0);await f.manager.drain();await f.manager.drain();assert.equal(f.builds,2);assert.equal(f.queued,2);assert.equal(f.manager.snapshot().captured,2);f.emit(first,15000);assert.equal(f.manager.snapshot().droppedRateLimit,1);assert.equal(f.manager.snapshot().queued,0);}finally{f.manager.stop();await rm(f.root,{recursive:true,force:true});}});
test("OFF, expired assignments, edited zones, generation changes and restart cannot carry old activity into a new configuration",async()=>{const f=await fixture();try{f.setEnabled(false);await f.manager.sync(f.cameras);assert.equal(f.sources.get(first)!.callbacks.size,0);f.setEnabled(true);await f.manager.sync(f.cameras);f.emit(first);f.cameras[0]!.integrationCaptureZone={...f.cameras[0]!.integrationCaptureZone,polygon:[{x:0,y:0},{x:.5,y:0},{x:.5,y:1},{x:0,y:1}]};await f.manager.sync(f.cameras);await f.manager.drain();assert.equal(f.builds,0);assert.equal(f.manager.snapshot().droppedAuthorization,1);const source=f.sources.get(first)!;for(const cb of source.callbacks)cb({...frame(15000,true),generation:2});assert.equal(source.callbacks.size,0);f.manager.stop();assert.equal(f.manager.snapshot().queued,0);await f.manager.sync(f.cameras);assert.equal(f.manager.snapshot().queued,0);f.setNow(time+400000);await f.manager.sync(f.cameras);assert.equal(f.manager.snapshot().watching,0);assert.equal(f.queued,0);}finally{f.manager.stop();await rm(f.root,{recursive:true,force:true});}});

test("one physical camera activates two independently authorized PDV zones and never borrows another terminal's capability",async()=>{
 const f=await fixture();
 try{
  const left=f.cameras[0]!,right=f.cameras[1]!;
  const secondAssignment={...right.integrationCaptureAssignment,cameraId:first,terminalId:"FC77706E2048"};
  const secondZone={...right.integrationCaptureZone,profileId:first};
  const multi={
   ...left,integrationCaptureAssignment:undefined,integrationCaptureZone:undefined,
   integrationCaptures:[
    {assignment:left.integrationCaptureAssignment,zone:left.integrationCaptureZone},
    {assignment:secondAssignment,zone:secondZone},
   ],
  };
  f.cameras.splice(0,2,multi as any);
  const firstScope={organizationId:first,cameraId:first,zoneId:first,branchId:"37766",terminalId:"8CFE728B0857"};
  const secondScope={...firstScope,zoneId:second,terminalId:"FC77706E2048"};
  assert.equal(captureAssignmentForSequence(multi,firstScope),left.integrationCaptureAssignment);
  assert.equal(captureAssignmentForSequence(multi,secondScope),secondAssignment);
  assert.equal(captureAssignmentForSequence(multi,{...secondScope,terminalId:"AAAAAAAAAAAA"}),null);
  await f.manager.sync(f.cameras);
  assert.equal(f.manager.snapshot().watching,2);
  assert.equal(f.sources.get(first)!.callbacks.size,2);
  f.emit(first);
  assert.equal(f.manager.snapshot().queued,2);
  await f.manager.drain();
  await f.manager.drain();
  assert.equal(f.builds,2);
  assert.equal(f.queued,2);
  assert.equal(f.manager.snapshot().captured,2);
  multi.integrationCaptures[1]!.assignment={...secondAssignment,terminalId:"8CFE728B0857"};
  await f.manager.sync(f.cameras);
  assert.equal(f.manager.snapshot().watching,0,"duplicated terminal must not silently keep only one zone");
 }finally{f.manager.stop();await rm(f.root,{recursive:true,force:true});}
});
