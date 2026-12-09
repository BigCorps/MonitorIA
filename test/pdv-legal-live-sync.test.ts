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

test("HTTP read failures retry original window; malformed successful JSON and denied access stay fail-closed",async()=>{
  for(const [http,expectedCode,expectedStatus] of [
    [400,"provider_unavailable","retry_queued"],
    [404,"provider_unavailable","retry_queued"],
    [408,"provider_unavailable","retry_queued"],
    [429,"rate_limited","retry_queued"],
    [503,"provider_unavailable","retry_queued"],
    [403,"token_expired","manual_review"],
    [200,"invalid_payload","manual_review"],
  ] as const){
    const f=fixture();
    let failed:Parameters<PdvBatchQueue["fail"]>|undefined;
    const request:typeof fetch=async(input,init)=>{
      if(new URL(String(input)).pathname==="/token")return f.args.request(input,init);
      return new Response("invalid body",{status:http});
    };
    const result=await executeTabletCloudSyncBatch({...f.args,request,queue:{
      ...f.args.queue,async fail(...args){failed=args;return true;}
    }});
    assert.equal(result.status,expectedStatus);
    assert.equal(failed?.[0],lease);
    assert.equal(failed?.[1],expectedCode);
    assert.equal(f.metrics().commits,0);
  }
});
test("exhausted batch recovery preserves the non-null retry timestamp",async()=>{
  const {readFile}=await import("node:fs/promises");
  const source=await readFile(new URL("../src/pdv-legal/live-worker.ts",import.meta.url),"utf8");
  const migration=await readFile(new URL("../supabase/migrations/20261016060000_pdv_legal_leased_sync_off.sql",import.meta.url),"utf8");
  assert.match(migration,/retry_after\s+timestamptz\s+not null/i);
  assert.match(source,/\.update\(\{state:"prepared",failure_code:null,retry_after:now\.toISOString\(\)\}\)/);
  assert.doesNotMatch(source,/retry_after:null/);
});

test("unpaged fallback consumes an additional budget slot and commits only verified details",async()=>{
  const f=fixture();let paged=0,unpaged=0,calls=0;
  const request:typeof fetch=async(input,init)=>{
    calls++;const path=new URL(String(input)).pathname;
    if(/^\/cupom\/get\/1\//.test(path)){paged++;return new Response("generic failure",{status:400});}
    if(path.startsWith("/cupom/get/")){unpaged++;return Response.json([{loja_id:37766,venda_id:17,terminal_id:term}]);}
    return f.args.request(input,init);
  };
  assert.deepEqual(await executeTabletCloudSyncBatch({...f.args,request}),{status:"committed",salesStored:1});
  assert.equal(paged,1);assert.equal(unpaged,1);assert.equal(calls,4);assert.equal(f.metrics().reserved,4);
  assert.equal(f.metrics().commits,1);
});

test("official branch sync commits fiscal details with calibrated local timezone and never uses legacy endpoint",async()=>{
  const f=fixture();let calls=0;
  const request:typeof fetch=async(input,init)=>{
    calls++;const url=new URL(String(input));
    assert.equal(url.origin,"https://api.pdvlegal.com.br");
    if(url.pathname==="/token"){
      const b=init?.body as URLSearchParams;
      assert.equal(b.get("client_id"),"37766");
      assert.equal(b.get("grant_type"),"client_credentials");
      assert.equal(b.get("client_secret"),"MOCK_BRANCH");
      return Response.json({access_token:"MOCK_JWT",expires_in:28800,token_type:"Bearer"});
    }
    assert.equal((init?.headers as Record<string,string>).clientid,"37766");
    if(url.pathname==="/v1/venda"){
      assert.equal(url.searchParams.get("DataInicial"),"2026-10-19T08:00:00-03:00");
      assert.equal(url.searchParams.get("DataFinal"),"2026-10-19T08:05:00-03:00");
      assert.equal(url.searchParams.get("Filiais"),"37766");
      return Response.json({current_page:1,total_pages:1,total_records:1,total_on_this_page:1,data:[{lojaId:37766,vendaId:17,terminalId:term}]});
    }
    assert.equal(url.pathname,"/v1/venda/17/"+term+"/37766");
    return Response.json({lojaId:37766,vendaId:17,terminalId:term,dtAbertura:"2026-10-19T08:00:00",dtRecebimento:"2026-10-19T08:03:00",valorTotal:25,isCancelado:true,formaPgtos:[{numCartao:"PRIVATE"}],itens:[
      {codProduto:5,codRef:"789",nomeProduto:"PRODUTO TESTE",quantidade:2,isCancelado:false,dtMovimento:"2026-10-19T08:01:22"},
      {codProduto:6,codRef:"456",nomeProduto:"CANCELADO TESTE",quantidade:1,isCancelado:true,dtCancelamento:"2026-10-19T08:02:22"}
    ]});
  };
  const officialCredentials={code:"37766",clientId:"37766",apiToken:"MOCK_BRANCH"};
  assert.deepEqual(await executeTabletCloudSyncBatch({...f.args,officialCredentials,request}),{status:"committed",salesStored:1});
  assert.equal(calls,3);assert.equal(f.metrics().reserved,3);
  const stored=JSON.parse(f.metrics().stored);
  assert.equal(stored[0].sale.received_at,"2026-10-19T11:03:00.000Z");
  assert.equal(stored[0].sale.registered_units,2);
  assert.equal(stored[0].sale.cancelled_units,1);
  assert.equal(stored[0].items[0].product_name,"PRODUTO TESTE");
  assert.equal(stored[0].items[1].cancelled_at,"2026-10-19T11:02:22.000Z");
  assert.doesNotMatch(f.metrics().stored,/PRIVATE|MOCK_BRANCH/);
});
test("official authentication rejection never falls back to old API and never commits",async()=>{
  const f=fixture();let calls=0;
  const request:typeof fetch=async(input)=>{
    calls++;assert.equal(new URL(String(input)).origin,"https://api.pdvlegal.com.br");
    return new Response("PRIVATE",{status:400});
  };
  const officialCredentials={code:"37766",clientId:"37766",apiToken:"MOCK_BRANCH"};
  assert.deepEqual(await executeTabletCloudSyncBatch({...f.args,officialCredentials,request}),{status:"manual_review",salesStored:0});
  assert.equal(calls,1);assert.equal(f.metrics().commits,0);
  assert.equal((await executeTabletCloudSyncBatch({...f.args,officialCredentials:{...officialCredentials,code:"37651"},request})).status,"off");
  assert.equal(calls,1);
});
