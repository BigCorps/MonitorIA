import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {withLocalVideoFrames} from "../src/pdv-legal/local-video-frames";

test("lê quadros reais de vídeo sintético em ordem, sem duplicar",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"pdv-test-"));
  try{
    const video=join(dir,"video.mp4");
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=4:duration=2","-c:v","mpeg4",video]);
    const frames=await withLocalVideoFrames({filePath:video,clipStartedAt:"2026-10-27T12:00:00Z",sampleEveryMs:250,
      consume:async frames=>frames.map(frame=>({timestamp:frame.timestamp,jpeg:frame.jpeg.subarray(0,2).toString("hex")}))});
    assert.equal(frames.length,8);
    assert.equal(frames[0]?.timestamp,"2026-10-27T12:00:00.000Z");
    assert.equal(frames[7]?.timestamp,"2026-10-27T12:00:01.750Z");
    assert.ok(frames.every(frame=>frame.jpeg==="ffd8"));
  }finally{await rm(dir,{recursive:true,force:true});}
});
test("recusa caminho relativo e data sem fuso",async()=>{
  await assert.rejects(()=>withLocalVideoFrames({filePath:"relative.mp4",clipStartedAt:"2026-10-27T12:00:00Z",sampleEveryMs:250,consume:async()=>null}),/input_invalid/);
  await assert.rejects(()=>withLocalVideoFrames({filePath:"/tmp/video.mp4",clipStartedAt:"2026-10-27T12:00:00",sampleEveryMs:250,consume:async()=>null}),/input_invalid/);
});

test("PTS inicial diferente de zero não desloca o horário verificado do primeiro quadro",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"pdv-pts-"));
 try{
  const video=join(dir,"offset.mp4");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=64x64:rate=4:duration=2","-c:v","mpeg4","-output_ts_offset","5",video]);
  const timestamps=await withLocalVideoFrames({filePath:video,clipStartedAt:"2026-10-27T12:00:00Z",sampleEveryMs:250,consume:async frames=>frames.map(f=>f.timestamp)});
  assert.equal(timestamps[0],"2026-10-27T12:00:00.000Z");assert.equal(timestamps[7],"2026-10-27T12:00:01.750Z");
 }finally{await rm(dir,{recursive:true,force:true});}
});
