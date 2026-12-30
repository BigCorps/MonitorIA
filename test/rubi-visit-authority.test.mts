import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {authorityScopeDigest,createRubiVisitAuthority,type RubiBindings} from "../src/pdv-legal/rubi-visit-authority.ts";
import {createRubiVisitCatalog,type CatalogStore,type PublishAuthority} from "../src/pdv-legal/rubi-visit-catalog.ts";
import {visitObjectBinding,type ExpectedVisit} from "../src/pdv-legal/rubi-visit-r2-contract.ts";
const h=(s:string)=>createHash("sha256").update(s).digest("hex");
const uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=1800000000000,slot={visitRef:h("visit"),viewVersion:h("view")},s=new AbortController().signal;
const scope=[{organization:uuid(1),unit:"unit",establishment:"site",installation:"a",camera:uuid(2),scope:h("scope-a"),repository:"repo"},
 {organization:uuid(1),unit:"unit",establishment:"site",installation:"b",camera:uuid(3),scope:h("scope-b"),repository:"repo"}];
const bindings:RubiBindings={organizationId:uuid(1),siteId:uuid(4),moduleId:uuid(5),branchCode:"unit",terminalId:"1",zoneId:uuid(6),zonePolygonHash:h("polygon"),
 cameras:[{agentId:uuid(7),profileId:uuid(8),planCode:"standard"},{agentId:uuid(9),profileId:uuid(10),planCode:"intensive"}]};
const expected=scope.map((v,i)=>({object:{...v,visit:slot.visitRef,object:"clip-"+i,generation:"gen-"+i,etag:"etag-"+i},
 sha256:h("clip"),byteSize:4,captureStartMs:now-5000,captureEndMs:now-3000,expiresMs:now+60_000})) as [ExpectedVisit,ExpectedVisit];
const sd=authorityScopeDigest(scope,bindings),keys=generateKeyPairSync("ed25519"),publicKeySpki=keys.publicKey.export({format:"der",type:"spki"});
const body={v:1,scopeDigest:sd,slot,issuedAtMs:now-1000,previousRevision:null,state:"active",kind:"verified_visit",validUntilMs:now+10000,expected,
 civil:{kind:"civil_frame_chain_v1",visitIdentity:slot.visitRef,angles:expected.map(e=>({camera:e.object.camera,clipBinding:visitObjectBinding(e.object),
 sourceManifestSha256:h("source"),frameEvidenceSha256:h("frames"),anchorSha256:h("anchor"),firstMs:e.captureStartMs,lastExclusiveMs:e.captureEndMs,maxGapMs:100,maxClockErrorMs:30}))}};
