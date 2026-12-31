import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createHash,randomUUID} from "node:crypto";
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {LiteArchive,roles,archiveScope,type Lease,type Restored} from "../infra/android-lite/archive";
import {collect,pathsFor} from "../infra/android-lite/archive-worker";
import {r2Archive,validR2,type ArchivePort,type ObjectRef} from "../infra/android-lite/archive-port";
import {beginRubiClosureJournal} from "../agent/src/v102/rubi-closure-journal.js";
import type {ClosedSegment} from "../infra/android-lite/journal-reader";
import {SOURCE_MAX} from "../src/pdv-legal/rubi-source-conservation";

const hour=3600000, start=Date.now()-180000;
function grant():Lease{
  return {enabled:true,fromMs:start-hour,untilMs:start+72*hour,organizationId:randomUUID(),agentId:randomUUID(),
    namespaceId:randomUUID(),installationId:randomUUID(),siteId:randomUUID(),
    cameras:{CAIXA:randomUUID(),GERAL:randomUUID()},kbps:[1074,512]};
}
const hash=(b:Buffer)=>createHash("sha256").update(b).digest("hex");
function item(g:Lease,at=start,n=0,role:"CAIXA"|"GERAL"="CAIXA"):ClosedSegment{
  const body=Buffer.alloc(940,n+1);
  return {cameraId:g.cameras[role],epoch:randomUUID(),sequence:n,name:String(at)+"-"+String(n).padStart(6,"0")+".ts",
    observedMs:at,relativeStartUs:n*3000000,relativeEndUs:(n+1)*3000000,mtimeNs:String(at)+"000000",
    independentCivilProof:false,bytes:body.length,body,digest:"a".repeat(64),previous:"b".repeat(64),cursor:randomUUID(),
    sha256:hash(body),continuity:n?"next":"start"};
}
class Mock implements ArchivePort{
  objects=new Map<string,Buffer>();offline=false;corrupt=false;afterGet=()=>{};
  async create(p:ObjectRef,b:Buffer){
    if(this.offline)throw Error("offline");
    if(!this.objects.has(p.key))this.objects.set(p.key,Buffer.from(b));
    return '"etag"';
  }
  async get(p:ObjectRef,tag:string){
    if(this.offline || tag!=='"etag"')throw Error("read");
    const b=Buffer.from(this.objects.get(p.key)!);
    if(this.corrupt)b[b.length-1]^=1;
    this.afterGet();
    return b;
  }
  async current(p:ObjectRef,t:string){return t==='"etag"'&&!this.offline&&this.objects.has(p.key);}
}
function setup(){
  const state={now:start+90000,grant:grant(),db:new DatabaseSync(":memory:"),port:new Mock(),free:true};
  return Object.assign(state,{a:new LiteArchive(state.db,state.grant,state.port,()=>state.now,()=>state.free)});
}
async function read(it:AsyncGenerator<Restored>){
  const rows:Restored[]=[];
  for await(const row of it)rows.push(row);
  return rows;
}
test("private collector survives process loss and the disappearance of both short Agent rings",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"lite-r2-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const g=grant(),dbpath=join(dir,"spool.sqlite"),root=join(dir,"clip-buffer"),port=new Mock();
  let db=new DatabaseSync(dbpath),now=Date.now()+90000;
  const from=Date.now()-10000,paths:string[]=[];
  let a=new LiteArchive(db,g,port,()=>now);
  for(const [i,role] of roles.entries()){
    const cameraId=g.cameras[role],directory=join(root,cameraId),prefix=String(from)+"-";
    mkdirSync(directory,{recursive:true,mode:0o700});
    const file=join(directory,prefix+"000000.ts");
    writeFileSync(file,Buffer.alloc(940,i+1),{mode:0o600});paths.push(file);
    const w=beginRubiClosureJournal({cameraId,directory,prefix,protect:()=>()=>{},report:()=>assert.fail(),
      readFilesystem:async()=>({bsize:4096,bavail:10000000})});
    assert.ok(w); w.ingest(Buffer.from(prefix+"000000.ts,0.000000,3.000000\n"));await w.finish();
    assert.equal(await collect(a,root,g,role,()=>now),1);
    assert.equal(await collect(a,root,g,role,()=>now),0);
  }
  assert.equal(a.status().pending,2);db.close();
  assert.ok(paths.every(p=>existsSync(p)));
  rmSync(root,{recursive:true});
  db=new DatabaseSync(dbpath);a=new LiteArchive(db,g,port,()=>now);
  assert.equal(await a.publishOne(),true);assert.equal(await a.publishOne(),true);
  assert.equal(await a.publishOne(),false);assert.equal(await a.trimOne(),false);
  now+=3*hour;
  assert.equal(await a.trimOne(),true);assert.equal(await a.trimOne(),true);
  assert.equal(a.status().localBytes,0);
  assert.ok((await a.probePair())!.oldestPairAgeMs>=3*hour);
  now=from+30*hour-60000;
  for(const [i,role] of roles.entries()){
    const rows=await read(a.restore(role,from,from+20000));assert.equal(rows.length,1);
    assert.deepEqual(rows[0].body,Buffer.alloc(940,i+1));
    assert.equal(rows[0].independentCivilProof,false);
  }
  now+=600000;a.expireIndex();assert.equal(a.status().packs,0);
  await assert.rejects(read(a.restore("CAIXA",from,from+20000)));db.close();
});
test("R2 interruption, corrupt read, lost ACK, blocked trim, recovery and idempotence",async()=>{
  const x=setup(),s=item(x.grant);
  x.a.stage("CAIXA",[s],null);
  x.port.offline=true;await assert.rejects(x.a.publishOne());
  assert.equal(x.a.cursor("CAIXA"),s.cursor);assert.ok(x.a.status().localBytes);
  assert.equal(await x.a.publishOne(),false);
  x.now+=50000;x.port.offline=false;x.port.corrupt=true;
  await assert.rejects(x.a.publishOne());assert.equal(x.a.status().pending,1);
  x.port.corrupt=false;x.now+=50000;assert.ok(await x.a.publishOne());
  assert.equal(x.port.objects.size,1);
  x.now+=3*hour;x.port.offline=true;await assert.rejects(x.a.trimOne());
  assert.ok(x.a.status().localBytes);
  x.port.offline=false;x.now+=50000;assert.ok(await x.a.trimOne());
  x.port.corrupt=true;await assert.rejects(read(x.a.restore("CAIXA",start,x.now)));
  x.port.corrupt=false;const rows=await read(x.a.restore("CAIXA",start,x.now));
  assert.deepEqual(rows[0].body,s.body);assert.equal(x.a.status().sourceRelease,false);
  x.db.close();
});
test("neither an expired upload nor a single broken object starves the second camera",async()=>{
  const x=setup();x.a.stage("CAIXA",[item(x.grant)],null);x.port.offline=true;
  await assert.rejects(x.a.publishOne());x.now+=31*hour;
  x.port.offline=false;x.a.stage("GERAL",[item(x.grant,x.now-11000,0,"GERAL")],null);
  assert.ok(await x.a.publishOne());x.a.expireIndex();assert.equal(x.a.status().expired,1);
  assert.equal(x.a.status().pending,1);assert.equal(x.a.status().packs,2);x.db.close();
});
test("wrong camera, stale cursor, low headroom, altered manifest, grant expiry and changed camera scope",async()=>{
  const x=setup(),s=item(x.grant);
  assert.throws(()=>x.a.stage("GERAL",[s],null));
  assert.throws(()=>x.a.stage("CAIXA",[{...s,body:Buffer.alloc(940)}],null));
  x.free=false;assert.throws(()=>x.a.stage("CAIXA",[s],null));x.free=true;
  assert.equal(x.a.cursor("CAIXA"),null);
  x.a.stage("CAIXA",[s],null);assert.throws(()=>x.a.stage("CAIXA",[item(x.grant,start,1)],null));
  assert.throws(()=>new LiteArchive(x.db,{...x.grant,siteId:randomUUID()},x.port,()=>x.now));
  assert.throws(()=>archiveScope({...x.grant,cameras:{CAIXA:s.cameraId,GERAL:s.cameraId}}));
  assert.ok(await x.a.publishOne());x.db.exec("UPDATE packs SET info='[null]'");
  await assert.rejects(read(x.a.restore("CAIXA",start,x.now)));
  x.now=x.grant.untilMs;
  await assert.rejects(x.a.trimOne());await assert.rejects(read(x.a.restore("CAIXA",start,x.now)));
  x.db.close();
});
test("revoked grant during read prevents receipt and delivery",async()=>{
  const x=setup();x.a.stage("CAIXA",[item(x.grant)],null);
  x.port.afterGet=()=>{x.grant.enabled=false;};
  await assert.rejects(x.a.publishOne());
  x.grant.enabled=true;assert.equal(x.a.status().pending,1);
  x.now+=50000;x.port.afterGet=()=>{};await x.a.publishOne();
  x.port.afterGet=()=>{x.grant.enabled=false;};await assert.rejects(read(x.a.restore("CAIXA",start,x.now)));x.db.close();
});
test("archive rejects unsafe inputs before any request and never consumes oversized sources",async()=>{
  const x=setup(),r={accountId:"f".repeat(32),bucket:"synthetic",accessKeyId:randomUUID(),secretAccessKey:randomUUID()};
  const host=r.accountId+".r2.cloudflarestorage.com";
  assert.ok(validR2(r,host));assert.throws(()=>r2Archive(r,host+".invalid",x.a.scope));
  assert.throws(()=>pathsFor(x.grant.namespaceId,{NODE_ENV:"test",MONITORIA_LITE_TIMELINE:"/tmp/other"}));
  const port=r2Archive(r,host,x.a.scope);
  await assert.rejects(port.create({key:"origens/v1/"+"a".repeat(64)+"/"+"b".repeat(64)+".rbs",byteSize:55},Buffer.alloc(55)));
  port.close();
  const large=Buffer.alloc(SOURCE_MAX);
  assert.throws(()=>x.a.stage("CAIXA",[{...item(x.grant),body:large,sha256:hash(large),bytes:large.length}],null));
  assert.equal(x.a.cursor("CAIXA"),null);x.db.close();
});

