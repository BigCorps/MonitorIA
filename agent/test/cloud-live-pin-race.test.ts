import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GlobalVideoDiskBudget, protectVideoFiles } from "../src/v102/disk-budget.js";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity.js";

const mb = 2 ** 20;
const opt = "MONITORIA_CLOUD_LIVE_HEADROOM";
const camera = "MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID";
const cap = "MONITORIA_VIDEO_BUFFER_MAX_GB";
const synthetic = "00000000-0000-4000-8000-00000000000";
for (const mode of ["pressure","age"] as const) {
  test("Linux scoped live source acquired after scan survives " + mode, {skip:process.platform !== "linux"}, async () => {
    const saved = new Map([opt, camera, cap].map(k => [k, process.env[k]]));
    const root = await mkdtemp(path.join(os.tmpdir(), "clip-race-"));
    const cam = synthetic + (mode === "pressure" ? "1" : "2");
    const pinnedMiB = mode === "pressure" ? 1204 : 860;
    const ts = path.join(root, "clip-buffer", cam, "1700000000000-000051.ts");
    const pin = path.join(root, "event-video-evidence", cam, "closed.pinning", "pin.ts");
    const old = new Date(Date.now() - (mode === "age" ? 16*60_000 : 3000));
    const locks: (()=>void)[] = [];
    let acquired = false;
    try {
      enableV104RtspContinuity();
      process.env[opt] = "1";
      process.env[camera] = cam;
      delete process.env[cap];
      for (const file of [ts, pin]) {
        await mkdir(path.dirname(file), {recursive:true});
        await writeFile(file, "");
      }
      await truncate(pin, pinnedMiB*mb);
      await truncate(ts, 3*mb);
      await utimes(ts, old, old);
      // The filesystem callback runs after scanning. Simulate the pin worker
      // and the clip builder acquiring the same TS during that await.
      const manager = new GlobalVideoDiskBudget(root, async () => {
        if (!acquired) {
          acquired = true;
          locks.push(protectVideoFiles([ts]), protectVideoFiles([ts]));
        }
        return {bsize:mb, blocks:5960, bavail:mode === "pressure" ? 3870 : 4270};
      });
      const prune = () => manager.prune(Date.now()-15*60_000);
      await prune();
      assert.equal((await manager.stats()).timelineEvictionsTotal, 0);
      assert.equal((await stat(ts)).size, 3*mb);
      locks[0]!();
      await prune();
      assert.equal((await stat(ts)).size, 3*mb);
      locks[1]!();
      await prune();
      await assert.rejects(stat(ts), {code:"ENOENT"});
      assert.equal((await manager.stats()).timelineEvictionsTotal, 1);
      assert.equal((await stat(pin)).size, pinnedMiB*mb);
    } finally {
      for (const release of locks) release();
      for (const [key,value] of saved) {
        if (value === undefined) delete process.env[key]; else process.env[key]=value;
      }
      await rm(root,{recursive:true,force:true});
    }
  });
}

test("one camera: evidence with a receipt hold cannot displace the active ring",async()=>{
  const base=await mkdtemp(path.join(os.tmpdir(),"rubi-ring-"));
  const cam="00000000-0000-4000-8000-000000000003";
  const env={...process.env};
  const mb=2**20;
  try{
    enableV104RtspContinuity();
    process.env.MONITORIA_CLOUD_LIVE_HEADROOM="1";
    process.env.MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID=cam;
    const ring=path.join(base,"clip-buffer",cam,"live.ts");
    const ev=path.join(base,"event-video-evidence",cam);
    const receipt=path.join(ev,".receipt-hold-v1");
    const mp4=path.join(ev,"waiting.mp4");
    const pin=path.join(ev,"event.pinning","one.ts");
    const disk=new GlobalVideoDiskBudget(base,async()=>({bsize:mb,blocks:5960,bavail:4300}));
    for(const f of [ring,receipt,mp4,pin]){
      await mkdir(path.dirname(f),{recursive:true});
      await writeFile(f,"");
    }
    await truncate(pin,860*mb);await truncate(mp4,45*mb);await truncate(ring,40*mb);
    const now=new Date(Date.now()-1000);
    await utimes(ring,now,now);
    await disk.prune(Date.now()-15*60000);
    assert.equal((await stat(ring)).size,40*mb);
    assert.equal((await stat(mp4)).size,45*mb);
    assert.equal((await stat(pin)).size,860*mb);
    assert.equal((await disk.stats()).maxVideoBytes,945*mb);
  }finally{
    for(const k of ["MONITORIA_CLOUD_LIVE_HEADROOM","MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID"]){
      if(env[k]===undefined) delete process.env[k]; else process.env[k]=env[k];
    }
    await rm(base,{recursive:true,force:true});
  }
});
