import assert from "node:assert/strict";
import test from "node:test";
import { makePdvInternalQueue,makePdvGlobalReadBudget,type PdvInternalRpc } from "../src/pdv-legal/supabase-rpc-adapter";
import { executeOnePdvSyncIteration,type PdvBatchGates } from "../src/pdv-legal/sync-iteration";

const organizationId="00000000-0000-4000-8000-000000000001";
const batchId="00000000-0000-4000-8000-000000000011";
const leaseToken="00000000-0000-4000-8000-000000000012";
const gates:PdvBatchGates={
  requestedOrganizationId:organizationId, authorizedPilotOrganizationId:organizationId,
  branchId:"37651",formalAuthorizationVerified:true,exclusiveCredentialVerified:true,
  supplierContractVerified:true,explicitActivationEnabled:true,
};
test("adaptador mapeia RPCs, não expõe segredo nem permite requisições de outras filiais",async()=>{
  const calls:{name:string;args:Readonly<Record<string,unknown>>}[]=[];
  const rpc:PdvInternalRpc=async(name,args)=>{
    calls.push({name,args});
    if(name==="pdv_legal_claim_batch")return{error:null,data:[{
      out_batch_id:batchId,out_lease_token:leaseToken,out_attempt_count:1,
      out_window_from:"2026-10-15T09:00:00+00:00",out_window_to:"2026-10-15T09:05:00Z",
    }]};
    if(name==="pdv_legal_try_reserve_read_slot")return{error:null,data:true};
    if(name==="pdv_legal_renew_batch_lease")return{error:null,data:true};
    if(name==="pdv_legal_commit_prepared_batch")return{error:null,data:1};
    return{error:null,data:false};
  };
  const queue=makePdvInternalQueue(rpc);
  const budget=makePdvGlobalReadBudget(rpc,organizationId);
  let fetchCount=0;
  const result=await executeOnePdvSyncIteration({
    gates,queue,
    reader:{
      acquireGlobalReadSlot:budget,
      async list(){fetchCount++;return{references:[{vendaId:"11",terminalId:"1",branchId:"37651"}],nextCursor:null};},
      async details(){fetchCount++;return{
        vendaId:"11",lojaId:"37651",terminalId:"1",valorTotal:9,
        dtAbertura:"2026-10-15T06:01:00-03:00",
        dtRecebimento:"2026-10-15T06:01:10-03:00",
        formaPgtos:[{numCartao:"PERSONAL-SECRET",forma:"PIX"}],
        itens:[{codRef:"ABC",quantidade:1,isCancelado:false}],
      };},
    },
  });
  assert.deepEqual(result,{status:"committed",salesStored:1});
  assert.equal(fetchCount,2);
  assert.equal(calls.filter(x=>x.name==="pdv_legal_try_reserve_read_slot").length,2);
  assert.equal(calls.filter(x=>x.name==="pdv_legal_renew_batch_lease").length,3);
  const committed=calls.find(x=>x.name==="pdv_legal_commit_prepared_batch");
  assert.ok(committed);
  assert.equal(committed.args.p_lease_token,leaseToken);
  assert.equal((committed.args.p_sales as object[]).length,1);
  assert.equal((committed.args.p_items as object[]).length,1);
  assert.doesNotMatch(JSON.stringify(calls),/PERSONAL-SECRET|numCartao/);
});
test("respostas ambíguas do banco falham fechadas e não retornam erro cru",async()=>{
  const failRpc:PdvInternalRpc=async()=>({data:{untrusted:"SENSITIVE"},error:{message:"SENSITIVE_PASSWORD"}});
  const q=makePdvInternalQueue(failRpc);
  await assert.rejects(()=>q.claim(organizationId,"37651"),
    (e:unknown)=>e instanceof Error&&e.message==="pdv_rpc_unavailable"&&!e.message.includes("SENSITIVE"));
  const malformed:PdvInternalRpc=async()=>({data:[{out_batch_id:batchId,out_lease_token:leaseToken,
    out_attempt_count:1,out_window_from:"2026-10-15T09:00:00",
    out_window_to:"2026-10-15T09:05:00Z"}],error:null});
  await assert.rejects(()=>makePdvInternalQueue(malformed).claim(organizationId,"37651"),/pdv_rpc_lease_invalid/);
  await assert.rejects(()=>makePdvInternalQueue(async()=>({data:[{},{}],error:null})).claim(organizationId,"37651"),
    /pdv_rpc_lease_invalid/);
});
test("budget OFF impede cada GET sem expor dados da organização",async()=>{
  let requested=0;
  const budget=makePdvGlobalReadBudget(async(name)=>{
    requested++;
    assert.equal(name,"pdv_legal_try_reserve_read_slot");
    return{data:false,error:null};
  },organizationId);
  await assert.rejects(budget,/pdv_rate_limited/);
  assert.equal(requested,1);
});
test("escopo diferente é rejeitado antes de qualquer RPC",async()=>{
  let calls=0;
  const queue=makePdvInternalQueue(async()=>{calls++;return{data:true,error:null};});
  await assert.rejects(()=>queue.claim(organizationId,"../../filial"),/pdv_rpc_scope_invalid/);
  assert.equal(calls,0);
});