test("accelerated 30-hour two-channel run ages local bytes independently of the remote window",async()=>{
  const x=setup();
  const sources={CAIXA:randomUUID(),GERAL:randomUUID()};
  const groups=30*60;
  // Tiny synthetic payloads at 3s intervals. This tests policy and indexing,
  // not wall-clock endurance, codec behaviour or network capacity.
  for(let m=0;m<groups;m++){
    const t=start+m*60000;
    x.now=t+70000;
    for(const role of roles){
      const batch=Array.from({length:20},(_,i)=>{
        const n=m*20+i;
        return {...item(x.grant,t+3000*i,n,role),epoch:sources[role],name:start+"-"+String(n).padStart(6,"0")+".ts"};
      });
      x.a.stage(role,batch,x.a.cursor(role));assert.ok(await x.a.publishOne());
    }
    while(await x.a.trimOne()){ /* bounded by number of uploaded batches */ }
    x.a.expireIndex();
  }
  assert.equal(x.a.status().packs,3600);
  assert.equal(x.a.status().pending,0);
  assert.equal(x.db.prepare("SELECT count(*) n FROM packs WHERE copy IS NOT NULL").get()!.n,240);
  const info=await x.a.probePair();assert.ok(info && info.oldestPairAgeMs>29*hour);
  for(const role of roles){
    let received=0;
    for await(const segment of x.a.restore(role,x.now-30*hour,x.now)){
      assert.equal(segment.sequence,4+received);
      assert.equal(segment.cameraId,x.grant.cameras[role]);received++;
    }
    assert.equal(received,35996);
  }
  x.db.close();
});

