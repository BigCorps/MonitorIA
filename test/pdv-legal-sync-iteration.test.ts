import assert from "node:assert/strict";
import test from "node:test";
import { executeOnePdvSyncIteration,type PdvBatchQueue,type PdvBatchReader,type PdvBatchGates,type LeasedPdvBatch } from "../src/pdv-legal/sync-iteration";

const org="00000000-0000-4000-8000-000000000001";
const other="00000000-0000-4000-8000-000000000002";
const batch:LeasedPdvBatch={
  organizationId:org,branchId:"37651",
  batchId:"00000000-0000-4000-8000-000000000011",
  leaseToken:"00000000-0000-4000-8000-000000000012",
  window:{from:"2026-10-15T09:00:00.000Z",to:"2026-10-15T09:10:00.000Z",recheck:false},
};
const gates:PdvBatchGates={
  requestedOrganizationId:org,authorizedPilotOrganizationId:org,branchId:"37651",
  formalAuthorizationVerified:true,exclusiveCredentialVerified:true,
  supplierContractVerified:true,explicitActivationEnabled:true,
};
function fake(overrides:Partial<PdvBatchReader>={},claimResult:LeasedPdvBatch|null=batch){
  const calls={claim:0,read:0,renew:0,permit:0,commit:0,fail:0,saved:"",errorCode:""};
  const queue:PdvBatchQueue={
    async claim(){calls.claim++;return claimResult;},
    async renew(){calls.renew++;return true;},
    async commit(_lease,sales){calls.commit++;calls.saved=JSON.stringify(sales);return sales.length;},
    async fail(_lease,code){calls.fail++;calls.errorCode=code;return true;},
  };
  const reader:PdvBatchReader={
    async acquireGlobalReadSlot(){calls.permit++;},
    async list(){calls.read++;return{references:[{vendaId:"11",terminalId:"1",branchId:"37651"}],nextCursor:null};},
    async details(){calls.read++;return{
      vendaId:11,terminalId:1,lojaId:37651,
      dtAbertura:"2026-10-15T06:00:00-03:00",
      dtRecebimento:"2026-10-15T06:01:22-03:00",
      valorTotal:19,formaPgtos:[{forma:"PIX",numCartao:"SENSITIVE_CARD"}],
      cliente:{nome:"SENSITIVE_NAME"},itens:[{
        codProduto:"8",codRef:"789",quantidade:2,isCancelado:false,dtMovimento:"2026-10-15T06:00:11-03:00",
      }]};},
    ...overrides,
  };
  return{calls,queue,reader};
}
test("gates OFF interrompem antes de tocar no DB ou fornecedor",async()=>{
  for(const patch of [
    {explicitActivationEnabled:false},{formalAuthorizationVerified:false},
    {exclusiveCredentialVerified:false},{supplierContractVerified:false},
    {authorizedPilotOrganizationId:other},
  ]){
    const f=fake();
    const result=await executeOnePdvSyncIteration({gates:{...gates,...patch},queue:f.queue,reader:f.reader});
    assert.equal(result.status,"off");
    assert.deepEqual(f.calls,{claim:0,read:0,renew:0,permit:0,commit:0,fail:0,saved:"",errorCode:""});
  }
});
test("conciliação mockada consome orçamento por GET, renova e persiste apenas payload mínimo",async()=>{
  const f=fake();
  const result=await executeOnePdvSyncIteration({gates,queue:f.queue,reader:f.reader});
  assert.deepEqual(result,{status:"committed",salesStored:1});
  assert.equal(f.calls.permit,2);
  assert.equal(f.calls.read,2);
  assert.equal(f.calls.renew,3);
  assert.equal(f.calls.commit,1);
  assert.doesNotMatch(f.calls.saved,/SENSITIVE_CARD|SENSITIVE_NAME|numCartao|cliente/);
  assert.match(f.calls.saved,/"registered_units":2/);
});
test("quebra de lease antes da primeira leitura impede GET e checkpoint",async()=>{
  const f=fake();
  const queue:PdvBatchQueue={...f.queue,async renew(){return false;}};
  const result=await executeOnePdvSyncIteration({gates,queue,reader:f.reader});
  assert.deepEqual(result,{status:"lease_lost",salesStored:0});
  assert.equal(f.calls.read,0);
  assert.equal(f.calls.permit,0);
  assert.equal(f.calls.commit,0);
});
test("429 no orçamento vira falha tipada e não persiste nada",async()=>{
  const f=fake({async acquireGlobalReadSlot(){throw new Error("pdv_rate_limited");}});
  const result=await executeOnePdvSyncIteration({gates,queue:f.queue,reader:f.reader});
  assert.deepEqual(result,{status:"retry_queued",salesStored:0});
  assert.equal(f.calls.commit,0);
  assert.equal(f.calls.read,0);
  assert.equal(f.calls.errorCode,"rate_limited");
});
test("resposta com venda de outra filial nunca vira checkpoint ou vazamento de corpo",async()=>{
  const f=fake({async list(){return{references:[{vendaId:"1",terminalId:"1",branchId:"OTHER"}],nextCursor:null};}});
  const result=await executeOnePdvSyncIteration({gates,queue:f.queue,reader:f.reader});
  assert.deepEqual(result,{status:"manual_review",salesStored:0});
  assert.equal(f.calls.errorCode,"invalid_payload");
  assert.equal(f.calls.commit,0);
});
test("lease devolvido para outra organização impede toda leitura",async()=>{
  const f=fake({}, {...batch,organizationId:other});
  assert.deepEqual(await executeOnePdvSyncIteration({gates,queue:f.queue,reader:f.reader}),
    {status:"manual_review",salesStored:0});
  assert.equal(f.calls.read,0);assert.equal(f.calls.commit,0);
});
