import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {indexRubiVisitObject,visitObjectBinding,type ExpectedVisit,type OpenGet} from "../src/pdv-legal/rubi-visit-r2-contract.ts";
import {createRubiVisitCatalog,type CatalogStore,type PublishAuthority,type ResolveRead} from "../src/pdv-legal/rubi-visit-catalog.ts";
import {respondRubiVisitRange} from "../src/pdv-legal/rubi-visit-r2-playback.ts";
const now=1800000000000,hash=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const scope=[{organization:"org",unit:"unit",establishment:"site",installation:"a",camera:"ca",scope:hash("a"),repository:"repo"},
 {organization:"org",unit:"unit",establishment:"site",installation:"b",camera:"cb",scope:hash("b"),repository:"repo"}];
const slot={visitRef:hash("visit"),viewVersion:hash("view")},rev=hash("revision"),proof=hash("independent");
const bytes=Buffer.alloc(65539,31),expected=scope.map((s,i)=>({object:{...s,visit:"visit",object:"clip"+i,generation:"generation",etag:"etag"+i},
 sha256:hash(bytes),byteSize:bytes.length,captureStartMs:now-2000,captureEndMs:now-1000,expiresMs:now+60000})) as [ExpectedVisit,ExpectedVisit];
const a:PublishAuthority={slot,revision:rev,proofRef:proof,kind:"verified_visit",expected,validUntilMs:now+10000};
const ctl=new AbortController(),signal=ctl.signal;
const target={principal:"principal",...slot,role:"ordinary" as const};
const live:ResolveRead=async()=>({principal:target.principal,organization:"org",slot,revision:rev,proofRef:proof,validUntilMs:now+10000});
const pub=async()=>a, revoke=async()=>({slot,revision:hash("revoked")});
const headers=(e:ExpectedVisit,n:number,range?:string)=>["Content-Type","video/mp4","ETag",'"'+e.object.etag+'"',"x-amz-meta-rubi-vinculo",visitObjectBinding(e.object),
 "x-amz-meta-rubi-versao",e.object.generation,"Content-Length",String(n),...(range?["Content-Range",range]:[])];