test("the AWS client uses create-only and ETag conditions and rejects a truncated object",async t=>{
  const {S3Client}=await import("@aws-sdk/client-s3");
  const {Readable}=await import("node:stream");
  const calls:string[]=[];
  let fail=false;
  const tag='"bound"',bytes=Buffer.alloc(32);
  t.mock.method(S3Client.prototype,"send",async (command:{constructor:{name:string};input:Record<string,unknown>})=>{
    const op=command.constructor.name;
    const input=command.input;
    calls.push(op);assert.equal(input.Bucket,"example-private");
    if(op==="PutObjectCommand"){
      assert.equal(input.IfNoneMatch,"*");
      throw {$metadata:{httpStatusCode:412}};
    }
    if(op==="GetObjectCommand"){
      assert.equal(input.IfMatch,tag);
      return {ETag:tag,ContentLength:32,$metadata:{httpStatusCode:200},
        Body:Readable.from([fail?bytes.subarray(2):bytes])};
    }
    assert.equal(op,"HeadObjectCommand");
    if(calls.length>2)assert.equal(input.IfMatch,tag);
    return {ContentLength:32,ETag:tag};
  });
  const x=setup(),r={accountId:"c".repeat(32),bucket:"example-private",accessKeyId:randomUUID(),secretAccessKey:randomUUID()};
  const port=r2Archive(r,r.accountId+".r2.cloudflarestorage.com",x.a.scope);
  const ref={key:"origens/v1/"+x.a.scope+"/"+hash(bytes)+".rbs",byteSize:32};
  try{
    assert.equal(await port.create(ref,bytes),tag);
    assert.deepEqual(await port.get(ref,tag),bytes);
    assert.ok(await port.current(ref,tag));
    fail=true;await assert.rejects(port.get(ref,tag));
    assert.deepEqual(calls,["PutObjectCommand","HeadObjectCommand","GetObjectCommand","HeadObjectCommand","GetObjectCommand"]);
  }finally{port.close();x.db.close();}
});

test("an exhausted queue keeps the last checkpoint and does not occupy the other camera's space",async()=>{
  const x=setup();x.grant.kbps=[1,512];
  const body=Buffer.alloc(2160000);
  assert.throws(()=>x.a.stage("CAIXA",[{...item(x.grant),bytes:body.length,body,sha256:hash(body)}],null));
  assert.equal(x.a.cursor("CAIXA"),null);
  const other=item(x.grant,start,0,"GERAL");
  x.a.stage("GERAL",[other],null);
  assert.ok(await x.a.publishOne());assert.equal(x.a.cursor("GERAL"),other.cursor);
  x.db.close();
});
