import {createHash,createPublicKey,verify,type KeyObject} from "node:crypto";
import {z} from "zod";
import {parseSaleGallery,SALE_GALLERY_ROLES} from "./sale-display-gallery-policy";
import {PHASE2D_SYNTHETIC_FIXTURE as fixture,PHASE2D_SYNTHETIC_PATH,phase2dSyntheticSigningMessage} from "./phase2d-synthetic-contract";

export const PHASE2D_SYNTHETIC_BODY_MAX=140000;
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
const id=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hash=/^[a-f0-9]{64}$/;
const headers={"Cache-Control":"private, no-store, max-age=0","Pragma":"no-cache","X-Content-Type-Options":"nosniff"};
export const reply=(code:string,status:number,extra?:Record<string,unknown>)=>Response.json({code,...extra},{status,headers});
const prepare=z.object({action:z.literal("fixture")}).strict();
const confirm=z.object({action:z.literal("verify"),gallery:z.unknown(),frames:z.array(z.string().min(4).max(109228)).length(3)}).strict();
export type Phase2dEnv=Readonly<Record<string,string|undefined>>;
export function validWindow(env:Phase2dEnv,now:number):boolean{
 if(env.MONITORIA_2D_SYNTHETIC_ENABLED!=="1"||!Number.isSafeInteger(now)||now<0)return false;
 const from=env.MONITORIA_2D_SYNTHETIC_NOT_BEFORE??"",until=env.MONITORIA_2D_SYNTHETIC_UNTIL??"";
 const start=Date.parse(from),end=Date.parse(until);
 return Number.isFinite(start)&&Number.isFinite(end)&&new Date(start).toISOString()===from&&new Date(end).toISOString()===until
  &&end>start&&end-start<=24*3600000&&now>=start&&now<end;
}
function keyFor(env:Phase2dEnv,now:number):KeyObject|null{
 if(!validWindow(env,now))return null;
 const publicKey=env.MONITORIA_2D_SYNTHETIC_PUBLIC_KEY??"";
 if(!/^[A-Za-z0-9+/]{59}=$/.test(publicKey))return null;
 try{
  const der=Buffer.from(publicKey,"base64");
  if(der.length!==44||der.toString("base64")!==publicKey)return null;
  const key=createPublicKey({key:der,format:"der",type:"spki"});
  return key.asymmetricKeyType==="ed25519"?key:null;
 }catch{return null;}
}
async function readBounded(request:Request):Promise<Buffer|null>{
 if(!request.body)return null;
 const declared=request.headers.get("content-length");
 if(declared!==null&&(!/^\d{1,6}$/.test(declared)||Number(declared)>PHASE2D_SYNTHETIC_BODY_MAX))return null;
 const reader=request.body.getReader();const chunks:Uint8Array[]=[];let total=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;
   total+=value.length;if(total>PHASE2D_SYNTHETIC_BODY_MAX){await reader.cancel();return null;}chunks.push(value);
  }
  if(declared!==null&&total!==Number(declared))return null;
  return Buffer.concat(chunks,total);
 }catch{return null;}finally{reader.releaseLock();}
}
/** Shared proof verifier: different endpoint/domain separators prevent cross-route replay. */
export async function authenticatePhase2d(request:Request,env:Phase2dEnv,clock:()=>number,path:string,signingMessage:(timestamp:string,requestId:string,digest:string)=>string):Promise<Response|{requestId:string;timestamp:string;body:unknown}>{
 const now=clock(),key=keyFor(env,now);
 if(!key)return reply("disabled",404);
 const url=new URL(request.url);
 if(request.method!=="POST"||url.pathname!==path||url.search||request.headers.get("content-type")!=="application/json")return reply("invalid_request",400);
 const timestamp=request.headers.get("x-monitoria-2d-time")??"",requestId=request.headers.get("x-monitoria-2d-id")??"",digest=request.headers.get("x-monitoria-2d-body-sha256")??"",signature=request.headers.get("x-monitoria-2d-signature")??"";
 if(!/^\d{13}$/.test(timestamp)||Math.abs(Number(timestamp)-now)>60000||!id.test(requestId)||!hash.test(digest)||!/^[A-Za-z0-9+/]{86}==$/.test(signature))return reply("unauthorized",401);
 const sig=Buffer.from(signature,"base64");
 if(sig.length!==64||sig.toString("base64")!==signature||!verify(null,Buffer.from(signingMessage(timestamp,requestId,digest)),key,sig))return reply("unauthorized",401);
 const bytes=await readBounded(request);
 if(!bytes)return reply("body_limit",413);
 if(sha(bytes)!==digest)return reply("unauthorized",401);
 const checked=clock();if(!validWindow(env,checked)||Math.abs(Number(timestamp)-checked)>60000)return reply("unauthorized",401);
 let body:unknown;try{body=JSON.parse(bytes.toString("utf8"));}catch{return reply("invalid_json",400);}
 return {requestId,timestamp,body};
}

/** No DB, Storage, download URL, real camera/job, write or scheduling dependency.
 * Repeated valid proofs are deliberately harmless/idempotent; this endpoint is
 * not a demonstration of persistent anti-replay protection for real jobs. */
export async function handlePhase2dSynthetic(request:Request,env:Phase2dEnv,clock:()=>number=Date.now):Promise<Response>{
 const auth=await authenticatePhase2d(request,env,clock,PHASE2D_SYNTHETIC_PATH,phase2dSyntheticSigningMessage);
 if(auth instanceof Response)return auth;
 const {requestId,timestamp,body}=auth;
 if(prepare.safeParse(body).success)return reply("fixture",200,{requestId,fixture});
 const parsed=confirm.safeParse(body);
 if(!parsed.success)return reply("invalid_fixture",400);
 const gallery=parseSaleGallery(parsed.data.gallery,fixture.videoSha256);
 if(!gallery)return reply("invalid_fixture",400);
 for(const [i,entry] of fixture.gallery.frames.entries()){
  const actual=gallery.frames[i]!,encoded=parsed.data.frames[i]!;
  if(actual.role!==SALE_GALLERY_ROLES[i]||actual.offsetMs!==entry.offsetMs||actual.byteSize!==entry.byteSize||actual.sha256!==entry.sha256)return reply("invalid_fixture",400);
  if(encoded.length!==Math.ceil(entry.byteSize/3)*4)return reply("invalid_fixture",400);
  const frame=Buffer.from(encoded,"base64");
  if(frame.length!==entry.byteSize||frame.toString("base64")!==encoded||sha(frame)!==entry.sha256)return reply("invalid_fixture",400);
 }
 const finished=clock();if(!validWindow(env,finished)||Math.abs(Number(timestamp)-finished)>60000)return reply("unauthorized",401);
 return reply("SYNTHETIC_HTTPS_PASSED",200,{requestId,frames:3,productionWrites:0,storageRequests:0});
}
