import {createHash,randomUUID} from "node:crypto";
import type {IntegrationTimelineFrame} from "../v102/timeline.js";
import {MOTION_WIDTH as width,MOTION_HEIGHT as height} from "../motion.js";
export type CaptureZone={version:1;zoneId:string;profileId:string;polygon:{x:number;y:number}[]};
export type ActivityWindow={sessionId:string;startedAt:string;endedAt:string;generation:number;reason:"idle"|"gap"|"duration"|"interrupted";purchaseComplete:false;maximumObservedGapMs:number};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
/** Coordinates are authenticated separately from the capture capability. */
export function parseCaptureZone(raw:unknown,zoneId:string,profileId:string):CaptureZone|null{
 if(!raw||typeof raw!=="object")return null;const z=raw as CaptureZone;
 if(Object.keys(z).sort().join(",")!=="polygon,profileId,version,zoneId"||z.version!==1||z.zoneId!==zoneId||z.profileId!==profileId||!uuid.test(zoneId)||!uuid.test(profileId)||!Array.isArray(z.polygon)||z.polygon.length<3||z.polygon.length>24)return null;
 const p=z.polygon;
 if(p.some(v=>!v||Object.keys(v).sort().join(",")!=="x,y"||!Number.isFinite(v.x)||!Number.isFinite(v.y)||v.x<0||v.y<0||v.x>1||v.y>1)||new Set(p.map(v=>`${v.x},${v.y}`)).size!==p.length)return null;
 const cross=(a:typeof p[number],b:typeof a,c:typeof a)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
 const on=(a:typeof p[number],b:typeof a,c:typeof a)=>Math.abs(cross(a,b,c))<1e-12&&c.x>=Math.min(a.x,b.x)&&c.x<=Math.max(a.x,b.x)&&c.y>=Math.min(a.y,b.y)&&c.y<=Math.max(a.y,b.y);
 let area=0;for(let i=0;i<p.length;i++){const a=p[i]!,b=p[(i+1)%p.length]!;area+=a.x*b.y-b.x*a.y;for(let j=i+1;j<p.length;j++){if(j===i+1||(i===0&&j===p.length-1))continue;const c=p[j]!,d=p[(j+1)%p.length]!;if(cross(a,b,c)*cross(a,b,d)<0&&cross(c,d,a)*cross(c,d,b)<0||on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b))return null;}}
 if(Math.abs(area)<.0002)return null;return {version:1,zoneId,profileId,polygon:p.map(v=>({...v}))};
}
export function captureZoneSignature(zone:CaptureZone){return createHash("sha256").update(JSON.stringify(zone)).digest("hex");}
function inside(x:number,y:number,p:CaptureZone["polygon"]){let b=false;for(let i=0,j=p.length-1;i<p.length;j=i++){const a=p[i]!,c=p[j]!;if((a.y>y)!==(c.y>y)&&x<(c.x-a.x)*(y-a.y)/(c.y-a.y)+a.x)b=!b;}return b;}
/** Low-resolution activity only, not a person/product detector. Requires quiet
 * warm-up before opening, fails closed on restarts/gaps, never asserts complete
 * purchase coverage merely because motion stopped. */
export class PdvActivitySessions{
 private indices:number[]=[];private previous:Uint8Array|null=null;
 private last:IntegrationTimelineFrame|null=null;private quietSince:number|null=null;private armed=false;private startRun=0;
 private active:{id:string;start:number;startedAt:number;generation:number;maxGap:number;lastMotion:number}|null=null;
 readonly metrics={frames:0,windows:0,invalidations:0,processingMs:0};
 constructor(zone:CaptureZone,source:{width:number;height:number},private readonly close:(window:ActivityWindow)=>void,private readonly newId:()=>string=randomUUID){
  if(!Number.isInteger(source.width)||!Number.isInteger(source.height)||source.width<2||source.height<2||source.width>16384||source.height>16384)throw new Error("pdv_source_geometry_invalid");
  // Existing shared gray output is letterboxed; map original camera coordinates
  // into that rectangle, never treat padding as part of the authorized zone.
  const scale=Math.min(width/source.width,height/source.height),w=Math.round(source.width*scale),h=Math.round(source.height*scale),left=(width-w)/2,top=(height-h)/2;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)if(x+.5>=left&&x+.5<left+w&&y+.5>=top&&y+.5<top+h&&inside((x+.5-left)/w,(y+.5-top)/h,zone.polygon))this.indices.push(y*width+x);
  if(this.indices.length<16)throw new Error("pdv_zone_too_small");
 }
 private finish(reason:ActivityWindow["reason"]){const a=this.active,last=this.last;this.active=null;this.armed=false;this.quietSince=null;this.startRun=0;
  if(!a||!last)return;const end=Date.parse(last.capturedAt);if(end>a.startedAt){this.metrics.windows++;this.close({sessionId:a.id,startedAt:new Date(a.startedAt).toISOString(),endedAt:last.capturedAt,generation:a.generation,reason,purchaseComplete:false,maximumObservedGapMs:a.maxGap});}}
 interrupt(){this.finish("interrupted");this.metrics.invalidations++;this.last=null;this.previous=null;this.armed=false;this.quietSince=null;}
 observe(frame:IntegrationTimelineFrame){const began=performance.now();try{
  if(frame.bytes.length!==width*height||!Number.isFinite(frame.monotonicMs)||!Number.isFinite(Date.parse(frame.capturedAt))||!Number.isSafeInteger(frame.generation)){this.interrupt();return;}
  this.metrics.frames++;
  const prev=this.last,delta=prev?frame.monotonicMs-prev.monotonicMs:0;
  if(prev&&(frame.generation!==prev.generation||delta<=0||delta>500||Math.abs(Date.parse(frame.capturedAt)-Date.parse(prev.capturedAt)-delta)>500)){
   this.finish("gap");this.metrics.invalidations++;this.previous=null;this.armed=false;this.quietSince=null;this.startRun=0;
  }
  const old=this.previous;this.previous=frame.bytes.slice();this.last=frame;if(!old)return;
  let mean=0;for(const i of this.indices)mean+=frame.bytes[i]!-old[i]!;mean/=this.indices.length;
  let changed=0;for(const i of this.indices)if(Math.abs(frame.bytes[i]!-old[i]!-mean)>=18)changed++;
  const moving=changed/this.indices.length>=.04,t=frame.monotonicMs;
  if(this.active){this.active.maxGap=Math.max(this.active.maxGap,delta);if(moving)this.active.lastMotion=t;
   if(t-this.active.start>=180000)this.finish("duration");else if(t-this.active.lastMotion>=8000)this.finish("idle");return;
  }
  if(!this.armed){if(moving){this.quietSince=null;return;}this.quietSince??=t;if(t-this.quietSince>=2000)this.armed=true;return;}
  if(!moving){this.startRun=0;return;}this.startRun++;
  if(this.startRun>=3){const wall=Date.parse(frame.capturedAt);this.active={id:this.newId(),start:t-500,startedAt:wall-2500,generation:frame.generation,maxGap:Math.max(1,delta),lastMotion:t};this.startRun=0;}
 }finally{this.metrics.processingMs+=performance.now()-began;}}
}
