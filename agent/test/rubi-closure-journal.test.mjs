import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,readdir,readFile,writeFile,rm,symlink,lstat} from "node:fs/promises";
import {createHash} from "node:crypto";
import {spawn,spawnSync} from "node:child_process";
import {once} from "node:events";
import os from "node:os";
import path from "node:path";
import {beginRubiClosureJournal,rubiClosureEnabled} from "../src/v102/rubi-closure-journal.js";

const A="11111111-1111-4111-8111-111111111111",B="22222222-2222-4222-8222-222222222222",C="33333333-3333-4333-8333-333333333333";
const prefix="1234567890123-";
const f=(n)=>prefix+String(n).padStart(6,"0")+".ts";
const sha=b=>createHash("sha256").update(b).digest("hex");
const high=async()=>({bsize:4096,bavail:10_000_000});
const low=async()=>({bsize:4096,bavail:100});
async function setup(t,extras={}){
  const root=await mkdtemp(path.join(os.tmpdir(),"rubi-closure-"));
  t.after(()=>rm(root,{force:true,recursive:true}));
  const dir=path.join(root,A);await mkdir(dir);
  let blocked=0, held=0;
  const opts={cameraId:A,directory:dir,prefix,readFilesystem:high,
    protect:()=>{held++;return ()=>{held--;}},
    report:()=>{blocked++;},...extras};
  const journal=beginRubiClosureJournal(opts);
  assert.ok(journal);t.after(()=>journal.finish());
  const getRows=async()=>{
    const d=path.join(dir,".rubi-closure-v1");
    const entries=await readdir(d).catch(()=>[]);
    return (await Promise.all(entries.map(async n=>(await readFile(path.join(d,n),"utf8")).split("\n").filter(Boolean).map(JSON.parse)))).flat();
  };
  return {root,dir,opts,journal,getRows,blocked:()=>blocked,held:()=>held};
}
test("flag exclusively requires two distinct explicit camera UUIDs and is off by default",()=>{
  assert.equal(rubiClosureEnabled(A,""),false);
  assert.equal(rubiClosureEnabled(A,A),false);
  assert.equal(rubiClosureEnabled(A,A+","+A),false);
  assert.equal(rubiClosureEnabled(A,A+","+B+","+C),false);
  assert.equal(rubiClosureEnabled(C,A+","+B),false);
  assert.equal(rubiClosureEnabled(A,A+","+B),process.platform==="linux");
});
test("actual FFmpeg segment muxer pipe 3 generates chained observations and matching bytes, not civil proof",{
  timeout:20000,skip:process.platform!=="linux"||spawnSync("ffmpeg",["-version"]).status!==0
},async t=>{
  const q=await setup(t);
  const fixture=path.join(q.root,"artificial.ts");
  const made=spawnSync("ffmpeg",["-hide_banner","-loglevel","error","-f","lavfi","-i","testsrc2=size=64x48:rate=4","-t","8",
    "-c:v","libx264","-g","12","-sc_threshold","0","-f","mpegts",fixture],{timeout:10000});
  assert.equal(made.status,0);
  const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-i",fixture,
      "-map","0:v:0","-an","-vf","scale=32:24,format=gray","-pix_fmt","gray","-f","rawvideo","pipe:1",
      "-map","0:v:0","-an","-c:v","copy","-f","segment","-segment_time","3",
      "-segment_format","mpegts","-reset_timestamps","1","-segment_list_type","csv","-segment_list","pipe:3","-y",path.join(q.dir,prefix+"%06d.ts")],
      {stdio:["ignore","pipe","pipe","pipe"]});
  t.after(()=>{if(child.exitCode===null)child.kill("SIGKILL");});
  child.stdout.resume();child.stderr.resume();
  child.stdio[3].on("data",b=>q.journal.ingest(b));
  const [code]=await once(child,"close");assert.equal(code,0);
  await q.journal.finish();assert.equal(q.blocked(),0);assert.equal(q.held(),0);
  const rows=await q.getRows();assert.equal(rows.length,3);
  let previous="0".repeat(64);
  for(const [i,row] of rows.entries()){
    const {digest,...payload}=row; const body=await readFile(path.join(q.dir,f(i)));
    assert.equal(row.sequence,i);assert.equal(row.cameraId,A);assert.equal(row.bytes,body.length);
    assert.equal(row.generationSha256,sha(body));assert.equal(row.previous,previous);
    assert.equal(digest,sha(JSON.stringify(payload)));assert.equal(row.independentCivilProof,false);
    assert.ok(row.closeObserved.monoUs<=row.hashObserved.monoUs);assert.ok(row.relativeEndUs>row.relativeStartUs);
    previous=digest;
  }
  assert.equal(rows[0].epoch,rows[2].epoch);
});
test("fragmented row is accepted once; duplicate sequence invalidates the producer, no source deletion",async t=>{
  const q=await setup(t);
  await writeFile(path.join(q.dir,f(0)),Buffer.alloc(1000,8));
  q.journal.ingest(Buffer.from(f(0)+",0.000"));
  q.journal.ingest(Buffer.from("000,3.000000\n"));
  // Finish the accepted row before testing a duplicated sequence in a new epoch.
  await q.journal.finish();
  const rows=await q.getRows();assert.equal(rows.length,1);
  const next=beginRubiClosureJournal(q.opts);assert.ok(next);
  next.ingest(Buffer.from(f(0)+",0.000000,3.000000\n"+f(0)+",0.000000,3.000000\n"));
  await next.finish();
  assert.equal((await q.getRows()).length,1);assert.equal(q.blocked(),1);assert.equal(q.held(),0);
  assert.equal((await readFile(path.join(q.dir,f(0)))).length,1000);
});
test("source symlink, invalid scope name and low disk are refused without deleting source",async t=>{
  const q=await setup(t);
  const foreign=path.join(q.root,"foreign");await writeFile(foreign,Buffer.alloc(1000,9));
  await symlink(foreign,path.join(q.dir,f(0)));
  q.journal.ingest(Buffer.from(f(0)+",0.000000,3.000000\n"));
  await q.journal.finish();assert.equal((await q.getRows()).length,0);assert.equal(q.blocked(),1);
  assert.ok((await lstat(path.join(q.dir,f(0)))).isSymbolicLink());
  const wrong=beginRubiClosureJournal({...q.opts,cameraId:B});assert.equal(wrong,null);
  const l=beginRubiClosureJournal({...q.opts,readFilesystem:low});assert.ok(l);
  l.ingest(Buffer.from(f(0)+",0.000000,3.000000\n"));await l.finish();
  assert.equal((await q.getRows()).length,0);assert.equal(q.blocked(),2);assert.equal(q.held(),0);
});
test("wall/monotonic discontinuity rejects rather than invents anchor; no journal written",async t=>{
  let i=0;
  const q=await setup(t,{clock:()=>({wallMs:1000000+10000*i,monoUs:1000000*(i++)})});
  await writeFile(path.join(q.dir,f(0)),Buffer.alloc(1000,1));
  q.journal.ingest(Buffer.from(f(0)+",0.000000,3.000000\n"));await q.journal.finish();
  assert.equal((await q.getRows()).length,0);assert.equal(q.blocked(),1);
  assert.equal(q.held(),0);
});
test("scope collision and traversal/sequence jump fail closed",async t=>{
  const q=await setup(t);
  assert.equal(beginRubiClosureJournal(q.opts),null);
  q.journal.ingest(Buffer.from("../"+f(1)+",0.000000,3.000000\n"));await q.journal.finish();
  assert.equal((await q.getRows()).length,0);assert.equal(q.blocked(),1);
  assert.equal(q.held(),0);
});
