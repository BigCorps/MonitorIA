import test from "node:test";
import assert from "node:assert/strict";
import {assessTemporalCoverage} from "../src/pdv-legal/temporal-coverage";
const base={startedAt:"2026-10-27T12:00:00Z",endedAt:"2026-10-27T12:00:01Z",maxGapMs:500};
test("cobertura inclui início e fim e mede maior intervalo",()=>{
  assert.deepEqual(assessTemporalCoverage({...base,frameTimes:["2026-10-27T12:00:00Z","2026-10-27T12:00:00.500Z","2026-10-27T12:00:01Z"]}),{status:"covered",frames:3,largestGapMs:500});
});
test("lacunas no começo, meio e fim são inconclusivas",()=>{
  for(const frameTimes of [["2026-10-27T12:00:00.600Z","2026-10-27T12:00:01Z"],["2026-10-27T12:00:00Z","2026-10-27T12:00:01Z"],["2026-10-27T12:00:00Z","2026-10-27T12:00:00.300Z"]])
    assert.deepEqual(assessTemporalCoverage({...base,frameTimes}),{status:"inconclusive",reason:"gap"});
});
test("datas sem fuso, quadro duplicado e limite arbitrariamente alto são recusados",()=>{
  assert.equal(assessTemporalCoverage({...base,frameTimes:["2026-10-27T12:00:00","2026-10-27T12:00:01Z"]}).status,"inconclusive");
  assert.equal(assessTemporalCoverage({...base,frameTimes:["2026-10-27T12:00:00.500Z","2026-10-27T12:00:00.500Z"]}).status,"inconclusive");
  assert.equal(assessTemporalCoverage({...base,maxGapMs:1001,frameTimes:[]}).status,"inconclusive");
});
