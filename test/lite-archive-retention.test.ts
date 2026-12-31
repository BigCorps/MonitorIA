import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {createHash,randomUUID} from "node:crypto";
import {LiteArchive,roles,LOCAL_MS,OUTAGE_MS,WINDOW_MS,type Lease,type Restored} from "../infra/android-lite/archive";
import type {ArchivePort} from "../infra/android-lite/archive-port";
import type {ClosedSegment} from "../infra/android-lite/journal-reader";

const slot=300000,origin=1800000000000;
function setup(){
  const db=new DatabaseSync(":memory:"),objects=new Map<string,Buffer>();
  const lease:Lease={enabled:true,fromMs:origin,untilMs:origin+2*WINDOW_MS,
    namespaceId:randomUUID(),installationId:randomUUID(),agentId:randomUUID(),
    organizationId:randomUUID(),siteId:randomUUID(),kbps:[1074,512],
    cameras:{CAIXA:randomUUID(),GERAL:randomUUID()}};
  const network={offline:false,corrupt:false,reads:0,now:origin+4*slot+95000,afterGet:()=>{}};
  const store:ArchivePort={
    async current(){throw Error("HEAD is insufficient");},
    async create(p,b){
      if(network.offline)throw Error("offline");
      if(!objects.has(p.key))objects.set(p.key,Buffer.from(b));
      return '"exact"';
    },
    async get(p,tag){
      network.reads++;
      if(network.offline)throw Error("offline");
      assert.equal(tag,'"exact"');
      if(!objects.has(p.key))throw Object.assign(Error("missing"),{name:"NoSuchKey",$metadata:{httpStatusCode:404}});
      const bytes=Buffer.from(objects.get(p.key)!);
      if(network.corrupt)bytes[12]^=1;
      network.afterGet();
      return bytes;
    }
  };
  const archive=new LiteArchive(db,lease,store,()=>network.now);
  function stage(role:typeof roles[number],pos:number){
    const body=Buffer.alloc(940,pos+1),at=origin+pos*slot+3000;
    const item:ClosedSegment={cameraId:lease.cameras[role],name:at+"-000000.ts",bytes:body.length,
      sequence:0,epoch:randomUUID(),observedMs:at,mtimeNs:String(at)+"000000",body,
      sha256:createHash("sha256").update(body).digest("hex"),cursor:randomUUID(),
      digest:"a".repeat(64),previous:"0".repeat(64),continuity:"start",
      relativeStartUs:0,relativeEndUs:3000000,independentCivilProof:false};
    archive.stage(role,[item],archive.cursor(role));
    return item;
  }
  return {network,db,archive,lease,stage,objects};
}
async function read(it:AsyncGenerator<Restored>){
  const out:Restored[]=[];
  for await(const row of it)out.push(row);
  return out;
}