const wire=(value:unknown,key=keys.privateKey)=>{const b=JSON.stringify(value);return JSON.stringify({body:b,signature:sign(null,Buffer.from("rubi-independent-authority-v1\0"+sd+"\0"+b),key).toString("hex")});};
const target={...slot,principal:uuid(11),role:"ordinary" as const};
function setup(){
 const root=mkdtempSync(join(tmpdir(),"rubi-auth-")),dbPath=join(root,"cas.sqlite");
 let db=new DatabaseSync(dbPath);db.exec("create table kv(key text primary key,etag text not null,body text not null)");
 let writes=0,live=true,principal=true,onBinding:(()=>Promise<void>)|null=null;
 const store:CatalogStore={
  async read(k){return db.prepare("select etag,body from kv where key=?").get(k) as {etag:string;body:string}|undefined??null;},
  async cas(k,prev,b){const tag='"'+h(b)+'"';const r=prev===null?db.prepare("insert or ignore into kv values(?,?,?)").run(k,tag,b):
   db.prepare("update kv set etag=?,body=? where key=? and etag=?").run(tag,b,k,prev);writes+=Number(r.changes);return r.changes===1;}
 };
 const config={enabled:true,scope,bindings,publicKeySpki};
 const open=()=>createRubiVisitAuthority(config,store,async()=>{await onBinding?.();return live?now+5000:null;},async()=>principal?now+4000:null,()=>now)!;
 return {open,store,config,restart(){db.close();db=new DatabaseSync(dbPath);},close(){db.close();rmSync(root,{recursive:true,force:true});},
  denyBinding(){live=false;},denyPrincipal(){principal=false;},onBinding(f:()=>Promise<void>){onBinding=f;},writes:()=>writes};
}
test("signed authority persists across SQLite close/reopen; exact proof and catalog pair, no free grant",async()=>{
 const x=setup();try{
  const a=x.open(),r=await a.acceptSignedDecision(slot,wire(body),s);assert.equal(r?.state,"active");
  x.restart();assert.deepEqual(await x.open().acceptSignedDecision(slot,wire(body),s),r);assert.equal(x.writes(),1);
  const g=await x.open().publication(slot,s);assert.equal(g?.revision,r?.revision);assert.ok(g?.proofRef);
  const c=createRubiVisitCatalog({enabled:true,scope,sealKey:Buffer.alloc(32,1)},x.store,async()=>[h("clip")],()=>now)!;
  assert.equal((await c.publish(slot,x.open().publication,s))?.state,"published");
  assert.ok(await c.authorizePlayback(x.open().reading)(target,s));
  x.denyPrincipal();assert.equal(await c.authorizePlayback(x.open().reading)(target,s),null);
  x.denyBinding();assert.equal(await x.open().publication(slot,s),null);
 }finally{x.close();}
});
test("unsigned, wrong issuer, wrong scope, wrong anchor/generation and no civil proof fail closed",async()=>{
 const x=setup();try{
  const a=x.open();const other=generateKeyPairSync("ed25519").privateKey;
  for(const w of [wire(body,other),wire({...body,scopeDigest:h("foreign")}),wire({...body,civil:null}),
   wire({...body,civil:{...body.civil,angles:[{...body.civil.angles[0],clipBinding:h("new-generation")},body.civil.angles[1]]}}),
   wire({...body,civil:{...body.civil,angles:[{...body.civil.angles[0],maxGapMs:1000},body.civil.angles[1]]}}),
   wire({...body,expected:[{...expected[0],object:{...expected[0].object,visit:h("unrelated")}},expected[1]]}),
   wire({...body,validUntilMs:now+200000})])assert.equal(await a.acceptSignedDecision(slot,w,s),null);
  assert.equal(x.writes(),0);assert.equal(await a.publication(slot,s),null);
  const changed=createRubiVisitAuthority({...x.config,bindings:{...bindings,zonePolygonHash:h("edited-polygon")}},x.store,async()=>now+5000,async()=>now+4000,()=>now)!;
  assert.equal(await changed.acceptSignedDecision(slot,wire(body),s),null);
 }finally{x.close();}
});
test("approximate with no civil claim can be separately catalogued but never grants verified reader",async()=>{
 const x=setup();try{
  const a=x.open();assert.equal((await a.acceptSignedDecision(slot,wire({...body,kind:"approximate_window",civil:null}),s))?.state,"active");
  assert.equal((await a.publication(slot,s))?.kind,"approximate_window");assert.equal(await a.reading(target,s),null);
  assert.equal(await a.acceptSignedDecision(slot,wire(body),s),null);
 }finally{x.close();}
});
test("signed revocation CAS denies catalog after restart and refuses replay of prior active decision",async()=>{
 const x=setup();try{
  const a=x.open(),r=await a.acceptSignedDecision(slot,wire(body),s);
  const revoke={v:1,scopeDigest:sd,slot,issuedAtMs:now,previousRevision:r!.revision,state:"revoked"};
  assert.equal(await a.acceptSignedDecision(slot,wire({...revoke,previousRevision:h("wrong")}),s),null);
  const z=await a.acceptSignedDecision(slot,wire(revoke),s);assert.equal(z?.state,"revoked");
  x.restart();assert.equal(await x.open().reading(target,s),null);assert.equal(await x.open().publication(slot,s),null);
  assert.equal((await x.open().revocation(slot,s))?.revision,z?.revision);
  assert.equal(await x.open().acceptSignedDecision(slot,wire(body),s),null);
 }finally{x.close();}
});
test("revocation concurrent with live binding check is re-read, never returns stale grant",async()=>{
 const x=setup();try{
  const a=x.open(),r=await a.acceptSignedDecision(slot,wire(body),s);
  x.onBinding(async()=>{assert.ok(await a.acceptSignedDecision(slot,wire({v:1,scopeDigest:sd,slot,issuedAtMs:now,previousRevision:r!.revision,state:"revoked"}),s));});
  assert.equal(await a.reading(target,s),null);
 }finally{x.close();}
});
test("revocation before publication creates tombstone; lost CAS response reconciles only identical wire",async()=>{
 const x=setup();try{
  const wrapped={...x.store,cas:async(...args:Parameters<CatalogStore["cas"]>)=>{await x.store.cas(...args);throw Error("lost");}};
  const a=createRubiVisitAuthority(x.config,wrapped,async()=>now+5000,async()=>now+4000,()=>now)!;
  const w=wire({v:1,scopeDigest:sd,slot,issuedAtMs:now,previousRevision:null,state:"revoked"});
  assert.equal(await a.acceptSignedDecision(slot,w,s),null);assert.equal((await x.open().acceptSignedDecision(slot,w,s))?.state,"revoked");
  assert.equal(await x.open().acceptSignedDecision(slot,wire(body),s),null);assert.equal(x.writes(),1);
 }finally{x.close();}
});
