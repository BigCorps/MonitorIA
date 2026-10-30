import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {processPilotSession,uniqueSaleSession} from "../src/pdv-legal/pilot-pipeline";
import {pilotManifestSchema} from "../src/pdv-legal/pilot-manifest";
import {sale,time,zone} from "./fixtures/pdv-visual-scenarios";
const id="11111111-1111-4111-8111-111111111111";
const manifest={version:1,organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"A",authorizationReference:"SYNTHETIC_ONLY",
  startedAt:time(0),endedAt:time(2000),deadline:new Date(Date.now()+3600000).toISOString(),clockOffsetSeconds:0,clockUncertaintyMs:0,unitsComparable:true,sessionWindowComplete:true,
  sessions:[{id,startedAt:time(0),endedAt:time(2000)}],zone,direction:"left-to-right",clips:[{assetId:id,filePath:"/synthetic.mp4",clipStartedAt:time(0),sha256:"0".repeat(64)}],sales:[sale()]};
test("SINTÉTICO: ambiguidade reversa, janela incompleta e campos extras bloqueiam afirmação",()=>{
  const parsed=pilotManifestSchema.parse(manifest);
  assert.equal(uniqueSaleSession(parsed,parsed.sales),true);
  assert.equal(uniqueSaleSession({...parsed,sessionWindowComplete:false},parsed.sales),false);
  assert.equal(uniqueSaleSession({...parsed,sessions:[...parsed.sessions,{id:"22222222-2222-4222-8222-222222222222",startedAt:time(0),endedAt:time(2000)}]},parsed.sales),false);
  assert.throws(()=>pilotManifestSchema.parse({...manifest,rtsp:"secret"}));
  assert.throws(()=>pilotManifestSchema.parse({...manifest,startedAt:"2026-10-27T12:00:00"}));
});
test("SINTÉTICO: vídeo → FFmpeg → ONNX CPU → trajetórias → conciliação permanece inconclusiva",{skip:!process.env.PDV_TEST_MODEL_PATH},async()=>{
  const dir=await mkdtemp(join(tmpdir(),"pdv-cpu-test-"));
  try{
    const path=join(dir,"synthetic.mp4");
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc=size=160x90:rate=4:duration=2.25","-c:v","mpeg4",path]);
    const hash=createHash("sha256").update(await readFile(path)).digest("hex");
    const input={...manifest,clips:[{...manifest.clips[0],filePath:path,sha256:hash}]};
    const result=await processPilotSession(input,process.env.PDV_TEST_MODEL_PATH!);
    assert.equal(result.status,"inconclusive");assert.equal(result.reason,"model_not_homologated");
    assert.equal(result.metrics.frames,9);assert.equal(result.metrics.providerCalls,0);
    assert.ok("wallMs" in result.metrics&&result.metrics.wallMs>0);
    await assert.rejects(()=>processPilotSession({...input,clips:[{...input.clips[0],sha256:"0".repeat(64)}]},process.env.PDV_TEST_MODEL_PATH!),/evidence_digest/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
