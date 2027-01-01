import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, stat, truncate, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GlobalVideoDiskBudget } from "../src/v102/disk-budget";
import { enableV104RtspContinuity } from "../src/v104/rtsp-continuity";

const mib = 2 ** 20;
const camera = "00000000-0000-4000-8000-000000000012";
const flag = "MONITORIA_CLOUD_LIVE_HEADROOM";
const scope = "MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID";
const cap = "MONITORIA_VIDEO_BUFFER_MAX_GB";
const options = { skip: process.platform !== "linux" };
async function fixture(run: (ctx: {
  disk: GlobalVideoDiskBudget; live: string; pin: string; root: string;
  volume: { bsize: number; blocks: number; bavail: number };
})=>Promise<void>) {
  const saved = new Map([flag,scope,cap].map(k => [k,process.env[k]] as const));
  const root = await mkdtemp(path.join(os.tmpdir(), "expanded-camera-"));
  const live = path.join(root, "clip-buffer", camera, "live.ts");
  const pin = path.join(root, "event-video-evidence", camera, "clip.pinning", "pin.ts");
  try {
    enableV104RtspContinuity();
    process.env[flag] = "1";
    process.env[scope] = camera;
    delete process.env[cap];
    for (const file of [live,pin]) {
      await mkdir(path.dirname(file), {recursive:true});
      await writeFile(file,"");
    }
    // Sparse files. All counters use binary MiB and simulated statfs.
    await truncate(pin, 2537*mib);
    await truncate(live, 42*mib);
    const when = new Date(Date.now() - 1000);
    await utimes(live, when, when);
    const volume = { bsize:mib, blocks:8192, bavail:4800 };
    const disk = new GlobalVideoDiskBudget(root, async()=>volume);
    await run({disk,live,pin,root,volume});
  } finally {
    for (const [key,value] of saved) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, {recursive:true,force:true});
  }
}
test("expanded volume: keep the live TS beside durable pins even when the adaptive cap exceeds 512 MiB",options,
  ()=>fixture(async({disk,live,pin})=>{
    await disk.prune(Date.now()-15*60_000);
    const status = await disk.stats();
    assert.equal(status.timelineEvictionsTotal,0);
    assert.equal(status.maxVideoBytes,2579*mib);
    assert.equal((await stat(live)).size,42*mib);
    assert.equal((await stat(pin)).size,2537*mib);
  }));
test("expanded volume: require opt-in, one camera, 64 MiB of extra free space and the original cap",options,
  ()=>fixture(async({disk,root,volume,live,pin})=>{
    const target = async()=>(await disk.stats()).maxVideoBytes/mib;
    const adaptive = 8192*0.08;
    delete process.env[scope];
    assert.equal(await target(),adaptive);
    process.env[scope]=camera;
    delete process.env[flag];
    assert.equal(await target(),adaptive);
    process.env[flag]="1";
    const other = path.join(root,"clip-buffer","another","file.ts");
    await mkdir(path.dirname(other),{recursive:true});
    await writeFile(other,"other");
    assert.equal(await target(),adaptive);
    await rm(other);
    volume.bavail=4159;
    assert.equal(await target(),adaptive);
    volume.bavail=4160;
    assert.equal(await target(),2579);
    process.env[cap]="2";
    assert.equal(await target(),2048);
    delete process.env[cap];
    await truncate(live,92*mib);
    assert.equal(await target(),2601);
    await truncate(pin,400*mib);
    // At the boundary pressure limits the base to live + pins + 64.
    assert.equal(await target(),556);
    volume.bavail=4800;
    assert.equal(await target(),adaptive);
    await truncate(pin,2537*mib);
    const stale=new Date(Date.now()-9*60_000);
    await utimes(live,stale,stale);
    assert.equal(await target(),adaptive);
  }));
test("expanded volume: normal six GiB guard and ENOSPC priority stay in force",options,
  ()=>fixture(async({disk,volume,live,pin})=>{
    volume.blocks=10240;
    volume.bavail=6144;
    assert.equal((await disk.stats()).maxVideoBytes,10240*mib*0.08);
    await disk.prune(Date.now()-15*60_000);
    assert.equal((await stat(live)).size,42*mib);
    volume.bavail=4800;
    await disk.releaseForEventPressure();
    await assert.rejects(stat(live),{code:"ENOENT"});
    assert.equal((await stat(pin)).size,2537*mib);
  }));
