/** Review-only observation transport. Hash is over the exact producer bytes
 * without sourceRevision; no civil proof, identity, goods or fiscal decision. */
import {createHash} from "node:crypto";
export const OBSERVATION_MAX=512*1024;
const hex=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const keys=(x:unknown,expected:string[]):x is Record<string,unknown>=>obj(x)&&Object.keys(x).length===expected.length&&expected.every(k=>Object.hasOwn(x,k));
const str=(v:unknown,n:number):v is string=>typeof v==="string"&&v.length>0&&v.length<=n&&!/[\u0000-\u001f\u007f]/u.test(v);
const isHex=(v:unknown):v is string=>typeof v==="string"&&hex.test(v);
const isUuid=(v:unknown):v is string=>typeof v==="string"&&uuid.test(v);
const i=(v:unknown,min:number,max:number):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=min&&v<=max;
const at=(v:unknown)=>typeof v==="string"&&v.length<=40&&/(?:Z|[+-]\d\d:\d\d)$/.test(v)?Date.parse(v):NaN;
// JSON.parse validates grammar; additionally reject duplicate object keys,
// including escape-equivalent keys. Quoted braces/colons are skipped.
export function uniqueKeys(raw:string){
 const stack:(Set<string>|null)[]=[];
 for(let p=0;p<raw.length;p++){
  const char=raw[p];
  if(char==='"'){
   const begin=p++;for(;p<raw.length;p++){if(raw[p]==='\\'){p++;continue;}if(raw[p]==='"')break;}
   let q=p+1;while(q<raw.length&&/\s/.test(raw[q]))q++;
   if(raw[q]===":"){
    const set=stack[stack.length-1],key=JSON.parse(raw.slice(begin,p+1));
    if(!set||set.has(key))return false;set.add(key);
   }
  }else if(char==="{")stack.push(new Set());else if(char==="[")stack.push(null);
  else if(char==="}"||char==="]")stack.pop();
  if(stack.length>8)return false;
 }
 return stack.length===0;
}
export type ObservationPointer=Readonly<{observationRef:string;sourceRevision:string;organizationId:string;cameraId:string;secondCameraId:string;profileId:string;profileVersion:number;profileRevision:string;agentEventId:string;captureSessionId:string;startedAt:string;endedAt:string;startMs:number;endMs:number}>;
const fields=["version","state","observationRef","organizationId","cameraId","secondCameraId","profileId","profileVersion","profileRevision","producerRelease","agentEventId","captureSessionId","startedAt","endedAt","prospectiveSince","samples","reviewCounts","reviewSpans","civil","secondAngle","sessionLink","quantity","fiscal","sourceRelease","sourceRevision"];
export function parseRubiObservation(raw:string,now=Date.now()):ObservationPointer|null{
 try{
  if(typeof raw!=="string"||raw.length<1||Buffer.byteLength(raw)>OBSERVATION_MAX||/[^\x20-\x7e]/.test(raw))return null;
  const d:unknown=JSON.parse(raw);if(!keys(d,fields)||!uniqueKeys(raw))return null;
  if(d.version!==1||d.state!=="review_only"||d.sourceRelease!==false||d.civil!=="pending_independent_clock"||d.secondAngle!=="pending"||d.sessionLink!=="pending_authenticated_ingestion"||d.quantity!=="pending_independent_review"||d.fiscal!=="pending_independent_link")return null;
  const {observationRef,sourceRevision,organizationId,cameraId,secondCameraId,profileId,profileVersion,profileRevision,producerRelease,agentEventId,captureSessionId,startedAt,endedAt,prospectiveSince}=d;
  if(!isHex(observationRef)||!isHex(sourceRevision)||!isUuid(organizationId)||!isUuid(cameraId)||!isUuid(secondCameraId)||cameraId===secondCameraId||!isUuid(profileId)||!i(profileVersion,1,1000000)||!isHex(profileRevision)||!str(producerRelease,100)||!isUuid(agentEventId)||!isUuid(captureSessionId)||typeof startedAt!=="string"||typeof endedAt!=="string"||!i(prospectiveSince,1,Math.floor(now/1000)))return null;
  const startMs=at(startedAt),endMs=at(endedAt);
  if(!i(startMs,prospectiveSince*1000,now)||!i(endMs,startMs,now)||now-endMs>7*86400000||endMs-startMs>4*3600000)return null;
  if(observationRef!==sha(organizationId+cameraId+profileRevision+agentEventId))return null;
  const token=',"sourceRevision":"'+sourceRevision+'"';
  if(raw.indexOf(token)<0||raw.indexOf(token)!==raw.lastIndexOf(token)||sourceRevision!==sha(Buffer.concat([Buffer.from("rubi-native-observation-v1\0"),Buffer.from(raw.replace(token,""),"ascii")])))return null;
  if(!Array.isArray(d.samples)||!i(d.samples.length,1,4096))return null;
  const seen=new Set<string>();let last=-1;let previous=false;
  for(const sample of d.samples){
   if(!Array.isArray(sample)||sample.length!==6)return null;
   const [id,digest,t,state,zones,same]=sample,ts=at(t);
   if(!str(id,200)||seen.has(id)||!isHex(digest)||!i(ts,startMs,endMs)||ts<=last||typeof same!=="boolean"||!Array.isArray(zones))return null;
   if(state==="uncertain"?(zones.length!==0||same):state!=="one_usable_zone_sample"||zones.length!==1||!isUuid(zones[0])||same&&!previous)return null;
   seen.add(id);last=ts;previous=state==="one_usable_zone_sample";
  }
  if(at(d.samples[0][2])!==startMs||last!==endMs)return null;
  const countNames=["samples","person_frames","near","concurrent","inward","outward"];
  const counts=d.reviewCounts;
  if(!keys(counts,countNames)||counts.samples!==d.samples.length||countNames.some(k=>!i(counts[k],0,4096)))return null;
  if(!Array.isArray(d.reviewSpans)||d.reviewSpans.length>4096||d.reviewSpans.some(v=>!Array.isArray(v)||v.length!==2||v.some(t=>typeof t!=="number"||!Number.isFinite(t)||t*1000<startMs-3001||t*1000>endMs+3001)||v[0]>v[1]))return null;
  return {observationRef,sourceRevision,organizationId,cameraId,secondCameraId,profileId,profileVersion,profileRevision,agentEventId,captureSessionId,startedAt,endedAt,startMs,endMs};
 }catch{return null;}
}
/** Detector windows retain the timestamps of actual sampled frames, not
 * the source event's full bounds. A source event may have an unsampled edge
 * up to the local reader's 2s cadence. Never round/extend the observation,
 * accept a frame outside its event, or use time proximity as identity. */
