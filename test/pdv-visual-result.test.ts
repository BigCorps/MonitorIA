import test from "node:test";
import assert from "node:assert/strict";
import {sanitizeVisualResult} from "../src/pdv-legal/visual-result";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
const scope={organizationId:id,sessionId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"ABC",evidenceIds:[id]};
const raw={version:1,...scope,status:"inconclusive",validation:"experimental_not_homologated",skuIdentification:"none",reason:"model_not_homologated",metrics:{frames:20,wallMs:1200,cpuMs:2000,providerCalls:0,providerCostUsd:0,computeCostUsd:null},diagnostic:{status:"matched",observedUnits:1,registeredUnits:1,difference:0},secret:"PRIVATE-PATH"};
test("minimal result strips diagnostics and private extra fields",()=>{
 const result=sanitizeVisualResult(raw,scope);
 assert.equal(result.status,"inconclusive");assert.equal(result.metrics.wallMs,1200);
 assert.doesNotMatch(JSON.stringify(result),/diagnostic|matched|PRIVATE-PATH|secret/);
});
test("every scope dimension and evidence set must match",()=>{
 for(const key of ["organizationId","sessionId","cameraId","zoneId","branchId","terminalId"])
  assert.throws(()=>sanitizeVisualResult({...raw,[key]:other},scope),/pdv_visual_result_rejected/);
 for(const evidenceIds of [[],[other],[id,id]])assert.throws(()=>sanitizeVisualResult({...raw,evidenceIds},scope),/rejected/);
 assert.throws(()=>sanitizeVisualResult(raw,{...scope,evidenceIds:[id,id]}),/rejected/);
});
test("conclusive status, unsafe telemetry, arbitrary reasons and oversized output are rejected safely",()=>{
 for(const change of [{status:"matched"},{reason:"PRIVATE-PATH"},{metrics:{...raw.metrics,wallMs:360001}},{metrics:{...raw.metrics,cpuMs:720001}},{metrics:{...raw.metrics,providerCalls:1}},{secret:"x".repeat(256*1024)}])
  assert.throws(()=>sanitizeVisualResult({...raw,...change},scope),error=>error instanceof Error&&error.message==="pdv_visual_result_rejected");
});
