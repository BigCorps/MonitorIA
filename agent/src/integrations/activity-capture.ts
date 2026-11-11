import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {rm} from "node:fs/promises";
import path from "node:path";
import type {CameraTimeline} from "../v102/timeline.js";
import type {PdvSequenceOutbox} from "./sequence-outbox.js";
import {authorizeIntegrationCapture,type IntegrationCaptureScope} from "./authorization.js";
import {PdvActivitySessions,parseCaptureZone,captureZoneSignature,type ActivityWindow,type CaptureZone} from "./activity-sessions.js";

type Camera={
 id:string;activeProfileId:string|null;monitoringEnabled:boolean;clipEnabled?:boolean;
 integrationCaptureAssignment?:unknown;integrationCaptureZone?:unknown;integrationCaptures?:unknown;
};
type Source=Pick<CameraTimeline,"subscribeIntegration"|"onIntegrationInterrupted"|"integrationSourceSize"|"buildIntegrationClip">;
type Slot=Readonly<{assignment:unknown;zone:unknown}>;
type AuthorizedSlot=Readonly<{key:string;scope:IntegrationCaptureScope;assignment:unknown;zone:CaptureZone;signature:string}>;
type Watch={source:Source;signature:string;scope:IntegrationCaptureScope;detector:PdvActivitySessions;stop:()=>void};

/** A multi-zone config is never silently reduced to a single terminal.
 * Legacy fields are read only when the authenticated server omitted the array.
 * Malformed or duplicated slots fail closed. */
function captureSlots(camera:Camera):readonly Slot[]{
 if(camera.integrationCaptures!==undefined){
  const raw=camera.integrationCaptures;
  if(!Array.isArray(raw)||raw.length<1||raw.length>4)return [];
  const slots:Slot[]=[];
  for(const value of raw){
   if(!value||typeof value!=="object"||Array.isArray(value))return [];
   const item=value as Record<string,unknown>;
   if(Object.keys(item).sort().join(",")!=="assignment,zone")return [];
   slots.push({assignment:item.assignment,zone:item.zone});
  }
  return slots;
 }
 return camera.integrationCaptureAssignment&&camera.integrationCaptureZone
  ?[{assignment:camera.integrationCaptureAssignment,zone:camera.integrationCaptureZone}]:[];
}

/** A queued clip is authorized only for its own camera + zone + terminal.
 * No first-slot fallback, even if another terminal remains valid. */
export function captureAssignmentForSequence(camera:Camera|undefined,expected:IntegrationCaptureScope):unknown{
 if(!camera||camera.id!==expected.cameraId)return null;
 const matches=captureSlots(camera).filter(slot=>{
  if(!slot.assignment||typeof slot.assignment!=="object"||Array.isArray(slot.assignment))return false;
  const a=slot.assignment as Partial<IntegrationCaptureScope>;
  return a.cameraId===expected.cameraId&&a.organizationId===expected.organizationId&&
   a.zoneId===expected.zoneId&&a.branchId===expected.branchId&&a.terminalId===expected.terminalId;
 });
 return matches.length===1?matches[0]!.assignment:null;
}

/** One decoded timeline per physical camera, up to four independently authorized
 * PDV zones. No zone can borrow another terminal's authorization or evidence. */
export class PdvActivityCaptureManager{
 private watches=new Map<string,Watch>();
 private pending:{window:ActivityWindow;key:string;cameraId:string;signature:string}[]=[];
 private history=new Map<string,number[]>();
 private lastBySlot=new Map<string,number>();
 private building=false;
 readonly metrics={captured:0,droppedBackpressure:0,droppedRateLimit:0,droppedAuthorization:0,limited:0,failed:0};
 constructor(private readonly dependencies:{cameraFor:(id:string)=>Camera|undefined;sourceFor:(id:string)=>Source|null;outbox:()=>Promise<PdvSequenceOutbox>;enabled:()=>boolean;now?:()=>number}){}

 private resolveAll(camera:Camera):AuthorizedSlot[]{
  if(!camera.monitoringEnabled||camera.clipEnabled!==true||!camera.activeProfileId)return [];
  const slots=captureSlots(camera);
  if(slots.length===0)return [];
  const valid:AuthorizedSlot[]=[];
  const zoneIds=new Set<string>(),terminals=new Set<string>();
  for(const slot of slots){
   const a=slot.assignment as (Partial<IntegrationCaptureScope>&{maxGapMs?:number})|null;
   if(!a||typeof a!=="object"||typeof a.organizationId!=="string"||
      typeof a.zoneId!=="string"||typeof a.branchId!=="string"||typeof a.terminalId!=="string")return [];
   const scope={organizationId:a.organizationId,cameraId:camera.id,zoneId:a.zoneId,branchId:a.branchId,terminalId:a.terminalId};
   const auth=authorizeIntegrationCapture({enabled:this.dependencies.enabled(),authenticatedAssignment:slot.assignment,
    expected:scope,source:{temporalVideo:true,maximumGapMs:250},nowMs:(this.dependencies.now??Date.now)()});
   const zone=parseCaptureZone(slot.zone,scope.zoneId,camera.activeProfileId);
   if(!auth.allowed||!zone||zoneIds.has(scope.zoneId)||terminals.has(scope.terminalId.toUpperCase()))return [];
   zoneIds.add(scope.zoneId);terminals.add(scope.terminalId.toUpperCase());
   const key=camera.id+"|"+scope.zoneId+"|"+scope.terminalId.toUpperCase();
   valid.push({key,scope,zone,assignment:slot.assignment,signature:JSON.stringify(scope)+captureZoneSignature(zone)});
  }
  return valid;
 }

