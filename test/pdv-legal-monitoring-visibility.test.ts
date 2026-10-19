import test from "node:test";
import assert from "node:assert/strict";
import {
  pdvMonitoringVisibility,pdvMayStartWithCamera,
  uniquePdvTerminalCameraKeys,type PdvMonitoringCandidate,
} from "../src/pdv-legal/monitoring-visibility";

const org="00000000-0000-4000-8000-000000000001";
const other="00000000-0000-4000-8000-000000000002";
const camera="00000000-0000-4000-8000-000000000030";
const active:PdvMonitoringCandidate={
  requestedOrganizationId:org,connectionOrganizationId:org,
  credentialStatus:"paused",bindingOrganizationId:org,
  cameraId:camera,branchCode:"37766",terminalId:"8CFE728B0857",
  bindingStatus:"draft",checkpointStatus:"enabled",budgetEnabled:true,
  allowedTerminal:true,featureEnabled:true,
};
test("sem integração, sem vínculo ou só credencial salva => MonitorIA normal",()=>{
  const cases:Partial<PdvMonitoringCandidate>[]=[
    {featureEnabled:false},
    {connectionOrganizationId:null},
    {connectionOrganizationId:other},
    {bindingOrganizationId:other},
    {credentialStatus:null},
    {bindingStatus:"inactive"},
    {checkpointStatus:"paused"},
    {checkpointStatus:null},
    {budgetEnabled:false},
    {allowedTerminal:false},
    {branchCode:"37651",allowedTerminal:false},
    {terminalId:"invalid"},
    {cameraId:"invalid"},
  ];
  for(const fields of cases)
    assert.equal(pdvMonitoringVisibility({...active,...fields}),"normal",
      "Deve manter interface normal: "+JSON.stringify(fields));
});
test("filial, terminal e organização autorizados, com sincronização ativa => modo conectado",()=>{
  assert.equal(pdvMonitoringVisibility(active),"connected");
});
test("conectar fisicamente a câmera não equivale a liberar análise e sincronização",()=>{
  const good={pairingStatus:"paired",cameraStatus:"online",
    lastSeenAt:"2026-10-19T12:00:00Z",nowIso:"2026-10-19T12:01:00Z",
    operationalAccessEnabled:true,monitoringAllowed:true};
  assert.equal(pdvMayStartWithCamera("connected",good),true);
  assert.equal(pdvMayStartWithCamera("normal",good),false);
  for(const broken of [
    {pairingStatus:"pending"},{cameraStatus:"disabled"},{cameraStatus:"error"},{cameraStatus:"pending"},
    {operationalAccessEnabled:false},{monitoringAllowed:false},
    {lastSeenAt:null},{lastSeenAt:"2026-10-19T11:45:00Z"},
    {lastSeenAt:"2026-10-19T12:10:00Z"},
  ])assert.equal(pdvMayStartWithCamera("connected",{...good,...broken}),false);
});
test("uma câmera por caixa: colisões não recebem vendas, outros terminais continuam",()=>{
  const input=[
    {cameraId:camera,branchCode:"37766",terminalId:"8CFE728B0857"},
    {cameraId:other,branchCode:"37766",terminalId:"8cfe728b0857"},
    {cameraId:"unique",branchCode:"37766",terminalId:"FC77706E2048"},
  ];
  assert.deepEqual(uniquePdvTerminalCameraKeys(input),[input[2]]);
});