function setup(){
 let record:{etag:string;body:string}|null=null,reads=0,writes=0,indexes=0;
 const store:CatalogStore={
  async read(){reads++;return record?{...record}:null;},
  async cas(_k,previous,body){if(previous!==(record?.etag??null))return false;writes++;record={etag:'"etag'+writes+'"',body};return true;}
 };
 const cfg={enabled:true,scope,sealKey:Buffer.alloc(32,42)};
 const index=async(e:ExpectedVisit,s:AbortSignal)=>{
  indexes++;
  const open:OpenGet=async()=>({status:200,headers:headers(e,bytes.length),body:(async function*(){yield bytes.subarray(0,3);yield bytes.subarray(3,65537);yield bytes.subarray(65537);})(),close:()=>{}});
  return indexRubiVisitObject(scope,e,open,s,()=>now);
 };
 const create=()=>createRubiVisitCatalog(cfg,store,index,()=>now)!;
 return {store,cfg,create,index,counts:()=>({reads,writes,indexes}),tamper:()=>{record!.body=record!.body.replace("published","pub1ished");}};
}
test("pair publication persists one seal+block index, replay in new service does not re-read media",async()=>{
 const x=setup(),c=x.create(),r=await c.publish(slot,pub,signal);
 assert.equal(r?.state,"published");assert.equal(r?.sourceRelease,false);
 assert.deepEqual(x.counts().indexes,2);
 assert.deepEqual(await x.create().publish(slot,pub,signal),r);
 assert.equal(x.counts().writes,1);assert.equal(x.counts().indexes,2);
 const grant=await x.create().authorizePlayback(live)(target,signal);
 assert.deepEqual(grant?.pair[0].blocks,[hash(bytes.subarray(0,65536)),hash(bytes.subarray(65536))]);
 assert.equal(grant?.revision,r?.receipt);
});
test("second angle failure and authority replacement leave no published slot",async()=>{
 const x=setup();let n=0;
 const c=createRubiVisitCatalog(x.cfg,x.store,async()=>++n===1?[hash(bytes.subarray(0,65536)),hash(bytes.subarray(65536))]:null,()=>now)!;
 assert.equal(await c.publish(slot,pub,signal),null);assert.equal(x.counts().writes,0);
 n=0;assert.equal(await x.create().publish(slot,async()=>++n===1?a:{...a,revision:hash("changed")},signal),null);
 assert.equal(x.counts().writes,0);
});
test("approximate window never grants verified playback; changed view cannot replace slot",async()=>{
 const x=setup(),c=x.create();
 assert.equal((await c.publish(slot,async()=>({...a,kind:"approximate_window",proofRef:null}),signal))?.state,"published");
 assert.equal(await c.authorizePlayback(live)(target,signal),null);
 const s={...slot,viewVersion:hash("other")};
 assert.equal(await c.publish(s,async()=>({...a,slot:s}),signal),null);
 assert.equal(x.counts().writes,1);
});
test("revocation tombstone survives restart, denies read and stale publish",async()=>{
 const x=setup(),c=x.create();await c.publish(slot,pub,signal);
 const revoked=await c.revoke(slot,revoke,signal);assert.equal(revoked?.state,"revoked");assert.equal(revoked?.sourceRelease,false);
 const next=x.create();assert.equal(await next.authorizePlayback(live)(target,signal),null);
 assert.equal(await next.publish(slot,pub,signal),null);assert.deepEqual(await next.revoke(slot,revoke,signal),revoked);
 assert.equal(x.counts().writes,2);
 const y=setup(),before=y.create();await before.revoke(slot,revoke,signal);
 assert.equal(await before.publish(slot,pub,signal),null);assert.equal(y.counts().indexes,0);
});
test("tampered catalog, live tenant/revision/session/proof failure and expired rights fail closed",async()=>{
 const x=setup(),c=x.create();await c.publish(slot,pub,signal);
 const grant=(await live(target,signal))!;
 for(const wrong of [{...grant,organization:"foreign"},{...grant,revision:hash("other")},{...grant,proofRef:hash("other")},{...grant,validUntilMs:now}]){
  assert.equal(await c.authorizePlayback(async()=>wrong)(target,signal),null);
 }
 assert.equal(await c.authorizePlayback(async()=>null)(target,signal),null);
 x.tamper();assert.equal(await c.authorizePlayback(live)(target,signal),null);assert.equal(await c.publish(slot,pub,signal),null);
});
test("concurrent revocation during native Range prevents bytes, despite valid first block",async()=>{
 const x=setup(),c=x.create();await c.publish(slot,pub,signal);
 let opened=0,closed=0;
 const response=await respondRubiVisitRange({enabled:true,target,scope,method:"GET",headers:new Headers({range:"bytes=0-7"})},c.authorizePlayback(live),
  async()=>{opened++;return {status:206,headers:headers(expected[0],65536,"bytes 0-65535/65539"),
   body:(async function*(){await c.revoke(slot,revoke,signal);yield bytes.subarray(0,65536);})(),close:()=>{closed++;}};},signal,()=>now);
 assert.equal(response.status,404);assert.equal((await response.arrayBuffer()).byteLength,0);assert.equal(opened,1);assert.equal(closed,1);
});
test("unknown write outcome is recovered by read of exact sealed slot, no resend",async()=>{
 const x=setup(),store={...x.store,cas:async(...args:Parameters<CatalogStore["cas"]>)=>{await x.store.cas(...args);throw Error("response lost");}};
 const c=createRubiVisitCatalog(x.cfg,store,x.index,()=>now)!;
 assert.equal(await c.publish(slot,pub,signal),null);
 assert.equal((await x.create().publish(slot,pub,signal))?.state,"published");
 assert.equal(x.counts().indexes,2);assert.equal(x.counts().writes,1);
});