 async sync(cameras:readonly Camera[]){
  if(!this.dependencies.enabled()){this.stop();return;}
  const now=(this.dependencies.now??Date.now)();
  for(const [id,values] of this.history){
   const recent=values.filter(t=>now-t<3600000);
   if(recent.length)this.history.set(id,recent);else this.history.delete(id);
  }
  for(const [key,last] of this.lastBySlot)if(now-last>=3600000)this.lastBySlot.delete(key);

  const desired=new Map<string,{cameraId:string;source:Source;slot:AuthorizedSlot}>();
  for(const camera of cameras){
   const slots=this.resolveAll(camera);
   if(!slots.length)continue;
   const source=this.dependencies.sourceFor(camera.id);
   if(!source)continue;
   for(const slot of slots)desired.set(slot.key,{cameraId:camera.id,source,slot});
  }
  for(const [key,watch] of this.watches){
   const next=desired.get(key);
   if(!next||next.source!==watch.source||next.slot.signature!==watch.signature){
    watch.stop();this.watches.delete(key);
   }
  }
  for(const [key,{cameraId,source,slot}] of desired){
   if(this.watches.has(key)||this.watches.size>=4)continue;
   const geometry=await source.integrationSourceSize().catch(()=>null);
   if(!geometry||!this.dependencies.enabled())continue;
   const detector=new PdvActivitySessions(slot.zone,geometry,window=>this.queue(cameraId,key,slot.signature,window));
   let unsubscribe=()=>{},uninterrupted=()=>{};
   const release=()=>{
    detector.interrupt();unsubscribe();uninterrupted();
    if(this.watches.get(key)?.detector===detector)this.watches.delete(key);
   };
   unsubscribe=source.subscribeIntegration(frame=>{
    const current=this.dependencies.cameraFor(cameraId);
    const valid=current?this.resolveAll(current).find(entry=>entry.key===key):null;
    if(!valid||valid.signature!==slot.signature||!this.dependencies.enabled()||frame.generation!==geometry.generation){
     release();return;
    }
    detector.observe(frame);
   });
   uninterrupted=source.onIntegrationInterrupted(release);
   this.watches.set(key,{source,signature:slot.signature,scope:slot.scope,detector,stop:release});
  }
 }

 private queue(cameraId:string,key:string,signature:string,window:ActivityWindow){
  const now=(this.dependencies.now??Date.now)();
  const history=(this.history.get(cameraId)??[]).filter(t=>now-t<3600000);
  const last=this.lastBySlot.get(key);
  // Keep the historical 12-windows-per-physical-camera hourly quota. Apply
  // the 60-second cooldown per terminal so simultaneous distinct PDVs can work.
  if(history.length>=12||(last!==undefined&&now-last<60000)){this.metrics.droppedRateLimit++;return;}
  if(this.pending.length>=2||!this.dependencies.enabled()){this.metrics.droppedBackpressure++;return;}
  history.push(now);this.history.set(cameraId,history);this.lastBySlot.set(key,now);
  this.pending.push({window,key,cameraId,signature});
 }

 async drain(){
  if(this.building||!this.dependencies.enabled())return;
  const job=this.pending.shift();if(!job)return;
  this.building=true;let built:{path:string}|null=null;
  try{
   const camera=this.dependencies.cameraFor(job.cameraId);
   const current=camera?this.resolveAll(camera).find(slot=>slot.key===job.key):null;
   const watch=this.watches.get(job.key);
   if(!current||current.signature!==job.signature||!watch||watch.signature!==job.signature){
    this.metrics.droppedAuthorization++;return;
   }
   const duration=(Date.parse(job.window.endedAt)-Date.parse(job.window.startedAt))/1000;
   if(!(duration>0&&duration<=200))return;
   built=await watch.source.buildIntegrationClip({requestId:job.window.sessionId,eventId:job.window.sessionId,
    clipStartsAt:job.window.startedAt,clipEndsAt:job.window.endedAt,durationSeconds:duration});
   const updatedCamera=this.dependencies.cameraFor(job.cameraId);
   const updated=updatedCamera?this.resolveAll(updatedCamera).find(slot=>slot.key===job.key):null;
   if(!updated||updated.signature!==job.signature){this.metrics.droppedAuthorization++;return;}
   const h=createHash("sha256");for await(const b of createReadStream(built.path))h.update(b);
   const result=await (await this.dependencies.outbox()).enqueue({enabled:this.dependencies.enabled(),
    authenticatedAssignment:updated.assignment,expected:updated.scope,sessionId:job.window.sessionId,
    startedAt:job.window.startedAt,endedAt:job.window.endedAt,filePath:built.path,sha256:h.digest("hex")});
   if(result.status==="queued")this.metrics.captured++;
   else if(result.status==="limited")this.metrics.limited++;
   else this.metrics.droppedAuthorization++;
  }catch{this.metrics.failed++;}
  finally{
   if(built&&path.basename(built.path)==="clip.mp4"&&path.basename(path.dirname(built.path))===job.window.sessionId)
    await rm(path.dirname(built.path),{recursive:true,force:true}).catch(()=>undefined);
   this.building=false;
  }
 }
 stop(){for(const watch of this.watches.values())watch.stop();this.watches.clear();this.pending=[];}
 snapshot(){return {...this.metrics,watching:this.watches.size,queued:this.pending.length,building:this.building,
  activityFrames:[...this.watches.values()].reduce((n,w)=>n+w.detector.metrics.frames,0),
  activityProcessingWallMs:[...this.watches.values()].reduce((n,w)=>n+w.detector.metrics.processingMs,0)};}
}