export const OBSERVATION_MAX_EDGE_MS=2000;
export type ObservationEventBounds=Readonly<{startMs:number;endMs:number}>;
export function observationEventBounds(p:Pick<ObservationPointer,"startMs"|"endMs">,startedAt:unknown,endedAt:unknown,admissionMs:number,now=Date.now()):ObservationEventBounds|null{
 const startMs=at(startedAt),endMs=at(endedAt);
 if(!i(admissionMs,1,now)||!i(p.startMs,admissionMs,now)||!i(p.endMs,p.startMs,now)||
  !i(startMs,admissionMs,p.startMs)||!i(endMs,p.endMs,now)||
  p.startMs-startMs>OBSERVATION_MAX_EDGE_MS||endMs-p.endMs>OBSERVATION_MAX_EDGE_MS)return null;
 return {startMs,endMs};
}
export function sameObservationEventBounds(bounds:ObservationEventBounds,startedAt:unknown,endedAt:unknown):boolean{
 return at(startedAt)===bounds.startMs&&at(endedAt)===bounds.endMs;
}

export const observationAck=(p:ObservationPointer)=>({ok:true,kind:"review_only",observationRef:p.observationRef,sourceRevision:p.sourceRevision,sourceRelease:false});
export type ObservationStore={read(key:string,signal:AbortSignal):Promise<{body:string}|null>;cas(key:string,previous:null,body:string,signal:AbortSignal):Promise<boolean>};
/** Immutable create/read-back. An ACK cannot be supplied by the request itself. */
export async function persistRubiObservation(raw:string,p:ObservationPointer,scopeDigest:string,store:ObservationStore,authorize:()=>Promise<boolean>,signal:AbortSignal){
 try{
  if(!isHex(scopeDigest)||signal.aborted||!await authorize())return null;
  const key=`visitas/observacoes/v1/${scopeDigest}/${p.observationRef}.json`;
  let current=await store.read(key,signal);
  if(!current){if(signal.aborted||!await authorize())return null;await store.cas(key,null,raw,signal);current=await store.read(key,signal);}
  if(signal.aborted||current?.body!==raw||!await authorize())return null;
  return observationAck(p);
 }catch{return null;}
}
