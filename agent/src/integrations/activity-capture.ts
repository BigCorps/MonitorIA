import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {rm} from "node:fs/promises";
import path from "node:path";
import type {CameraTimeline} from "../v102/timeline.js";
import type {PdvSequenceOutbox} from "./sequence-outbox.js";
import type {IntegrationCaptureScope} from "./authorization.js";
import {resolveIntegrationCaptures,type CaptureCamera as Camera,type CaptureSelection} from "./capture-selection.js";
import {PdvActivitySessions,type ActivityWindow} from "./activity-sessions.js";
type Source=Pick<CameraTimeline,"subscribeIntegration"|"onIntegrationInterrupted"|"integrationSourceSize"|"buildIntegrationClip">;
type Watch={source:Source;signature:string;scope:IntegrationCaptureScope;detector:PdvActivitySessions;stop:()=>void};
/** Legacy capture remains singular; Linux can run bounded per-zone consumers
 * on the same camera timeline, with one build in progress globally. The shared
 * camera window cap does not multiply with zones. Upload limits are independent of the
 * server upload budget. No network calls or image interpretation from callbacks. */
export class PdvActivityCaptureManager{
 private watches=new Map<string,Watch>();private pending:{window:ActivityWindow;cameraId:string;key:string;signature:string}[]=[];
 private history=new Map<string,number[]>();private cameraHistory=new Map<string,number[]>();private building=false;
 readonly metrics={captured:0,droppedBackpressure:0,droppedRateLimit:0,droppedAuthorization:0,limited:0,failed:0};
 constructor(private readonly dependencies:{cameraFor:(id:string)=>Camera|undefined;sourceFor:(id:string)=>Source|null;outbox:()=>Promise<PdvSequenceOutbox>;enabled:()=>boolean;now?:()=>number;platform?:NodeJS.Platform}){}
 private selections(camera:Camera){return resolveIntegrationCaptures(camera,this.dependencies.enabled(),(this.dependencies.now??Date.now)(),this.dependencies.platform??process.platform);}
 private resolve(camera:Camera,key:string){return this.selections(camera).find(x=>x.key===key)??null;}
 async sync(cameras:readonly Camera[]){
  if(!this.dependencies.enabled()){this.stop();return;}
  const now=(this.dependencies.now??Date.now)();for(const history of [this.history,this.cameraHistory])for(const [id,values] of history){const recent=values.filter(t=>now-t<3600000);if(recent.length)history.set(id,recent);else history.delete(id);}
  const desired=new Map<string,{camera:Camera;valid:CaptureSelection;source:Source}>();
  for(const camera of cameras){const selections=this.selections(camera),source=selections.length?this.dependencies.sourceFor(camera.id):null;if(source&&desired.size+selections.length<=4)for(const valid of selections)desired.set(valid.key,{camera,valid,source});}
  for(const [key,w] of this.watches){const next=desired.get(key);if(!next||next.source!==w.source||next.valid.signature!==w.signature){w.stop();this.watches.delete(key);}}
  const geometries=new Map<Source,Awaited<ReturnType<Source['integrationSourceSize']>>>();
  for(const [key,{camera,valid,source}] of desired){
   if(this.watches.has(key)||this.watches.size>=4)continue;
   let geometry=geometries.get(source);if(!geometry){geometry=await source.integrationSourceSize();if(geometry)geometries.set(source,geometry);}
   const fresh=this.dependencies.cameraFor(camera.id);
   if(!geometry||!fresh||!this.dependencies.enabled()||this.resolve(fresh,key)?.signature!==valid.signature)continue;
   const detector=new PdvActivitySessions(valid.zone,geometry,window=>this.queue(camera.id,key,valid.signature,window,valid.multi));
   const unsubscribe=source.subscribeIntegration(frame=>{
    const current=this.dependencies.cameraFor(camera.id),permission=current?this.resolve(current,key):null;
    if(!permission||permission.signature!==valid.signature||!this.dependencies.enabled()){detector.interrupt();return;}
    if(frame.generation!==geometry.generation){detector.interrupt();unsubscribe();uninterrupted();this.watches.delete(key);return;}
    detector.observe(frame);
   });
   const uninterrupted=source.onIntegrationInterrupted(()=>{detector.interrupt();unsubscribe();uninterrupted();this.watches.delete(key);});
   this.watches.set(key,{source,signature:valid.signature,scope:valid.scope,detector,stop:()=>{unsubscribe();uninterrupted();detector.interrupt();}});
  }
 }
 private queue(cameraId:string,key:string,signature:string,window:ActivityWindow,multi:boolean){
  const now=(this.dependencies.now??Date.now)(),history=(this.history.get(key)??[]).filter(t=>now-t<3600000);
  const cameraHistory=(this.cameraHistory.get(cameraId)??[]).filter(t=>now-t<3600000);
  if(cameraHistory.length>=12||history.length&&now-history.at(-1)!<60000){this.metrics.droppedRateLimit++;return;}
  if(this.pending.length>=(multi?4:1)||!this.dependencies.enabled()){this.metrics.droppedBackpressure++;return;}
  history.push(now);this.history.set(key,history);cameraHistory.push(now);this.cameraHistory.set(cameraId,cameraHistory);this.pending.push({window,cameraId,key,signature});
 }
 async drain(){
  if(this.building||!this.dependencies.enabled())return;
  const job=this.pending.shift();if(!job)return;this.building=true;let built:{path:string}|null=null;
  try{
   const camera=this.dependencies.cameraFor(job.cameraId),current=camera?this.resolve(camera,job.key):null,watch=this.watches.get(job.key);
   if(!camera||!current||current.signature!==job.signature||!watch||watch.signature!==job.signature){this.metrics.droppedAuthorization++;return;}
   const duration=(Date.parse(job.window.endedAt)-Date.parse(job.window.startedAt))/1000;
   if(!(duration>0&&duration<=200))return;
   built=await watch.source.buildIntegrationClip({requestId:job.window.sessionId,eventId:job.window.sessionId,clipStartsAt:job.window.startedAt,clipEndsAt:job.window.endedAt,durationSeconds:duration});
   const updatedCamera=this.dependencies.cameraFor(job.cameraId),updated=updatedCamera?this.resolve(updatedCamera,job.key):null;
   if(!updatedCamera||!updated||updated.signature!==job.signature){this.metrics.droppedAuthorization++;return;}
   const h=createHash("sha256");for await(const b of createReadStream(built.path))h.update(b);
   const result=await (await this.dependencies.outbox()).enqueue({enabled:this.dependencies.enabled(),authenticatedAssignment:updated.assignment,expected:updated.scope,sessionId:job.window.sessionId,startedAt:job.window.startedAt,endedAt:job.window.endedAt,filePath:built.path,sha256:h.digest("hex")});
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
