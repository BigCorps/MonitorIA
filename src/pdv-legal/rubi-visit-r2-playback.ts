/** Native private Range responder for the verified Rubi visit generation.
 * Same block size, conditional representation and HTTP semantics as the
 * reviewed Python candidate (faixa_privada/painel_http). No DB schema,
 * public route, signer URL, session provider, or client-supplied object key.
 * Caller MUST resolve the principal and exact pair through independent,
 * live authority (including current session, catalog, review, revocation).
 */
import {createHash} from "node:crypto";
import {visitObjectBinding,visitObjectKey,validateRubiHeaders,type ExpectedVisit,type VisitScope,type RawGet} from "./rubi-visit-r2-contract";

const BLOCK=65536,MAX=100*1024*1024,TTL=168*3600000;
const SHA=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const fields=["organization","unit","establishment","installation","camera","scope","repository"] as const;
const goodId=(v:unknown):v is string=>typeof v==="string"&&ID.test(v)&&v.toLowerCase()!=="null";
const goodSha=(v:unknown):v is string=>typeof v==="string"&&SHA.test(v);
const check=(v:unknown)=>{if(!v)throw Error("rubi_playback_unavailable");};
export type RubiRole="ordinary"|"onii";
export type RubiPlaybackTarget=Readonly<{principal:string;visitRef:string;viewVersion:string;role:RubiRole}>;
export type IndexedClip=Readonly<{role:RubiRole;expected:ExpectedVisit;blocks:readonly string[]}>;
export type PlaybackGrant=Readonly<{
 principal:string;visitRef:string;viewVersion:string;revision:string;validUntilMs:number;
 pair:readonly [IndexedClip,IndexedClip];
}>;
export type AuthorizePlayback=(target:RubiPlaybackTarget,signal:AbortSignal)=>Promise<PlaybackGrant|null>;
export type OpenRange=(key:string,etag:string,range:string,signal:AbortSignal)=>Promise<RawGet>;
async function authorized(target:RubiPlaybackTarget,authorize:AuthorizePlayback,signal:AbortSignal){
 if(signal.aborted)throw Error("rubi_playback_unavailable");
 return new Promise<PlaybackGrant|null>((resolve,reject)=>{
   const abort=()=>reject(Error("rubi_playback_unavailable"));
   signal.addEventListener("abort",abort,{once:true});
   Promise.resolve().then(()=>{if(signal.aborted)throw Error("rubi_playback_unavailable");return authorize(target,signal);})
     .then(resolve,reject).finally(()=>signal.removeEventListener("abort",abort));
 });
}
const secure={"Cache-Control":"private, no-store, max-age=0","Vary":"Authorization, Cookie","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"};
const empty=(status=404)=>new Response(null,{status,headers:{...secure,"Content-Length":"0"}});
function snapshot(grant:PlaybackGrant|null,target:RubiPlaybackTarget,allowed:readonly VisitScope[],now:number){
 check(grant!==null);
 const g=structuredClone(grant!) as PlaybackGrant;
 check(g.principal===target.principal&&g.visitRef===target.visitRef&&g.viewVersion===target.viewVersion&&goodSha(g.revision)&&
   Number.isSafeInteger(g.validUntilMs)&&g.validUntilMs>now&&Array.isArray(g.pair)&&g.pair.length===2&&
   g.pair[0].role==="ordinary"&&g.pair[1].role==="onii"&&allowed.length===2&&allowed[0]?.camera!==allowed[1]?.camera);
 const clips=g.pair.map((c,i)=>{
   const e=c.expected,o=e.object,scope=allowed[i]!;
   check(fields.every(k=>goodId(scope[k])&&scope[k]===o[k])&&goodSha(o.scope)&&goodId(o.etag)&&
     Number.isSafeInteger(e.byteSize)&&e.byteSize>0&&e.byteSize<=MAX&&goodSha(e.sha256)&&
     [e.captureStartMs,e.captureEndMs,e.expiresMs,e.captureStartMs+TTL].every(Number.isSafeInteger)&&
     e.captureStartMs>0&&e.captureStartMs<e.captureEndMs&&e.captureEndMs<=now&&
     now<Math.min(e.expiresMs,e.captureStartMs+TTL)&&Array.isArray(c.blocks)&&
     c.blocks.length===Math.ceil(e.byteSize/BLOCK)&&c.blocks.every(goodSha));
   return [c.role,visitObjectBinding(o),o.etag,e.sha256,e.byteSize,e.captureStartMs,e.captureEndMs,e.expiresMs,
     createHash("sha256").update(c.blocks.join(""),"ascii").digest("hex")];
 });
 const a=g.pair[0].expected,b=g.pair[1].expected;
 // Same exact visit across dates and angles, no approximate source window.
 check(a.object.visit===b.object.visit&&a.object.organization===b.object.organization&&
   a.object.unit===b.object.unit&&a.object.establishment===b.object.establishment&&a.object.repository===b.object.repository&&
   a.object.object!==b.object.object&&a.captureStartMs===b.captureStartMs&&a.captureEndMs===b.captureEndMs);
 // Stable authority revision identifies the grant; expiry may shorten but
 // never extend the fixed deadline from the first authorized snapshot.
 const fingerprint=JSON.stringify([g.principal,g.visitRef,g.viewVersion,g.revision,clips]);
 return {g,fingerprint,until:Math.min(g.validUntilMs,a.expiresMs,b.expiresMs,a.captureStartMs+TTL,b.captureStartMs+TTL)};
}
function publicTag(target:RubiPlaybackTarget,clip:IndexedClip){
 const size=Buffer.alloc(8);size.writeBigUInt64BE(BigInt(clip.expected.byteSize));
 return '"'+createHash("sha256").update("rubi-painel-intervalo-v1\0").update(Buffer.from(target.visitRef,"hex"))
   .update(Buffer.from(target.viewVersion,"hex")).update(target.role,"ascii").update(size)
   .update(Buffer.from(clip.expected.sha256,"hex")).digest("hex")+'"';
}
function rangeSpec(method:string,headers:Headers){
 const value=headers.get("range"),cond=headers.get("if-range");
 if(method==="HEAD"){check(value===null&&cond===null);return null;}
 check(method==="GET"&&value!==null&&value.length<=80&&(cond===null||/^"[0-9a-f]{64}"$/.test(cond)));
 const m=/^bytes=([0-9]{0,12})-([0-9]{0,12})$/.exec(value!);
 check(m&&(m[1]||m[2]));
 return {a:m![1]?Number(m![1]):null,b:m![2]?Number(m![2]):null,cond};
}
function bounds(spec:NonNullable<ReturnType<typeof rangeSpec>>,total:number){
 const a=spec.a===null?Math.max(0,total-(spec.b??0)):spec.a;
 const b=spec.a===null||spec.b===null?total-1:Math.min(spec.b,total-1);
 return a<=b&&a<total?[a,Math.min(b+1,(Math.floor(a/BLOCK)+1)*BLOCK)] as const:null;
}
/** Returns at most one independently indexed 64 KiB block after closing
 * the upstream request and refreshing both authorities. No fallback GET.
 * A trusted route must invoke auth afresh for every block/HEAD. Response
 * already released to the client cannot be recalled after revocation.
 */
