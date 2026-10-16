import assert from "node:assert/strict";
import test from "node:test";
import { deriveCrossingsFromFrames, type DetectionFrame } from "../src/pdv-legal/frame-crossings";
import { countCrossings } from "../src/pdv-legal/visual-crossings";

const zone=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
const time=(n:number)=>"2026-10-15T09:02:"+String(n).padStart(2,"0")+"-03:00";
const frame=(n:number, id:string, x:number, confidence=0.99, occluded=false):DetectionFrame=>({
  timestamp:time(n),objects:[{trackId:id,centerX:x,centerY:0.5,confidence,occluded}],
});
const make=(frames:DetectionFrame[])=>({
  frames,zone,direction:"left-to-right" as const,
  startedAt:time(0),endedAt:time(59),
});
const session=(samples:ReturnType<typeof deriveCrossingsFromFrames>["samples"])=>({
  branchId:"37651", terminalId:"1",startedAt:time(0),endedAt:time(59),
  clockOffsetSeconds:0,samples
});
test("duas passagens completas com IDs temporários contam 2 produtos",()=>{
  const frames=[
    frame(1,"real-track-key-ABC",0.1),frame(2,"real-track-key-ABC",0.15),
    frame(3,"real-track-key-ABC",0.85),frame(4,"real-track-key-ABC",0.9),
    frame(5,"real-track-key-ABC",0.92),
    frame(6,"second",0.1),frame(7,"second",0.15),
    frame(8,"second",0.85),frame(9,"second",0.9),
  ];
  const build=deriveCrossingsFromFrames(make(frames));
  assert.equal(build.detectedTracks,2);
  const result=countCrossings(session(build.samples));
  assert.equal(result.visual.observedUnits,2);
  assert.equal(result.status,"counted");
  assert.doesNotMatch(JSON.stringify(build),/real-track-key-ABC/);
});
test("objeto aparecendo apenas na saída nunca gera contagem afirmativa",()=>{
  const b=deriveCrossingsFromFrames(make([frame(1,"a",0.85),frame(2,"a",0.9)]));
  const result=countCrossings(session(b.samples));
  assert.equal(result.status,"inconclusive");
  assert.equal(result.reason,"incomplete");
});
test("oclusão e baixa confiança tornam a sessão inconclusiva",()=>{
  const b=deriveCrossingsFromFrames(make([
    frame(1,"a",0.1),frame(2,"a",0.15),frame(3,"a",0.8,0.5),
    frame(4,"a",0.9),frame(5,"a",0.95),
  ]));
  const result=countCrossings(session(b.samples));
  assert.equal(result.status,"inconclusive");
  assert.equal(result.reason,"occlusion");
});
test("devolução no sentido inverso subtrai unidade",()=>{
  const b=deriveCrossingsFromFrames(make([
    frame(1,"a",0.1),frame(2,"a",0.15),
    frame(3,"a",0.8),frame(4,"a",0.9),
    frame(5,"a",0.1),frame(6,"a",0.15)
  ]));
  const result=countCrossings(session(b.samples));
  assert.equal(result.status,"counted");
  assert.equal(result.visual.observedUnits,0);
});
test("troca de ID no meio da passagem permanece inconclusiva",()=>{
  const b=deriveCrossingsFromFrames(make([
    frame(1,"a",0.1),frame(2,"a",0.15),
    frame(3,"b",0.8),frame(4,"b",0.9),
  ]));
  assert.equal(countCrossings(session(b.samples)).status,"inconclusive");
});
test("quadros fora de ordem, sem fuso e deteção inválida bloqueiam a análise",()=>{
  assert.throws(()=>deriveCrossingsFromFrames(make([frame(2,"a",0.1),frame(1,"a",0.2)])),/time_or_size/);
  assert.throws(()=>deriveCrossingsFromFrames(make([{...frame(1,"a",0.1),timestamp:"2026-10-15T09:02:01"}])),/time_or_size/);
  assert.throws(()=>deriveCrossingsFromFrames(make([frame(1,"a",-0.1)])),/detection_invalid/);
});
