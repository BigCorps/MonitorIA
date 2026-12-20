import {randomUUID,sign,type KeyObject} from "node:crypto";
import {GALLERY_ORIGIN,GALLERY_PATH,GALLERY_UUID,GALLERY_HASH,galleryHash,gallerySigningMessage,boundedGalleryBody} from "./phase2d-gallery-protocol";
import {parseSaleGallery,SALE_GALLERY_ROLES} from "./sale-display-gallery-production-policy";
import {downloadVerifiedPhase2dVideo} from "./phase2d-gallery-download";
type Dependencies={
 fetch:typeof fetch; inspect:(video:Buffer,requested:number)=>{contentSha256:string;actualDurationSeconds:number;byteSize:number}|null;
 extract:(video:Buffer,actual:number)=>Promise<readonly {offsetMs:number;bytes:Buffer}[]>; clock?:()=>number;
};
type Status="GALLERY_IDLE"|"GALLERY_SAVED"|"GALLERY_DEFERRED";
export async function runProductionGalleryWorker(key:KeyObject,deps:Dependencies){
 let stage="config",requests=0,video:Buffer|undefined,frames:readonly {offsetMs:number;bytes:Buffer}[]|undefined,lastTime=0;
 const clock=deps.clock??Date.now,result=(status:Status)=>({status,stage,requests});
 try{
  if(key.type!=="private"||key.asymmetricKeyType!=="ed25519")return result("GALLERY_DEFERRED");
  async function post(payload:unknown){
   const body=Buffer.from(JSON.stringify(payload)),time=String(lastTime=Math.max(clock(),lastTime+1)),nonce=randomUUID(),digest=galleryHash(body);
   const signature=sign(null,Buffer.from(gallerySigningMessage(time,nonce,digest)),key).toString("base64");
   requests++;
   try{
    const res=await deps.fetch(GALLERY_ORIGIN+GALLERY_PATH,{method:"POST",body,headers:{"Content-Type":"application/json","X-MonitorIA-2D-Time":time,"X-MonitorIA-2D-Id":nonce,"X-MonitorIA-2D-Body-Sha256":digest,"X-MonitorIA-2D-Signature":signature},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(45000)});
    if(res.status!==200||res.redirected||!res.headers.get("cache-control")?.includes("no-store")){void res.body?.cancel().catch(()=>{});throw Error("control_rejected");}
    const parsed:unknown=JSON.parse((await boundedGalleryBody(res.body,res.headers.get("content-length"),8192)).toString("utf8"));
    if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("control_invalid");
    return parsed as Record<string,unknown>;
   }finally{body.fill(0);}
  }
  stage="claim";
  const g=await post({action:"claim"});
  if(g.code==="gallery_idle")return result("GALLERY_IDLE");
  if(g.code!=="gallery_granted"||typeof g.jobId!=="string"||!GALLERY_UUID.test(g.jobId)||typeof g.leaseId!=="string"||!GALLERY_UUID.test(g.leaseId)||
   typeof g.url!=="string"||typeof g.expiresAt!=="string"||typeof g.sha256!=="string"||!GALLERY_HASH.test(g.sha256)||
   typeof g.byteSize!=="number"||typeof g.etag!=="string"||typeof g.requestedDurationSeconds!=="number"||!(g.requestedDurationSeconds>=1&&g.requestedDurationSeconds<=180)||
   typeof g.actualDurationSeconds!=="number"||!(g.actualDurationSeconds>=1&&g.actualDurationSeconds<=200))throw Error("grant_rejected");
  video=await downloadVerifiedPhase2dVideo({url:g.url,expiresAt:g.expiresAt,byteSize:g.byteSize,sha256:g.sha256,etag:g.etag},deps.fetch,clock,()=>{stage="download";requests++;});
  stage="inspect";const info=deps.inspect(video,g.requestedDurationSeconds);
  if(!info||info.contentSha256!==g.sha256||info.byteSize!==g.byteSize||Math.abs(info.actualDurationSeconds-g.actualDurationSeconds)>0.2)throw Error("media_invalid");
  stage="extract";frames=await deps.extract(video,info.actualDurationSeconds);
  const gallery=parseSaleGallery({version:1,videoSha256:info.contentSha256,frames:frames.map((f,i)=>({role:SALE_GALLERY_ROLES[i],offsetMs:f.offsetMs,sha256:galleryHash(f.bytes),byteSize:f.bytes.length}))},info.contentSha256);
  if(!gallery)throw Error("gallery_invalid");
  stage="complete";
  const saved=await post({action:"complete",jobId:g.jobId,leaseId:g.leaseId,videoSha256:info.contentSha256,byteSize:info.byteSize,actualDurationSeconds:info.actualDurationSeconds,gallery,images:frames.map(f=>f.bytes.toString("base64"))});
  if(saved.code!=="gallery_saved")throw Error("complete_rejected");
  stage="saved";return result("GALLERY_SAVED");
 }catch{return result("GALLERY_DEFERRED");}finally{video?.fill(0);for(const frame of frames??[])frame.bytes.fill(0);}
}
