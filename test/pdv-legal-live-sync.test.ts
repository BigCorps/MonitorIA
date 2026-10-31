import assert from "node:assert/strict";
import test from "node:test";
import {executeTabletCloudSyncBatch} from "../src/pdv-legal/live-sync";
import type {PdvBatchQueue,LeasedPdvBatch} from "../src/pdv-legal/sync-iteration";

const org="00000000-0000-4000-8000-000000000001";
const term="8CFE728B0857";
const lease:LeasedPdvBatch={
  organizationId:org,branchId:"37766",batchId:"00000000-0000-4000-8000-000000000002",
  leaseToken:"00000000-0000-4000-8000-000000000003",
  window:{from:"2026-10-19T11:00:00Z",to:"2026-10-19T11:05:00Z",recheck:false},
};
const gates={
  explicitlyEnabled:true,formalAuthorizationVerified:true,
  credentialScopeVerified:true,providerContractVerified:true,
  clockCalibrated:true,liveCameraLinked:true,
};
function fixture(){
  let getCount=0,reserved=0,commits=0,renewals=0,claims=0,errors=0,stored="";
  let leaseEnabled=true;
  const queue:PdvBatchQueue={
    async claim(){claims++;return lease;},
    async renew(){renewals++;return leaseEnabled;},
    async commit(_l,data){commits++;stored=JSON.stringify(data);return data.length;},
    async fail(){errors++;return true;},
  };
  const request=(async(input:URL|RequestInfo,init?:RequestInit)=>{
    getCount++;
    const path=new URL(String(input)).pathname;
    if(path==="/token")
      return new Response(JSON.stringify({access_token:"MOCK_JWT",token_type:"bearer",expires_in:43199}),{status:200});
    if(path.startsWith("/cupom/get/"))
      return new Response(JSON.stringify({
        current_page:1,total_pages:1,total_on_this_page:1,total_records:1,
        data:[{loja_id:37766,venda_id:17,terminal_id:term}],
      }),{status:200});
    if(path==="/cupom/getByMac/17/37766/"+term)
      return new Response(JSON.stringify({
        loja_id:37766,venda_id:17,terminal_id:term,
        iscancelado:false,isestornado:false,
        dtabertura:"2026-10-19T08:00:00",
        dtrecebimento:"2026-10-19T08:03:00",
        dtestorno:"0001-01-01T00:00:00",
        valortotal:25,
        formaPgtos:[{numCartao:"NO_LEAK",tipo:"PIX"}],
        cliente:{nome:"SECRET_PERSON"},
        itens:[{codproduto:5,codigoVenda:"789",quantidade:2,
          iscancelado:false,dtmovimento:"2026-10-19T08:01:22",dtcancelamento:"0001-01-01T00:00:00"}],
      }),{status:200});
    throw new Error("unexpected path "+path);
  }) as typeof fetch;
  const args={
    organizationId:org,authorizedOrganizationId:org,
    branchId:"37766",terminalIds:[term],verifiedTimeZone:"America/Sao_Paulo",
    credentials:{code:"31142",apiToken:"MOCK_SECRET",integrationUsername:"TEST_USER",integrationPassword:"MOCK_PASS"},
    gate:gates,queue,request,async reserveGlobalSlot(){reserved++;},
  };
  return {args,metrics:()=>({getCount,reserved,commits,renewals,claims,errors,stored}),
    loseLease(){leaseEnabled=false}};
}
test("OFF até câmera online + relógios calibrados e autorização formal",async()=>{
  for(const key of Object.keys(gates) as (keyof typeof gates)[]){
    const f=fixture();
    const result=await executeTabletCloudSyncBatch({...f.args,gate:{...gates,[key]:false}});
    assert.equal(result.status,"off");
    assert.equal(f.metrics().claims,0);
    assert.equal(f.metrics().getCount,0);
  }
});
test("realiza 3 reservas para 3 HTTP mockados (OAuth, página, detalhe) e guarda somente DTO mínimo",async()=>{
  const f=fixture();
  const r=await executeTabletCloudSyncBatch(f.args);
  assert.deepEqual(r,{status:"committed",salesStored:1});
  assert.equal(f.metrics().getCount,3);
  assert.equal(f.metrics().reserved,3);
  assert.equal(f.metrics().commits,1);
  assert.ok(f.metrics().renewals>=3);
  assert.match(f.metrics().stored,/"2026-10-19T11:03:00.000Z"/);
  assert.doesNotMatch(f.metrics().stored,/NO_LEAK|SECRET_PERSON|MOCK_PASS|MOCK_SECRET/);
});
test("lease perdido impede chamada HTTP e checkpoint",async()=>{
  const f=fixture();f.loseLease();
  assert.deepEqual(await executeTabletCloudSyncBatch(f.args),{status:"lease_lost",salesStored:0});
  assert.equal(f.metrics().getCount,0);
  assert.equal(f.metrics().commits,0);
});
test("não consulta dados se organização/filial/terminais não autorizados",async()=>{
  const f=fixture();
  assert.equal((await executeTabletCloudSyncBatch({...f.args,authorizedOrganizationId:null})).status,"off");
  assert.equal((await executeTabletCloudSyncBatch({...f.args,terminalIds:["INVENTED"]})).status,"off");
  assert.equal(f.metrics().getCount,0);
});

test("explicit fiscal-only pilot persists items without falsely certifying video timing",async()=>{
  const f=fixture();
  const result=await executeTabletCloudSyncBatch({...f.args,gate:{
    ...gates,clockCalibrated:false,liveCameraLinked:false,fiscalOnlyEnabled:true
  }});
  assert.deepEqual(result,{status:"committed",salesStored:1});
  assert.equal(f.metrics().commits,1);
  assert.match(f.metrics().stored,/"registered_units":2/);
  assert.match(f.metrics().stored,/"quantity":2/);
});
test("fiscal-only never bypasses formal authorization, tenant scoping or provider checks",async()=>{
  for(const key of ["formalAuthorizationVerified","credentialScopeVerified","providerContractVerified","explicitlyEnabled"] as const){
    const f=fixture();
    const status=await executeTabletCloudSyncBatch({...f.args,gate:{
      ...gates,[key]:false,clockCalibrated:false,liveCameraLinked:false,fiscalOnlyEnabled:true
    }});
    assert.equal(status.status,"off");assert.equal(f.metrics().claims,0);
  }
});
