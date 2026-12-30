import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm, utimes, lstat, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { GlobalVideoDiskBudget } from '../src/v102/disk-budget.js';
import { receiptHoldForEvidenceRoot, RECEIPT_HOLD_MARKER } from '../src/v102/receipt-evidence-hold.js';
import { CameraTimeline } from '../src/v102/timeline.js';
import { CircularClipBuffer } from '../src/clip-buffer.js';
import { installV103EarlyEvidencePinning } from '../src/v103/early-evidence-pinning.js';

const HOLD='11111111-1111-4111-8111-111111111111', OTHER='22222222-2222-4222-8222-222222222222';
const gb=1024**3;
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'rubi-hold-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const held=path.join(root,'event-video-evidence',HOLD), other=path.join(root,'event-video-evidence',OTHER);
  await Promise.all([mkdir(held,{recursive:true}),mkdir(other,{recursive:true}),mkdir(path.join(root,'clip-buffer',HOLD),{recursive:true})]);
  const previous=process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS;delete process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS;
  t.after(()=>{if(previous===undefined)delete process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS;else process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS=previous;});
  return {root,held,other};
}
async function put(file,content='synthetic evidence'){
  await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content);
  const ago=new Date(Date.now()-31*3600_000);await utimes(file,ago,ago);return file;
}
async function exists(file){return await lstat(file).then(()=>true,()=>false);}
function timeline(root,cameraRoot,id){
  const t=new CameraTimeline({cameraId:id,cameraName:'synthetic',ffmpegPath:'never-run',rtspUrl:'',captureIntervalSeconds:1,log:()=>{}});
  t.dataRoot=root;t.evidenceRoot=cameraRoot;return t;
}

