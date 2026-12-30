/** Source escrow, not a visit or fiscal decision. Small immutable, framed
 * bundles with exact segment identities and per-file checksums. The server
 * receipt proves preservation at verification time, NOT bucket lifecycle
 * policy, continued availability, civil timing or permission to delete. */
import {createHash,createPublicKey,sign,verify,type KeyObject} from "node:crypto";
import type {CatalogStore} from "./rubi-visit-catalog";
const sha=/^[a-f0-9]{64}$/,tag=/^[a-f0-9]{32}$/,name=/^[0-9]{13}-[0-9]{1,12}\.ts$/;
const MAGIC=Buffer.from("RUBISRC1"),DOMAIN="rubi-source-conservation-v1\0";
export const SOURCE_MAX=8*1024*1024;
const HEADER_MAX=16384,SEGMENTS_MAX=32;
export type SourceRole="GERAL"|"CAIXA";
export type SourceRequest={role:SourceRole;sha256:string;byteSize:number;firstCloseMs:number;lastCloseMs:number};
type Segment=[string,number,string,string]; // basename, byte count, observed mtime ns, SHA-256
type Manifest={v:1;role:SourceRole;segments:Segment[]};
export type SourcePlan=SourceRequest&{key:string;receiptKey:string;scopeDigest:string};
const h=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const integer=(x:unknown):x is number=>Number.isSafeInteger(x);
export function rubiSourcePlan(scopeDigest:string,v:SourceRequest,from:number,until:number,now:number):SourcePlan|null{
 if(typeof scopeDigest!=="string"||!sha.test(scopeDigest)||!v||!(v.role==="GERAL"||v.role==="CAIXA")||typeof v.sha256!=="string"||!sha.test(v.sha256)||
  !integer(v.byteSize)||v.byteSize<=12||v.byteSize>SOURCE_MAX||
  ![from,until,now,v.firstCloseMs,v.lastCloseMs].every(integer)||from<=0||until<=now||
  v.firstCloseMs<from||v.lastCloseMs<v.firstCloseMs||v.lastCloseMs>now-10000||
  v.lastCloseMs>until||v.lastCloseMs-v.firstCloseMs>30*3600000)return null;
 return {role:v.role,sha256:v.sha256,byteSize:v.byteSize,firstCloseMs:v.firstCloseMs,lastCloseMs:v.lastCloseMs,key:"origens/v1/"+scopeDigest+"/"+v.sha256+".rbs",
  receiptKey:"origens/recibos/v1/"+h(scopeDigest+"\0"+v.sha256)+".json",scopeDigest};
}
export function inspectRubiSource(plan:SourcePlan,body:Uint8Array):{manifest:Manifest;manifestSha256:string}|null{
 try{
  const b=Buffer.from(body);
  if(b.length!==plan.byteSize||b.length>SOURCE_MAX||h(b)!==plan.sha256||
    b.length<12||!b.subarray(0,8).equals(MAGIC))return null;
  const n=b.readUInt32BE(8);if(n<2||n>HEADER_MAX||12+n>=b.length)return null;
  const header=b.subarray(12,12+n),raw=new TextDecoder("utf-8",{fatal:true}).decode(header);
  const m=JSON.parse(raw) as Manifest;
  if(!m||m.v!==1||m.role!==plan.role||!Array.isArray(m.segments)||m.segments.length<1||
   m.segments.length>SEGMENTS_MAX||JSON.stringify({v:1,role:m.role,segments:m.segments})!==raw)return null;
  let pos=12+n,prev="",first=Infinity,last=-Infinity;
  for(const row of m.segments){
   if(!Array.isArray(row)||row.length!==4||typeof row[0]!=="string"||!name.test(row[0])||row[0]<=prev||
    !integer(row[1])||row[1]<=0||row[1]>SOURCE_MAX||typeof row[2]!=="string"||!/^[1-9][0-9]{15,19}$/.test(row[2])||
    typeof row[3]!=="string"||!sha.test(row[3]))return null;
   const closed=Number(BigInt(row[2])/1000000n);
   if(!integer(closed)||closed<plan.firstCloseMs||closed>plan.lastCloseMs||pos+row[1]>b.length||
    h(b.subarray(pos,pos+row[1]))!==row[3])return null;
   pos+=row[1];prev=row[0];first=Math.min(first,closed);last=Math.max(last,closed);
  }
  return pos===b.length&&first===plan.firstCloseMs&&last===plan.lastCloseMs?{manifest:m,manifestSha256:h(header)}:null;
 }catch{return null;}
}
type SourceReceipt=Readonly<{v:1;kind:"source_conserved";scopeDigest:string;role:SourceRole;sha256:string;byteSize:number;
 etag:string;firstCloseMs:number;lastCloseMs:number;manifestSha256:string;verifiedAtMs:number;sourceRelease:false}>;
type SourcePort=(p:SourcePlan,etag:string,s:AbortSignal)=>Promise<Uint8Array|null>;
/** Recheck live scope before/after private whole-object verification and
 * after CAS. Idempotent replay only for the same object and manifest.
 * A previously signed receipt alone is never evidence of present storage. */
export async function conserveRubiSource(p:SourcePlan,etag:string,key:KeyObject,publicKey:Uint8Array,
 readObject:SourcePort,receipts:CatalogStore,recheck:()=>Promise<boolean>,signal:AbortSignal,clock=Date.now){
 try{
  if(!tag.test(etag)||signal.aborted||!await recheck())return null;
  const b=await readObject(p,etag,signal);if(!b||signal.aborted)return null;
  const observed=inspectRubiSource(p,b);if(!observed||!await recheck())return null;
  const body:SourceReceipt={v:1,kind:"source_conserved",scopeDigest:p.scopeDigest,role:p.role,sha256:p.sha256,byteSize:p.byteSize,
   etag,firstCloseMs:p.firstCloseMs,lastCloseMs:p.lastCloseMs,manifestSha256:observed.manifestSha256,verifiedAtMs:clock(),sourceRelease:false};
  const pub=createPublicKey({key:Buffer.from(publicKey),format:"der",type:"spki"});
  const encoding=(raw:string)=>Buffer.from(DOMAIN+p.scopeDigest+"\0"+raw);
  const read=async()=>{
   const row=await receipts.read(p.receiptKey,signal);if(!row)return null;
   const e=JSON.parse(row.body);
   if(typeof e.body!=="string"||typeof e.signature!=="string"||!/^[a-f0-9]{128}$/.test(e.signature)||
    JSON.stringify({body:e.body,signature:e.signature})!==row.body||
    !verify(null,encoding(e.body),pub,Buffer.from(e.signature,"hex")))throw Error("receipt");
   const old=JSON.parse(e.body) as SourceReceipt;
   if(!integer(old.verifiedAtMs)||old.verifiedAtMs<=0||old.verifiedAtMs>clock()||
    JSON.stringify({...body,verifiedAtMs:old.verifiedAtMs})!==e.body)throw Error("receipt_conflict");
   return row.body;
  };
  let raw=await read();
  if(!raw){
   if(signal.aborted||!await recheck())return null;
   const encoded=JSON.stringify(body);
   await receipts.cas(p.receiptKey,null,JSON.stringify({body:encoded,signature:sign(null,encoding(encoded),key).toString("hex")}),signal);
   raw=await read();
  }
  if(!raw||signal.aborted||!await recheck())return null;
  // No object URL, credential, visit/fiscal status, or permission to unlink.
  return {kind:"source_conserved" as const,receipt:raw,receiptSha256:h(raw),sourceRelease:false as const};
 }catch{return null;}
}
