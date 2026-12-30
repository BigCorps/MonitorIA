import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash,generateKeyPairSync} from "node:crypto";
import {rubiSourcePlan,inspectRubiSource,conserveRubiSource} from "../src/pdv-legal/rubi-source-conservation";
const h=(x:Uint8Array|string)=>createHash("sha256").update(x).digest("hex");
const now=Date.UTC(2026,11,30,20),closed=now-60000;
const scope="a".repeat(64),etag="c".repeat(32);
function fixture(){
 const parts=[Buffer.from("source bytes 1"),Buffer.from("source bytes 2")];
 const header=Buffer.from(JSON.stringify({v:1,role:"CAIXA",segments:parts.map((p,i)=>[
  "1798650000000-00000"+i+".ts",p.length,(BigInt(closed+i*1000)*1000000n).toString(),h(p)])}));
 const n=Buffer.alloc(4);n.writeUInt32BE(header.length);const b=Buffer.concat([Buffer.from("RUBISRC1"),n,header,...parts]);
 const v={role:"CAIXA" as const,sha256:h(b),byteSize:b.length,firstCloseMs:closed,lastCloseMs:closed+1000};
 const p=rubiSourcePlan(scope,v,closed-120000,now+60000,now)!;assert.ok(p);
 return {b,p,v};
}
test("exact framing and scope; corrupt bytes, trailing data, invalid closure and wrong role denied",()=>{
 const {b,p,v}=fixture();
 assert.equal(inspectRubiSource(p,b)?.manifest.segments.length,2);
 const bad=Buffer.from(b);bad[bad.length-1]^=1;
 assert.equal(inspectRubiSource({...p,sha256:h(bad)},bad),null);
 const tail=Buffer.concat([b,Buffer.from("x")]);
 assert.equal(inspectRubiSource({...p,sha256:h(tail),byteSize:tail.length},tail),null);
 assert.equal(inspectRubiSource({...p,role:"GERAL"},b),null);
 assert.equal(rubiSourcePlan(scope,v,closed+1,now+60000,now),null);
 assert.equal(rubiSourcePlan(scope,{...v,lastCloseMs:now},closed-1,now+60000,now),null);
 assert.notEqual(p.key,rubiSourcePlan("b".repeat(64),v,closed-1,now+60000,now)?.key);
});
test("independent whole-object verification, receipt CAS/replay and present-read required",async()=>{
 const {b,p}=fixture(),{privateKey,publicKey}=generateKeyPairSync("ed25519"),pub=publicKey.export({format:"der",type:"spki"});
 const sig=new AbortController().signal;let persisted:string|null=null,writes=0,reads=0,available=true,live=true;
 const store={read:async()=>persisted?{etag:'"'+etag+'"',body:persisted}:null,cas:async(k:string,prior:string|null,raw:string)=>{
  assert.equal(k,p.receiptKey);assert.equal(prior,null);if(persisted)return false;persisted=raw;writes++;return true;}};
 const fetch=async()=>{reads++;return available?b:null};
 const call=()=>conserveRubiSource(p,etag,privateKey,pub,fetch,store,async()=>live,sig,()=>now);
 const a=await call();assert.ok(a);assert.equal(a.sourceRelease,false);assert.equal(a.kind,"source_conserved");
 assert.equal((await call())?.receiptSha256,a.receiptSha256);assert.equal(writes,1);assert.equal(reads,2);
 available=false;assert.equal(await call(),null);available=true;
 live=false;assert.equal(await call(),null);live=true;
 persisted=String(persisted).replace("source_conserved","source_released");assert.equal(await call(),null);
 assert.equal(writes,1);
});
test("revocation during verification or conflict cannot issue a new receipt",async()=>{
 const {b,p}=fixture(),{privateKey,publicKey}=generateKeyPairSync("ed25519"),pub=publicKey.export({format:"der",type:"spki"});let count=0,writes=0;
 const store={read:async()=>null,cas:async()=>{writes++;return true;}};
 const r=await conserveRubiSource(p,etag,privateKey,pub,async()=>b,store,async()=>++count===1,new AbortController().signal,()=>now);
 assert.equal(r,null);assert.equal(writes,0);
});
