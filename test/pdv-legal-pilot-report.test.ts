import test from "node:test";
import assert from "node:assert/strict";
import {readPilotReport} from "../src/pdv-legal/pilot-report";
const id="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222";
const scope={organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"A",evidenceIds:[id]};
const report={version:1,...scope,status:"inconclusive",validation:"experimental_not_homologated",skuIdentification:"none",reason:"model_not_homologated",metrics:{frames:20,providerCalls:0,providerCostUsd:0,computeCostUsd:null}};
test("relatório local fica inconclusivo, vinculado ao contexto autorizado",()=>{
  assert.equal(readPilotReport(JSON.stringify(report),scope).status,"inconclusive");
  for(const field of ["organizationId","sessionId","cameraId","zoneId"])assert.throws(()=>readPilotReport(JSON.stringify({...report,[field]:other}),scope));
  assert.throws(()=>readPilotReport(JSON.stringify({...report,evidenceIds:[other]}),scope));
  assert.throws(()=>readPilotReport(JSON.stringify({...report,evidenceIds:[id,id]}),scope));
  assert.throws(()=>readPilotReport(JSON.stringify({...report,status:"matched"}),scope));
  assert.throws(()=>readPilotReport(JSON.stringify({...report,skuIdentification:"from_coupon"}),scope));
});
test("falha, orçamento e prazo da fila também abrem para revisão",()=>{
  for(const reason of ["processing_failed","session_budget","deadline"])assert.equal(readPilotReport(JSON.stringify({result:JSON.stringify({...report,reason,metrics:{...report.metrics,frames:null}})}),scope).reason,reason);
});
test("números locais são apenas diagnósticos e diferença inconsistente é rejeitada",()=>{
  const diagnostic={status:"review",observedUnits:2,registeredUnits:1,difference:1};
  const local=readPilotReport(JSON.stringify({...report,diagnostic}),scope);
  assert.equal(local.status,"inconclusive");assert.equal(local.diagnostic?.status,"review");
  assert.throws(()=>readPilotReport(JSON.stringify({...report,diagnostic:{...diagnostic,difference:0}}),scope));
});
