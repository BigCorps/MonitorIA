import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {rm} from "node:fs/promises";
import path from "node:path";
import type {CameraTimeline} from "../v102/timeline.js";
import type {PdvSequenceOutbox} from "./sequence-outbox.js";
import {authorizeIntegrationCapture,type IntegrationCaptureScope} from "./authorization.js";
import {PdvActivitySessions,parseCaptureZone,captureZoneSignature,type ActivityWindow} from "./activity-sessions.js";
type Camera={id:string;activeProfileId:string|null;monitoringEnabled:boolean;clipEnabled?:boolean;integrationCaptureAssignment?:unknown;integrationCaptureZone?:unknown};
type Source=Pick<CameraTimeline,"subscribeIntegration"|"onIntegrationInterrupted"|"integrationSourceSize"|"buildIntegrationClip">;
type Watch={source:Source;signature:string;scope:IntegrationCaptureScope;detector:PdvActivitySessions;stop:()=>void};
/** One small activity consumer per authorized camera; one bounded pending build
 * and one build in progress globally. Window rate limits are independent of the
 * server upload budget. No network calls or image interpretation from callbacks. */
export class PdvActivityCaptureManager{
 private watches=new Map<string,Watch>();private pending:{window:ActivityWindow;cameraId:string;signature:string}[]=[];
 private history=new Map<string,number[]>();private building=false;
 readonly metrics={captured:0,droppedBackpressure:0,droppedRateLimit:0,droppedAuthorization:0,limited:0,failed:0};
 constructor(private readonly dependencies:{cameraFor:(id:string)=>Camera|undefined;sourceFor:(id:string)=>Source|null;outbox:()=>Promise<PdvSequenceOutbox>;enabled:()=>boolean;now?:()=>number}){}
 private resolve(camera:Camera){
  const a=camera.integrationCaptureAssignment as IntegrationCaptureScope&{maxGapMs:number}|undefined;
  if(!camera.monitoringEnabled||camera.clipEnabled!==true||!camera.activeProfileId||!a)return null;
  const scope={organizationId:a.organizationId,cameraId:camera.id,zoneId:a.zoneId,branchId:a.branchId,terminalId:a.terminalId};
  const auth=authorizeIntegrationCapture({enabled:this.dependencies.enabled(),authenticatedAssignment:a,expected:scope,source:{temporalVideo:true,maximumGapMs:250},nowMs:(this.dependencies.now??Date.now)()});
  const zone=parseCaptureZone(camera.integrationCaptureZone,scope.zoneId,camera.activeProfileId);
  if(!auth.allowed||!zone)return null;
  return {scope,zone,signature:JSON.stringify(scope)+captureZoneSignature(zone)};
 }
 async sync(cameras:readonly Camera[]){
  if(!this.dependencies.enabled()){this.stop();return;}
  const now=(this.dependencies.now??Date.now)();for(const [id,values] of this.history){const recent=values.filter(t=>now-t<3600000);if(recent.length)this.history.set(id,recent);else this.history.delete(id);}
  const ids=new Set(cameras.map(c=>c.id));
  for(const [id,w] of this.watches)if(!ids.has(id)){w.stop();this.watches.delete(id);}
  for(const camera of cameras){
   const valid=this.resolve(camera),source=valid?this.dependencies.sourceFor(camera.id):null,existing=this.watches.get(camera.id);
   if(!valid||!source){existing?.stop();this.watches.delete(camera.id);continue;}
   if(existing?.source===source&&existing.signature===valid.signature)continue;
   existing?.stop();this.watches.delete(camera.id);
   // Strictly bound optional camera decoding consumers as well as build work.
   if(this.watches.size>=4)continue;
   const geometry=await source.integrationSourceSize();if(!geometry||!this.dependencies.enabled())continue;
   const detector=new PdvActivitySessions(valid.zone,geometry,window=>this.queue(camera.id,valid.signature,window));
   const unsubscribe=source.subscribeIntegration(frame=>{
    const current=this.dependencies.cameraFor(camera.id),permission=current?this.resolve(current):null;
    if(!permission||permission.signature!==valid.signature||!this.dependencies.enabled()){detector.interrupt();return;}
    if(frame.generation!==geometry.generation){detector.interrupt();unsubscribe();uninterrupted();this.watches.delete(camera.id);return;}
    detector.observe(frame);
   });
   const uninterrupted=source.onIntegrationInterrupted(()=>{detector.interrupt();unsubscribe();uninterrupted();this.watches.delete(camera.id);});
   this.watches.set(camera.id,{source,signature:valid.signature,scope:valid.scope,detector,stop:()=>{unsubscribe();uninterrupted();detector.interrupt();}});
  }
 }
 private queue(cameraId:string,signature:string,window:ActivityWindow){
  const now=(this.dependencies.now??Date.now)(),history=(this.history.get(cameraId)??[]).filter(t=>now-t<3600000);
  if(history.length>=12||history.length&&now-history.at(-1)!<60000){this.metrics.droppedRateLimit++;return;}
  if(this.pending.length>=1||!this.dependencies.enabled()){this.metrics.droppedBackpressure++;return;}
  history.push(now);this.history.set(cameraId,history);this.pending.push({window,cameraId,signature});
 }
 async drain(){
  if(this.building||!this.dependencies.enabled())return;
  const job=this.pending.shift();if(!job)return;this.building=true;let built:{path:string}|null=null;
  try{
   const camera=this.dependencies.cameraFor(job.cameraId),current=camera?this.resolve(camera):null,watch=this.watches.get(job.cameraId);
   if(!camera||!current||current.signature!==job.signature||!watch||watch.signature!==job.signature){this.metrics.droppedAuthorization++;return;}
   const duration=(Date.parse(job.window.endedAt)-Date.parse(job.window.startedAt))/1000;
   if(!(duration>0&&duration<=200))return;
   built=await watch.source.buildIntegrationClip({requestId:job.window.sessionId,eventId:job.window.sessionId,clipStartsAt:job.window.startedAt,clipEndsAt:job.window.endedAt,durationSeconds:duration});
   const updatedCamera=this.dependencies.cameraFor(job.cameraId),updated=updatedCamera?this.resolve(updatedCamera):null;
   if(!updatedCamera||!updated||updated.signature!==job.signature){this.metrics.droppedAuthorization++;return;}
   const h=createHash("sha256");for await(const b of createReadStream(built.path))h.update(b);
   const result=await (await this.dependencies.outbox()).enqueue({enabled:this.dependencies.enabled(),authenticatedAssignment:updatedCamera.integrationCaptureAssignment,expected:updated.scope,sessionId:job.window.sessionId,startedAt:job.window.startedAt,endedAt:job.window.endedAt,filePath:built.path,sha256:h.digest("hex")});
   if(result.status==="queued")this.metrics.captured++;else if(result.status==="limited")this.metrics.limited++;else this.metrics.droppedAuthorization++;
  }catch{this.metrics.failed++;}
  finally{
   // buildIntegrationClip uses the existing private temp convention. Never
   // remove an arbitrary path supplied by a camera or server response.
   if(built&&path.basename(built.path)==="clip.mp4"&&path.basename(path.dirname(built.path))===job.window.sessionId)await rm(path.dirname(built.path),{recursive:true,force:true}).catch(()=>undefined);
   this.building=false;
  }
 }
 stop(){for(const w of this.watches.values())w.stop();this.watches.clear();this.pending=[];}
 snapshot(){return {...this.metrics,watching:this.watches.size,queued:this.pending.length,building:this.building,activityFrames:[...this.watches.values()].reduce((n,w)=>n+w.detector.metrics.frames,0),activityProcessingWallMs:[...this.watches.values()].reduce((n,w)=>n+w.detector.metrics.processingMs,0)};}
}