test('scoped configured hold and persistent marker; no effect on a peer camera',async t=>{
  const {held,other}=await fixture(t);
  assert.equal(await receiptHoldForEvidenceRoot(held),false);
  process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS=HOLD;
  assert.equal(await receiptHoldForEvidenceRoot(held),true);assert.equal(await receiptHoldForEvidenceRoot(other),false);
  await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
  delete process.env.MONITORIA_RECEIPT_HOLD_CAMERA_IDS;
  assert.equal(await receiptHoldForEvidenceRoot(held),true);assert.equal(await receiptHoldForEvidenceRoot(other),false);
  await rm(path.join(held,RECEIPT_HOLD_MARKER));
  await symlink('nonexistent',path.join(held,RECEIPT_HOLD_MARKER));
  assert.equal(await receiptHoldForEvidenceRoot(held),true);
});
test('real disk-budget emergency cannot evict held TS, MP4, sidecar; counts retained bytes',async t=>{
  const {root,held,other}=await fixture(t);
  await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
  const marked=[await put(path.join(held,'sale.pinning','a.ts')),await put(path.join(held,'sale.sources','b.ts')),await put(path.join(held,'sale.mp4'))];
  const meta=await put(path.join(held,'sale.mp4.json'),'synthetic metadata');
  const legacy=await put(path.join(other,'sale.pinning','p.ts'));
  const ring=await put(path.join(root,'clip-buffer',HOLD,'ring.ts'));
  const budget=new GlobalVideoDiskBudget(root,async()=>({bavail:1,bsize:1,blocks:100*gb}));
  await budget.releaseForEventPressure();
  for(const f of [...marked,meta])assert.equal(await exists(f),true);
  assert.equal(await exists(legacy),false);assert.equal(await exists(ring),false);
  const stats=await budget.stats();
  assert.equal(stats.receiptHeldEvidenceBytes,3*Buffer.byteLength('synthetic evidence'));
  assert.equal(stats.persistentPinningEvictionsTotal,1);
  assert.equal(stats.filesystemFreeBytes,1);assert.ok(stats.reservedFreeBytes>=4*gb);
});
test('marker installed between scan and removal is rechecked before eviction',async t=>{
  const {root,held}=await fixture(t);
  const source=await put(path.join(held,'sale.sources','a.ts'));
  let calls=0;
  const budget=new GlobalVideoDiskBudget(root,async()=>{
    if(++calls===1)await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
    return {bavail:1,bsize:1,blocks:100*gb};
  });
  await budget.prune(Infinity,Infinity,true,true);
  assert.equal(await exists(source),true);
  const stats=await budget.stats();
  assert.equal(stats.evidenceEvictionsTotal,0);
  assert.ok(stats.receiptHeldEvidenceBytes>0);
});
test('legacy camera still rotates and deletes after ordinary ack; held camera does not',async t=>{
  const {root,held,other}=await fixture(t);
  await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
  for(const c of [held,other]){await put(path.join(c,'event.mp4'));await put(path.join(c,'event.mp4.json'));await put(path.join(c,'event.sources','a.ts'));}
  await timeline(root,held,HOLD).removePreservedClip('event');
  await timeline(root,other,OTHER).removePreservedClip('event');
  for(const f of ['event.mp4','event.mp4.json','event.sources/a.ts']){assert.equal(await exists(path.join(held,f)),true);assert.equal(await exists(path.join(other,f)),false);}
});
test('real timeline retains existing source generation and skips destructive legacy recovery',async t=>{
  const {root,held}=await fixture(t);
  await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
  const existing=await put(path.join(held,'event.sources','job.json'),'old generation');
  const src=await put(path.join(root,'clip-buffer',HOLD,'segment.ts'),'synthetic');
  const tl=timeline(root,held,HOLD);
  const start=Date.now()-3000,end=Date.now();
  // Only the source selection is synthetic; no ffmpeg process or media/network.
  tl.waitForSegments=async()=>[{path:src,name:'segment.ts',bytes:9,startedAt:start,modifiedAt:end}];
  tl.buildPinnedClip=async()=>{throw Error('legacy assembler must not run');};
  await tl.preserveEventClip('event',new Date(start).toISOString(),new Date(end).toISOString());
  assert.equal(await readFile(existing,'utf8'),'old generation');
  await tl.preserveEventClip('new-event',new Date(start).toISOString(),new Date(end).toISOString());
  assert.equal(await readFile(path.join(held,'new-event.sources','0000-segment.ts'),'utf8'),'synthetic');
  assert.equal(await exists(path.join(held,'new-event.mp4')),false);
  await tl.recoverPreservedEvidence();
  assert.equal(await readFile(existing,'utf8'),'old generation');
  assert.equal(await exists(path.join(held,'new-event.sources','0000-segment.ts')),true);
});
test('real early-pinning wrapper preserves stale source folders and ordinary remove under hold',async t=>{
  const {root,held,other}=await fixture(t);
  await writeFile(path.join(held,RECEIPT_HOLD_MARKER),'hold');
  const manifest={eventId:'event',updatedAt:new Date(Date.now()-31*3600_000).toISOString(),segments:[]};
  for(const c of [held,other]){await put(path.join(c,'event.pinning','manifest.json'),JSON.stringify(manifest));await put(path.join(c,'event.pinning','a.ts'));}
  // Stub only actual start (would launch FFmpeg). Invoke real wrapper and real disk files.
  CircularClipBuffer.prototype.start=async function(){};
  installV103EarlyEvidencePinning();
  const a=new CircularClipBuffer({cameraId:HOLD,cameraName:'synthetic',ffmpegPath:'never',rtspUrl:'',log:()=>{}});
  const b=new CircularClipBuffer({cameraId:OTHER,cameraName:'synthetic',ffmpegPath:'never',rtspUrl:'',log:()=>{}});
  a.timeline=timeline(root,held,HOLD);b.timeline=timeline(root,other,OTHER);
  await a.start();await b.start();
  for(let i=0;i<50&&await exists(path.join(other,'event.pinning'));i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(await exists(path.join(other,'event.pinning')),false);
  assert.equal(await exists(path.join(held,'event.pinning','a.ts')),true);
  await a.removePreservedClip('event');
  assert.equal(await exists(path.join(held,'event.pinning','a.ts')),true);
});