export async function respondRubiVisitRange(
 input:{enabled:boolean;target:RubiPlaybackTarget;scope:readonly VisitScope[];method:string;headers:Headers},
 authorize:AuthorizePlayback,open:OpenRange,signal:AbortSignal,clock:()=>number=Date.now,
):Promise<Response>{
 let source:RawGet|undefined;
 try{
   const target=Object.freeze({...input.target}),scope=input.scope.map(s=>Object.freeze({...s}));
   check(input.enabled===true&&goodId(target.principal)&&goodSha(target.visitRef)&&goodSha(target.viewVersion)&&
     (target.role==="ordinary"||target.role==="onii"));
   const spec=rangeSpec(input.method,input.headers);
   let last=clock(),until=Number.MAX_SAFE_INTEGER;
   check(Number.isSafeInteger(last));
   const time=()=>{const n=clock();check(!signal.aborted&&Number.isSafeInteger(n)&&n>=last&&n<until);last=n;return n;};
   time();
   const initial=snapshot(await authorized(target,authorize,signal),target,scope,time());
   until=initial.until;
   const fresh=async()=>{
     time();
     const next=snapshot(await authorized(target,authorize,signal),target,scope,time());
     check(next.fingerprint===initial.fingerprint);
     until=Math.min(until,next.until);time();
   };
   const clip=initial.g.pair[target.role==="ordinary"?0:1],e=clip.expected,o=e.object,etag=publicTag(target,clip);
   const headers={...secure,"Accept-Ranges":"bytes","ETag":etag};
   if(spec===null){await fresh();return new Response(null,{status:200,headers:{...headers,"Content-Type":"video/mp4","Content-Length":String(e.byteSize)}});}
   if(spec.cond!==null&&spec.cond!==etag){await fresh();return empty(412);}
   const ab=bounds(spec,e.byteSize);
   if(!ab){await fresh();return new Response(null,{status:416,headers:{...headers,"Content-Range":"bytes */"+e.byteSize,"Content-Length":"0"}});}
   const [a,b]=ab,base=Math.floor(a/BLOCK)*BLOCK,end=Math.min(base+BLOCK,e.byteSize);
   const interval=base+"-"+(end-1),n=end-base;
   await fresh();
   source=await open(visitObjectKey(o),'"'+o.etag+'"',"bytes="+interval,signal);
   await fresh();
   check(source.status===206);
   validateRubiHeaders(source.headers,o,n,"bytes "+interval+"/"+e.byteSize);
   const buffer=new Uint8Array(n);let cursor=0;
   for await(const part of source.body){
     await fresh();
     check(part instanceof Uint8Array&&part.length>0&&cursor+part.length<=n);
     buffer.set(part,cursor);cursor+=part.length;
   }
   check(cursor===n&&createHash("sha256").update(buffer).digest("hex")===clip.blocks[Math.floor(base/BLOCK)]);
   source.close();source=undefined;
   await fresh();
   const bytes=buffer.slice(a-base,b-base);
   time();
   return new Response(bytes,{status:206,headers:{...headers,"Content-Type":"video/mp4",
     "Content-Length":String(bytes.length),"Content-Range":"bytes "+a+"-"+(b-1)+"/"+e.byteSize}});
 }catch{return empty();}finally{try{source?.close();}catch{/* fail closed */}}
}
