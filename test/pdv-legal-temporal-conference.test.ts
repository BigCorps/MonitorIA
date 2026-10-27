import test from "node:test";
import assert from "node:assert/strict";
import {evaluateTrackedConference} from "../src/pdv-legal/temporal-conference";
import {normalizePdvLegalSale} from "../src/pdv-legal/contract";
const time=(ms:number)=>new Date(Date.parse("2026-10-27T12:00:00Z")+ms).toISOString();
const frames=[0,250,500,750,1000].map((ms,i)=>({timestamp:time(ms),objects:[{trackId:"a",centerX:i<2?.1:.9,centerY:.5,confidence:.99}]}));
const sequence={frames,zone:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}],direction:"left-to-right" as const,startedAt:time(0),endedAt:time(1000)};
const sale=normalizePdvLegalSale({vendaId:1,lojaId:37766,terminalId:"A",dtabertura:time(0),dtAbertura:time(0),dtRecebimento:time(1000),valorTotal:5,formaPgtos:[{}],itens:[{quantidade:1}]});
const input={sequence,branchId:"37766",terminalId:"A",clockOffsetSeconds:0,maxGapMs:250,sales:[sale],uniqueSessionForSale:true,unitsComparable:true};
test("conciliação com trajetórias sintéticas e unidade comparável",()=>{
  assert.equal(evaluateTrackedConference(input).status,"matched");
});
test("venda atrasada aguarda e lacuna de vídeo impede conclusão",()=>{
  assert.equal(evaluateTrackedConference({...input,sales:[]}).status,"waiting_sale");
  assert.deepEqual(evaluateTrackedConference({...input,sequence:{...sequence,frames:frames.filter((_,i)=>i!==2)}}),{status:"inconclusive",reason:"video_gap"});
});
test("unidade ou sessão ambígua nunca afirma divergência",()=>{
  assert.deepEqual(evaluateTrackedConference({...input,unitsComparable:false}),{status:"inconclusive",reason:"quantity_semantics"});
  assert.deepEqual(evaluateTrackedConference({...input,uniqueSessionForSale:false}),{status:"inconclusive",reason:"ambiguous_session"});
});
test("outro terminal não é associado e objetos ocluídos são inconclusivos",()=>{
  assert.equal(evaluateTrackedConference({...input,terminalId:"B"}).status,"waiting_sale");
  const bad=frames.map((f,i)=>i===2?{...f,objects:[{...f.objects[0]!,occluded:true}]}:f);
  assert.deepEqual(evaluateTrackedConference({...input,sequence:{...sequence,frames:bad}}),{status:"inconclusive",reason:"visual_occlusion"});
});
