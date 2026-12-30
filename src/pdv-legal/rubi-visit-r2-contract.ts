/** Private Rubi visit object adapter. Not a public route or an authorization service.
 * Mirrors visitas/armazenamento_visita.py:vinculo/chave_privada from the reviewed
 * 22h candidate. Scope/expectation must be projected by independent authority.
 */
import {createHash} from "node:crypto";

export type VisitObject = Readonly<{
 organization: string; unit: string; establishment: string; installation: string;
 camera: string; scope: string; repository: string; visit: string;
 object: string; generation: string; etag: string;
}>;
export type VisitScope = Pick<VisitObject,"organization"|"unit"|"establishment"|"installation"|"camera"|"scope"|"repository">;
export type ExpectedVisit = Readonly<{
 object: VisitObject; sha256: string; byteSize: number; captureStartMs: number;
 captureEndMs: number; expiresMs: number;
}>;
export type RawGet = {status: number; headers: readonly string[]; body: AsyncIterable<Uint8Array>; close:()=>void};
export type OpenGet = (key:string,condition:string,signal:AbortSignal)=>Promise<RawGet>;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const SHA=/^[a-f0-9]{64}$/;
const MAX=100*1024*1024;
const TTL=168*60*60*1000;
const id=(value:unknown):value is string=>typeof value==="string"&&ID.test(value)&&value.toLowerCase()!=="null";
const scopeFields=["organization","unit","establishment","installation","camera","scope","repository"] as const;
export function visitObjectBinding(o:VisitObject):string {
 const fields=[o.organization,o.unit,o.establishment,o.installation,o.camera,o.scope,o.repository,o.visit,o.object,o.generation];
 if(!fields.every(id)||!SHA.test(o.scope))throw Error("invalid_visit_identity");
 return createHash("sha256").update("visita-objeto-v1\0").update(JSON.stringify(fields),"ascii").digest("hex");
}
export function visitObjectKey(o:VisitObject):string {
 return "visitas/v1/"+visitObjectBinding(o)+".mp4";
}
export function validateRubiHeaders(raw:readonly string[],o:VisitObject,expectedSize:number,interval?:string):void {
 if(!Array.isArray(raw)||raw.length%2||raw.length>200)throw Error("invalid_headers");
 const h=new Map<string,string>();let size=0;
 for(let i=0;i<raw.length;i+=2){
  const n=raw[i], v=raw[i+1];
  if(typeof n!=="string"||typeof v!=="string"||!/^[A-Za-z0-9-]{1,128}$/.test(n)||!/^[\x20-\x7e]*$/.test(v))throw Error("invalid_headers");
  const k=n.toLowerCase();size+=n.length+v.length+4;
  if(size>32768||h.has(k))throw Error("invalid_headers");
  h.set(k,v);
 }
 if(["location","transfer-encoding","x-amz-delete-marker","content-encoding","trailer"].some(k=>h.has(k)))throw Error("invalid_representation");
 if((interval===undefined?h.has("content-range"):h.get("content-range")!==interval)||h.get("content-type")!=="video/mp4"||h.get("etag")!==`"${o.etag}"`||
    h.get("x-amz-meta-rubi-vinculo")!==visitObjectBinding(o)||h.get("x-amz-meta-rubi-versao")!==o.generation||
    h.get("content-length")!==String(expectedSize))throw Error("generation_mismatch");
 if(["cf-cache-status","x-cache"].some(k=>/\b(?:HIT|STALE|REVALIDATED|UPDATING)\b/i.test(h.get(k)??"")))throw Error("unexpected_cache");
}
/** Validates the exact generation's whole stored body, never emits media.
 * Result is only a storage observation; the independently authenticated
 * authority MUST be refreshed and both consumers confirmed before receipt.
 * No local source may be removed on this return value.
 */