test("verified local copies bridge an R2 outage without pretending to restore from R2",async t=>{
  const {db,network,archive,stage}=setup();
  t.after(()=>db.close());
  const first=stage("CAIXA",0);
  await archive.publishOne();
  const second=stage("CAIXA",1);
  network.offline=true;
  network.now=origin+LOCAL_MS+OUTAGE_MS-1;
  const reads=network.reads;
  const items=await read(archive.recover("CAIXA",origin,network.now));
  assert.deepEqual(items.map(i=>i.body),[first.body,second.body]);
  assert.ok(items.every(i=>i.independentCivilProof===false));
  assert.equal(archive.status().pending,1);
  assert.equal(network.reads,reads);
  await assert.rejects(read(archive.restore("CAIXA",origin,network.now)));
  await assert.rejects(read(archive.recover("GERAL",origin,network.now)));
  network.now+=slot*2;
  await assert.rejects(read(archive.recover("CAIXA",origin,network.now)));
  network.offline=false;
  assert.ok(await archive.publishOne());
  assert.equal(archive.status().pending,0);
  assert.equal((await read(archive.recover("CAIXA",origin,network.now))).length,2);
});
test("bad local copy requires a verified remote object, never leaks cache bytes",async t=>{
  const {db,network,archive,stage}=setup();
  t.after(()=>db.close());
  const original=stage("CAIXA",0);
  await archive.publishOne();
  db.exec("UPDATE packs SET copy=zeroblob(byteSize)");
  const [item]=await read(archive.recover("CAIXA",origin,network.now));
  assert.deepEqual(item.body,original.body);
  network.corrupt=true;
  await assert.rejects(read(archive.recover("CAIXA",origin,network.now)));
  stage("GERAL",0);
  db.exec("UPDATE packs SET copy=zeroblob(byteSize) WHERE role='GERAL'");
  await assert.rejects(read(archive.recover("GERAL",origin,network.now)));
  assert.equal(archive.status().pending,1);
});
test("trimming requires an independent byte-for-byte read and the same live lease",async t=>{
  const {db,network,archive,lease,stage}=setup();
  t.after(()=>db.close());
  stage("CAIXA",0);
  await archive.publishOne();
  const before=archive.status().localBytes;
  network.now=origin+LOCAL_MS+2999;
  assert.equal(await archive.trimOne(),false);
  assert.equal(network.reads,1);
  network.now++;
  network.corrupt=true;
  await assert.rejects(archive.trimOne());
  assert.equal(network.reads,2);
  assert.equal(archive.status().localBytes,before);
  assert.equal(archive.status().pending,0);
  network.corrupt=false;
  network.now+=50000;
  network.afterGet=()=>{lease.enabled=false;};
  await assert.rejects(archive.trimOne());
  lease.enabled=true;
  assert.equal(archive.status().localBytes,before);
  network.afterGet=()=>{};
  network.now+=50000;
  assert.ok(await archive.trimOne());
  assert.equal(archive.status().localBytes,0);
  assert.equal(archive.status().sourceRelease,false);
  assert.equal((await read(archive.recover("CAIXA",origin,network.now))).length,1);
});
test("confirmed missing object re-enters the existing guarded queue before any trim",async t=>{
  const {db,archive,network,stage,objects}=setup();
  t.after(()=>db.close());
  const first=stage("CAIXA",0);
  await archive.publishOne();
  const [key]=objects.keys();
  objects.clear();
  network.now+=LOCAL_MS;
  await assert.rejects(archive.trimOne(),{name:"NoSuchKey"});
  assert.equal(archive.status().pending,1);
  assert.equal(archive.coverage().channels[0].verifiedSlots,0);
  assert.equal(archive.cursor("CAIXA"),first.cursor);
  assert.equal(await archive.publishOne(),false);
  assert.deepEqual((await read(archive.recover("CAIXA",origin,network.now)))[0].body,first.body);
  network.now+=45000;
  assert.ok(await archive.publishOne());
  assert.deepEqual([...objects.keys()],[key]);
  assert.equal(archive.status().pending,0);
  assert.ok(await archive.trimOne());
  assert.equal(archive.status().localBytes,0);
  assert.deepEqual((await read(archive.restore("CAIXA",origin,network.now)))[0].body,first.body);
});
test("five-minute diagnostics distinguish cameras, missing slots and unverified copies",async t=>{
  const {db,network,archive,lease,stage}=setup();
  t.after(()=>db.close());
  for(const role of roles){
    for(const i of [0,1,2,3]){
      if(role==="GERAL" && (i===1 || i===2))continue;
      stage(role,i);await archive.publishOne();
    }
  }
  stage("GERAL",2);
  const reads=network.reads;
  const summary=archive.coverage();
  assert.equal(network.reads,reads);
  assert.equal(summary.independentCivilProof,false);
  assert.deepEqual(summary.channels,[
    {role:"CAIXA",verifiedSlots:4,localSlots:4,expectedMatureSlots:4,missingMatureSlots:0,longestMissingSlots:0},
    {role:"GERAL",verifiedSlots:2,localSlots:3,expectedMatureSlots:4,missingMatureSlots:2,longestMissingSlots:2}
  ]);
  await archive.publishOne();
  assert.equal(archive.coverage().channels[1].missingMatureSlots,1);
  network.now=origin+WINDOW_MS+8*slot;
  assert.ok(archive.coverage().channels.every(x=>x.localSlots===0 && x.verifiedSlots===0));
  lease.enabled=false;
  assert.throws(()=>archive.coverage());
});
test("a failed object cannot starve the other camera after a full backoff",async t=>{
  const {db,network,archive,stage}=setup();
  t.after(()=>db.close());
  stage("CAIXA",0);
  stage("GERAL",0);
  network.offline=true;
  await assert.rejects(archive.publishOne());
  network.now+=60000;
  network.offline=false;
  assert.ok(await archive.publishOne());
  assert.equal(archive.coverage().channels[1].verifiedSlots,1);
  assert.ok(await archive.publishOne());
  network.now+=LOCAL_MS;
  network.corrupt=true;
  await assert.rejects(archive.trimOne());
  network.now+=60000;
  network.corrupt=false;
  assert.ok(await archive.trimOne());
  assert.equal(db.prepare("SELECT role FROM packs WHERE copy IS NULL").get()?.role,"GERAL");
  assert.ok(await archive.trimOne());
});

test("a due retry is serviced before a stream of newer uploads or trim jobs",async t=>{
  const {db,network,archive,stage}=setup();
  t.after(()=>db.close());
  stage("CAIXA",0);
  network.offline=true;
  await assert.rejects(archive.publishOne());
  network.offline=false;
  network.now+=2*slot;
  stage("GERAL",5);
  assert.ok(await archive.publishOne());
  assert.equal(archive.coverage().channels[0].verifiedSlots,1);
  await archive.publishOne();
  network.now=origin+LOCAL_MS+slot;
  network.offline=true;
  await assert.rejects(archive.trimOne());
  network.now+=5*slot;
  network.offline=false;
  assert.ok(await archive.trimOne());
  assert.equal(db.prepare("SELECT role FROM packs WHERE copy IS NULL").get()?.role,"CAIXA");
  assert.ok(await archive.trimOne());
});
