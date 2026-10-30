import assert from "node:assert/strict";
import test from "node:test";
import {authorizeIntegrationCapture,type IntegrationCaptureScope} from "../agent/src/integrations/authorization.js";
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
const expected:IntegrationCaptureScope={organizationId:id,cameraId:id,zoneId:id,branchId:"37766",terminalId:"8CFE728B0857"};
const assignment={contractVersion:1,integrationId:id,...expected,enabled:true,validFrom:"2026-10-27T12:00:00Z",expiresAt:"2026-10-27T13:00:00Z",capabilities:["pdv_temporal_v1"],consentReference:"authorized-ref",maxGapMs:500};
const input={enabled:true,authenticatedAssignment:assignment,expected,source:{temporalVideo:true,maximumGapMs:250},nowMs:Date.parse("2026-10-27T12:30:00Z")};
test("capacidade nativa começa OFF e câmera sem atribuição não é ativada",()=>{
 assert.deepEqual(authorizeIntegrationCapture({...input,enabled:undefined}),{allowed:false,reason:"off"});
 assert.equal(authorizeIntegrationCapture({...input,authenticatedAssignment:null}).allowed,false);
 assert.equal(authorizeIntegrationCapture({...input,authenticatedAssignment:{...assignment,enabled:false}}).allowed,false);
});
test("atribuição temporal autorizada é normalizada e não transporta credenciais",()=>{
 const result=authorizeIntegrationCapture({...input,authenticatedAssignment:{...assignment,terminalId:assignment.terminalId.toLowerCase()}});
 assert.equal(result.allowed,true);if(!result.allowed)return;
 assert.equal(result.assignment.terminalId,expected.terminalId);assert.ok(Object.isFrozen(result.assignment));assert.ok(Object.isFrozen(result.assignment.capabilities));
 assert.doesNotMatch(JSON.stringify(result),/password|rtsp|token|secret/i);
 for(const extra of [{password:"secret"},{rtspUrl:"rtsp://private"},{apiToken:"secret"}])assert.deepEqual(authorizeIntegrationCapture({...input,authenticatedAssignment:{...assignment,...extra}}),{allowed:false,reason:"assignment_invalid"});
});
test("organização, câmera, zona, filial e terminal são comparados com escopo local",()=>{
 for(const field of ["organizationId","cameraId","zoneId"] as const)assert.deepEqual(authorizeIntegrationCapture({...input,expected:{...expected,[field]:other}}),{allowed:false,reason:"scope_mismatch"});
 for(const changed of [{branchId:"37767"},{terminalId:"FC77706E2048"}])assert.deepEqual(authorizeIntegrationCapture({...input,expected:{...expected,...changed}}),{allowed:false,reason:"scope_mismatch"});
});
test("expiração e revogação são reavaliadas a cada ciclo",()=>{
 assert.equal(authorizeIntegrationCapture(input).allowed,true);
 for(const time of ["2026-10-27T11:59:59Z","2026-10-27T13:00:00Z","2026-10-28T12:00:00Z"])assert.deepEqual(authorizeIntegrationCapture({...input,nowMs:Date.parse(time)}),{allowed:false,reason:"assignment_expired"});
 assert.equal(authorizeIntegrationCapture({...input,authenticatedAssignment:{...assignment,enabled:false}}).allowed,false);
 for(const changed of [{expiresAt:"2026-10-27T13:00:00"},{expiresAt:assignment.validFrom},{expiresAt:"2026-10-29T12:00:00Z"},{contractVersion:2},{capabilities:["ordinary_images"]},{maxGapMs:Infinity}])assert.equal(authorizeIntegrationCapture({...input,authenticatedAssignment:{...assignment,...changed}}).allowed,false);
});
test("fotografias comuns e sequência com lacunas excessivas não habilitam PDV",()=>{
 for(const source of [{temporalVideo:false,maximumGapMs:250},{temporalVideo:true,maximumGapMs:501},{temporalVideo:true,maximumGapMs:NaN}])assert.deepEqual(authorizeIntegrationCapture({...input,source}),{allowed:false,reason:"source_incompatible"});
});