export async function indexRubiVisitObject(
 allowed:readonly VisitScope[], expected:ExpectedVisit, open:OpenGet,
 signal:AbortSignal, clock:()=>number=Date.now,
):Promise<readonly string[]|null>{
 let opened:RawGet|undefined;
 try{
  // Snapshot before asynchronous I/O; no request/body-derived authorization.
  const e={...expected,object:{...expected.object}},o=e.object;
  const start=clock();
  const end=Math.min(e.expiresMs,e.captureStartMs+TTL);
  let last=start;
  const ongoing=()=>{const now=clock();if(signal.aborted||!Number.isSafeInteger(now)||now<last||now>=end)return false;last=now;return true;};
  if(![start,e.expiresMs,e.captureStartMs,e.captureEndMs,end].every(Number.isSafeInteger)||
    e.captureStartMs<=0||e.captureStartMs>=e.captureEndMs||e.captureEndMs>start||!ongoing()||
    !Number.isSafeInteger(e.byteSize)||e.byteSize<=0||e.byteSize>MAX||!SHA.test(e.sha256)||
    !id(o.etag)||!Array.isArray(allowed)||allowed.length!==2||
    allowed[0]?.camera===allowed[1]?.camera||
    !allowed.every(s=>scopeFields.every(k=>id(s[k]))&&SHA.test(s.scope)&&
      s.organization===o.organization&&s.unit===o.unit&&s.establishment===o.establishment&&s.repository===o.repository)||
    allowed.filter(s=>scopeFields.every(k=>s[k]===o[k])).length!==1)return null;
  const key=visitObjectKey(o);
  opened=await open(key,`"${o.etag}"`,signal);
  if(!ongoing()||opened.status!==200)return null;
  validateRubiHeaders(opened.headers,o,e.byteSize);
  const hash=createHash("sha256");let count=0;
  const BLOCK=65536,blocks:string[]=[];let block=createHash("sha256"),used=0;
  for await(const chunk of opened.body){
   if(!ongoing()||!(chunk instanceof Uint8Array)||!chunk.length||count+chunk.length>e.byteSize)return null;
   count+=chunk.length;hash.update(chunk);
   for(let at=0;at<chunk.length;){
    const n=Math.min(BLOCK-used,chunk.length-at);
    block.update(chunk.subarray(at,at+n));used+=n;at+=n;
    if(used===BLOCK){blocks.push(block.digest("hex"));block=createHash("sha256");used=0;}
   }
  }
  const valid=ongoing()&&count===e.byteSize&&hash.digest("hex")===e.sha256;
  opened.close();opened=undefined;
  if(used)blocks.push(block.digest("hex"));
  return valid&&ongoing()?Object.freeze(blocks):null;
 }catch{return null;}finally{try{opened?.close();}catch{/* no publication or release */}}
}

/** Existing boolean contract remains observation-only; never a receipt. */
export async function verifyRubiVisitObject(
 allowed:readonly VisitScope[], expected:ExpectedVisit, open:OpenGet,
 signal:AbortSignal, clock:()=>number=Date.now,
):Promise<boolean>{
 return (await indexRubiVisitObject(allowed,expected,open,signal,clock))!==null;
}

const SIGNED_FIELDS=new Set(["X-Amz-Algorithm","X-Amz-Credential","X-Amz-Date","X-Amz-Expires","X-Amz-SignedHeaders","X-Amz-Signature","X-Amz-Content-Sha256","x-id"]);
/** Restrict the SDK's output before it reaches the raw HTTP transport. */
export function validatedRubiGet(signed:string,origin:string,bucket:string,key:string,range=false): URL {
 const u=new URL(signed),p=u.searchParams,fields=[...p.keys()];
 if(u.href!==signed||u.origin!==origin||u.pathname!=="/"+bucket+"/"+key||
    u.username||u.password||u.hash||new Set(fields).size!==fields.length||fields.some(x=>!SIGNED_FIELDS.has(x))||
    p.get("X-Amz-Algorithm")!=="AWS4-HMAC-SHA256"||p.get("X-Amz-SignedHeaders")!==(range?"host;if-match;range":"host;if-match")||
    p.get("X-Amz-Expires")!=="10"||!/^\d{8}T\d{6}Z$/.test(p.get("X-Amz-Date")??"")||
    !/^[A-Za-z0-9]+\/\d{8}\/auto\/s3\/aws4_request$/.test(p.get("X-Amz-Credential")??"")||
    (p.has("X-Amz-Content-Sha256")&&p.get("X-Amz-Content-Sha256")!=="UNSIGNED-PAYLOAD")||
    (p.has("x-id")&&p.get("x-id")!=="GetObject")||
    !/^[a-f0-9]{64}$/.test(p.get("X-Amz-Signature")??""))throw Error("rubi_r2_signing_invalid");
 return u;
}
