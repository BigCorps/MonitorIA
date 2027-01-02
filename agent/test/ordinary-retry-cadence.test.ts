import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { pinnedVideoArgs } from "../src/v102/pinned-copy.js";
import { CameraTimeline } from "../src/v102/timeline.js";
import { assessClipIntegrityV103 } from "../src/v103/clip-integrity.js";

test("ordinary short-copy retry preserves the cadence of closed synthetic TS", {
  skip: process.platform !== "linux" || process.env.MONITORIA_TEST_PREROLL_MEDIA !== "1",
}, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "retry-cadence-"));
  const cameraId = randomUUID();
  const ff = process.env.MONITORIA_FFMPEG_PATH || "ffmpeg";
  const probe = process.env.MONITORIA_FFPROBE_PATH || "ffprobe";
  const env = { MONITORIA_LINUX_PINNED_RETRY: "1", MONITORIA_FFPROBE_PATH: probe,
    MONITORIA_CLOUD_PINNED_HEADROOM_CAMERA_ID: cameraId, TMPDIR: root };
  const saved = new Map(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    const run = (bin: string, args: string[]) =>
      execFileSync(bin, args, {encoding:"utf8", timeout:90_000});
    // Use the pilot encoder if installed. On libx264-only Linux runners,
    // substitute only the encoder in the test process, never the FFmpeg timing options.
    let encoder = ff;
    if (!/\blibopenh264\b/.test(run(ff, ["-hide_banner", "-encoders"]))) {
      t.diagnostic("Test-only retry encoder: libx264. libopenh264 is unavailable.");
      encoder = path.join(root, "synthetic-ffmpeg.cjs");
      await writeFile(encoder, `#!/usr/bin/env node
const args = process.argv.slice(2);
const i = args.indexOf("libopenh264");
if (i > 0 && args[i-1] === "-c:v") args.splice(i, 1, "libx264", "-preset", "ultrafast");
const p = require("node:child_process").spawnSync(${JSON.stringify(ff)}, args, {stdio:"inherit", timeout:80000});
process.exitCode = p.status ?? 1;
`, {mode:0o700});
    }
    const timeline = new CameraTimeline({cameraId, cameraName:"synthetic", rtspUrl:"",
      ffmpegPath:encoder, captureIntervalSeconds:1, log:()=>{}});
    // 15 real frames/s, 2 s GOP, 10 or 20 ms timestamp grid. Both phases have
    // all 30/60 frames, although concat estimates 1.94/1.96 or 3.94/3.96 s.
    for (const phase of ["round", "floor", "round-variable", "floor-variable", "floor-ten"]) {
      // Shift only interior frames. A 20 ms displacement gives genuine
      // 40 and 100 ms steps, with no change to GOP length or packet count.
      const jitter = phase.endsWith("-variable") ? "-eq(mod(N,30),7)+eq(mod(N,30),9)" : "";
      const ten = phase === "floor-ten";
      const pts = ten ? "10*floor(N*20/3)" : "20*("+phase.split("-")[0]+"(N*10/3)"+jitter+")";
      run(ff, ["-nostdin","-v","error","-f","lavfi","-i","testsrc2=size=96x64:rate=15:duration=6",
        "-map","0:v:0","-an","-vf","settb=1/1000,setpts='"+pts+"'",
        "-enc_time_base","1:1000","-fps_mode","passthrough","-c:v","libx264","-threads","1",
        "-preset","ultrafast","-g","30","-keyint_min","30","-sc_threshold","0","-bf","0",
        "-pix_fmt","yuv420p","-bsf:v","h264_metadata=tick_rate="+(ten ? 200 : 100)+"/1","-f","segment",
        "-segment_time","3","-segment_format","mpegts","-reset_timestamps","1",path.join(root,phase+"-%d.ts")]);
    }
    const measure = (file:string) => {
      const data = JSON.parse(run(probe, ["-v","error","-count_frames","-select_streams","v:0",
        "-show_entries","format=duration:stream=nb_read_frames","-of","json",file]));
      return {duration:Number(data.format.duration), frames:Number(data.streams[0].nb_read_frames)};
    };
    const cases = [
      {seconds:246, offset:396, tail:400, floors:41, before:241.50, frames:3684, variant:"", tenPackets:0},
      {seconds:186, offset:873, tail:854, floors:32, before:181.94, frames:2776, variant:"", tenPackets:0},
      {seconds:186, offset:873, tail:854, floors:32, before:181.94, frames:2776, variant:"-variable", tenPackets:0},
      {seconds:246, offset:396, tail:400, floors:41, before:241.50, frames:3684, variant:"-mixed", tenPackets:390},
      {seconds:186, offset:873, tail:854, floors:32, before:181.94, frames:2776, variant:"-mixed", tenPackets:870},
    ];
    for (const {seconds, offset, tail, floors, before, frames, variant, tenPackets} of cases) {
      const count = seconds/3;
      const directory = path.join(root, String(seconds)+variant);
      await mkdir(directory);
      const start = Date.now()-600_000;
      const epoch = start-offset-2000;
      const request = {eventId:randomUUID(), clipStartsAt:new Date(start).toISOString(),
        clipEndsAt:new Date(start+seconds*1000).toISOString(), durationSeconds:seconds};
      const items: Array<{name:string; path:string; bytes:number; startedAt:number; modifiedAt:number}> = [];
      let closed = epoch;
      // One preceding TS outside the cut, then 82 or 62 selected segments.
      for (let j=-1; j<count; j++) {
        const index = j === -1 ? 1 : j%2;
        // For mixed metadata use short TS on the 10 ms grid. Keep the same
        // total number of 1.94/3.94 s spans as the uncorrected control.
        const floor = tenPackets ? index === 1 || j === 2*(count-floors) :
          Math.floor((j+1)*floors/count) > Math.floor(j*floors/count);
        const phase = floor ? "floor" : "round";
        const sample = tenPackets
          ? (j >= 0 && index === 1 && j < 2*tenPackets/30 ? "floor-ten" : phase)
          : phase+variant;
        const name = epoch+"-"+String(j+1).padStart(6,"0")+".ts";
        const file = path.join(directory,name);
        await copyFile(path.join(root,sample+"-"+index+".ts"),file);
        const startedAt = closed;
        closed += index ? 2000 : 4000;
        if (j === count-1) closed = start+seconds*1000-tail;
        await utimes(file,new Date(closed),new Date(closed));
        items.push({name,path:file,bytes:(await stat(file)).size,startedAt,modifiedAt:closed});
      }
      const build = (segments:typeof items) => timeline["buildClipFromSegments"](
        {...request,requestId:randomUUID()},segments,undefined,false,true);
      const label = tenPackets ? "mixed packet durations" : variant ? "40–100 ms" : "60/80 ms";
      await t.test(seconds+" s, "+label+": VFR retry preserves all frames after the seek",async child=>{
        // Render the old retry with the identical timestamps, encoder and seek.
        const list = path.join(directory,"original.txt");
        const original = path.join(directory,"original.mp4");
        await writeFile(list,items.slice(1).map(s=>"file '"+s.name+"'\n").join(""));
        if (tenPackets) {
          // Check the actual demuxed packet metadata, not just generator flags.
          const {packets}: {packets:Array<{duration:number}>} = JSON.parse(run(probe,
            ["-v","error","-fflags","+genpts","-f","concat","-safe","0","-i",list,"-select_streams","v:0",
             "-show_entries","packet=duration:packet_side_data=","-of","json=compact=1"]));
          assert.equal(packets.filter(p=>p.duration===900).length,tenPackets);
          assert.equal(packets.filter(p=>p.duration===1800).length,seconds*15-tenPackets);
          assert.equal(packets.length,seconds*15);
        }
        run(encoder,["-nostdin","-v","error","-fflags","+genpts","-f","concat","-safe","0",
          "-i",list,"-ss",(offset/1000).toFixed(3),"-map","0:v:0",...pinnedVideoArgs(),
          "-avoid_negative_ts","make_zero","-movflags","+faststart","-t",String(seconds),"-y",original]);
        const old = measure(original);
        assert.ok(Math.abs(old.duration-before)<0.03,JSON.stringify(old));
        assert.equal(old.frames,frames);
        assert.equal(assessClipIntegrityV103(seconds,old.duration).accepted,false);
        const savedItems = JSON.stringify(items);
        const clip = await build(items);
        assert.equal(JSON.stringify(items),savedItems);
        assert.equal(clip.segmentsUsed,count);
        assert.equal(clip.transcoded,true);
        const result = measure(clip.path);
        assert.equal(result.frames,old.frames);
        child.diagnostic(JSON.stringify({seconds,old,result}));
        assert.ok(result.duration>seconds-2 && result.duration<=seconds,JSON.stringify({seconds,old,result}));
        assert.equal(assessClipIntegrityV103(seconds,result.duration).accepted,true);
      });
      if (seconds === 246 && !variant) {
        await t.test("a missing ordinal still blocks assembly",async()=>{
          await assert.rejects(build(items.filter((_,i)=>i!==3)),/ordinary_segment_gap/);
        });
        await t.test("a real two-second shortfall cannot be hidden by the synthetic cadence",async()=>{
          // Replace a 4 s file with only 2 s of video. The manifest still
          // reports continuous close times. Never infer the missing frames.
          const shorter = items.map(s=>({...s}));
          const segment = shorter[3]!;
          await copyFile(path.join(root,"round-1.ts"),segment.path);
          segment.bytes = (await stat(segment.path)).size;
          await utimes(segment.path,new Date(segment.modifiedAt),new Date(segment.modifiedAt));
          const clip = await build(shorter);
          const result = measure(clip.path);
          assert.equal(clip.transcoded,true);
          assert.equal(result.frames,frames-30);
          assert.equal(assessClipIntegrityV103(seconds,result.duration).accepted,false);
        });
      }
    }
  } finally {
    for (const [key,value] of saved) if (value === undefined) delete process.env[key]; else process.env[key]=value;
    await rm(root,{recursive:true,force:true});
  }
});
