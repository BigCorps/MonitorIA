import assert from "node:assert/strict";
import test from "node:test";
import { requestPdvClientCredentials, pdvSalesParameters, parsePdvSalesPage, readPdvSaleDetail } from "../src/pdv-legal/official-api";
import { createPdvTokenCache, createPdvTokenLease, withPdvToken } from "../src/pdv-legal/token-lease";
import { compareCheckout } from "../src/pdv-legal/reconciliation";
import { createOfficialPdvSource, officialPdvDays } from "../src/pdv-legal/official-source";
import { isAuthorizedPdvTerminal } from "../src/pdv-legal/authorized-terminals";

const window = { from: "2026-10-19T10:00:00-03:00", to: "2026-10-19T10:10:00-03:00", recheck: false };
const credentials = { accessToken: "SYNTHETIC_JWT", clientId: "SYNTHETIC_CLIENT" };
test("OAuth sends only official form credentials to fixed origin; no portal login", async () => {
  const request = (async (url, init) => {
    assert.equal(String(url), "https://api.pdvlegal.com.br/token");
    assert.equal(init?.method, "POST"); assert.equal(init?.redirect, "error");
    assert.equal((init?.headers as Record<string,string>)["Content-Type"], "application/x-www-form-urlencoded");
    const body = init?.body as URLSearchParams;
    assert.deepEqual([...body.keys()].sort(), ["client_id", "client_secret", "grant_type"]);
    assert.equal(body.get("grant_type"), "client_credentials");
    return Response.json({ access_token: "SYNTHETIC_JWT", expires_in: 28800, token_type: "Bearer" });
  }) as typeof fetch;
  assert.deepEqual(await requestPdvClientCredentials({code:"37766",apiToken:"SYNTHETIC_SECRET"},request),
    { accessToken:"SYNTHETIC_JWT",expiresIn:28800 });
});
test("authentication errors never expose supplier body and never retry rejected credentials", async () => {
  for (const [status, code] of [[401,"pdv_auth_rejected"],[429,"pdv_rate_limited"],[503,"pdv_provider_unavailable"]] as const) {
    let calls=0;
    const request=(async()=>{calls++;return new Response("PRIVATE_SUPPLIER_BODY",{status});}) as typeof fetch;
    await assert.rejects(()=>requestPdvClientCredentials({code:"37766",apiToken:"SYNTHETIC"},request),{message:code});
    assert.equal(calls,1);
  }
});
test("malformed token response and unavailable network fail closed",async()=>{
  for(const row of [{access_token:"jwt"},{access_token:"jwt",expires_in:NaN},{access_token:"jwt",expires_in:600,token_type:"Basic"}])
    await assert.rejects(()=>requestPdvClientCredentials({code:"37766",apiToken:"SYNTHETIC"},(async()=>Response.json(row)) as typeof fetch),/pdv_token_response_invalid/);
  await assert.rejects(()=>requestPdvClientCredentials({code:"37766",apiToken:"SYNTHETIC"},(async()=>{throw Error("SECRET_URL");}) as typeof fetch),{message:"pdv_provider_unavailable"});
});
test("official requests use the confirmed date-only query and both days when local midnight crosses",()=>{
  assert.deepEqual(pdvSalesParameters("2026-10-19","37766",1),{
    DataInicial:"2026-10-19",DataFinal:"2026-10-19",Filiais:"37766",Pagina:"1",MaxRegistros:"100",
  });
  for(const branch of ["", "37766,37651", "../filial"])
    assert.throws(()=>pdvSalesParameters("2026-10-19",branch,1),/pdv_identifier_invalid/);
  assert.throws(()=>pdvSalesParameters("2026-10-19","37766",0),/pdv_page_invalid/);
  for(const day of [window.from, "2026-10-19T10:00:00", "2026-02-30"])
    assert.throws(()=>pdvSalesParameters(day,"37766",1),/pdv_window_invalid/);
  assert.deepEqual(officialPdvDays({
    from:"2026-10-19T02:58:00Z",to:"2026-10-19T03:05:00Z",recheck:false,
  },"America/Sao_Paulo"),["2026-10-19","2026-10-18"]);
});
const page={current_page:1,total_pages:2,total_records:2,total_on_this_page:1,data:[{vendaId:1,lojaId:37766,terminalId:"AA:BB:CC:DD:EE:FF",nomeVendedor:"PRIVATE"}]};
test("official page projection strips unrelated data and checks pagination and branch",()=>{
  const result=parsePdvSalesPage(page,"37766",1);
  assert.equal(result.nextPage,2); assert.doesNotMatch(JSON.stringify(result),/PRIVATE|nomeVendedor/);
  assert.throws(()=>parsePdvSalesPage(page,"37651",1),/branch/);
  assert.throws(()=>parsePdvSalesPage({...page,current_page:2},"37766",1),/page_invalid/);
  assert.throws(()=>parsePdvSalesPage({...page,total_pages:0},"37766",1),/page_invalid/);
});
test("detail supports MAC terminals and strips PII; rejects mismatched branch before request",async()=>{
  const ref={vendaId:"1",branchId:"37766",terminalId:"AA:BB:CC:DD:EE:FF"};let calls=0;
  const request=(async(url,init)=>{
    calls++;assert.match(String(url),/AA%3ABB%3ACC%3ADD%3AEE%3AFF\/37766$/);assert.equal(init?.method,"GET");
    return Response.json({vendaId:1,lojaId:37766,terminalId:ref.terminalId,valorTotal:5,clientes:[{cpf:"PRIVATE"}],itens:[{quantidade:1,codRef:"789"}],formaPgtos:[{numCartao:"PRIVATE"}]});
  }) as typeof fetch;
  const result=await readPdvSaleDetail(credentials,ref,"37766",request);
  assert.equal(result.registeredUnits,1);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|cpf|numCartao/);
  await assert.rejects(()=>readPdvSaleDetail(credentials,ref,"37651",request),/branch/);assert.equal(calls,1);
});
test("independent connection leases never share tokens and 401 refresh is bounded",async()=>{
  let a=0,b=0,reads=0;
  const first=createPdvTokenLease(async()=>({accessToken:"org-a-"+ ++a,expiresIn:600}));
  const second=createPdvTokenLease(async()=>({accessToken:"org-b-"+ ++b,expiresIn:600}));
  assert.deepEqual(await Promise.all([first.get(),second.get()]),["org-a-1","org-b-1"]);
  await assert.rejects(()=>withPdvToken(first,async()=>{reads++;throw Error("pdv_token_expired");}),/expired/);
  assert.equal(reads,2);assert.equal(a,2);assert.equal(b,1);
});
test("NaN, Infinity and confidence above one remain inconclusive",()=>{
  for(const countConfidence of [NaN,Infinity,1.1])
    assert.deepEqual(compareCheckout({branchId:"37766",terminalId:"1",observedUnits:1,countConfidence,startedAt:window.from,endedAt:window.to,clockOffsetSeconds:0},[]),{status:"inconclusive",reason:"visibility"});
});

test("server terminal inventory fails closed across organization, branch and terminal",()=>{
  const raw=JSON.stringify([{organizationId:"org-a",branchId:"37766",terminalIds:["AA:BB"]}]);
  assert.equal(isAuthorizedPdvTerminal(raw,"org-a","37766","AA:BB"),true);
  for(const [org,branch,terminal] of [["org-b","37766","AA:BB"],["org-a","37651","AA:BB"],["org-a","37766","ZZ"]])
    assert.equal(isAuthorizedPdvTerminal(raw,org!,branch!,terminal!),false);
  assert.equal(isAuthorizedPdvTerminal(undefined,"org-a","37766","AA:BB"),false);
});
test("official source connects OAuth/page/detail to batch and budgets every HTTP including 401 retry",async()=>{
  let calls=0,slots=0,auths=0;
  const request=(async(url)=>{
    calls++;const path=new URL(String(url)).pathname;
    if(path==="/token") {auths++;return Response.json({access_token:"jwt-"+auths,expires_in:600});}
    if(path==="/v1/venda") {
      if(auths===1)return new Response("PRIVATE",{status:401});
      return Response.json({...page,total_pages:1,total_records:1});
    }
    return Response.json({vendaId:1,lojaId:37766,terminalId:"AA:BB:CC:DD:EE:FF",valorTotal:5,
      dtRecebimento:"2026-10-19T10:03:00",itens:[{quantidade:1,nomeProduto:"REFRIGERANTE TESTE",dtMovimento:"2026-10-19T10:02:30"}],formaPgtos:[{numCartao:"PRIVATE"}],clientes:[{cpf:"PRIVATE"}]});
  }) as typeof fetch;
  const source=createOfficialPdvSource({organizationId:"org-a",authorizedOrganizationId:"org-a",branchId:"37766",
    terminalIds:["AA:BB:CC:DD:EE:FF"],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",
    credentials:{code:"37766",apiToken:"SYNTHETIC",clientId:"37766"},
    async beforeRequest(){},async reserveRequestSlot(){slots++;},request});
  const listed=await source.listDay("2026-10-19",1);
  const result=await source.details(listed.references[0]!);
  assert.equal(listed.references.length,1);assert.equal(calls,5);assert.equal(slots,calls);
  assert.equal(result.receivedAt,"2026-10-19T13:03:00.000Z");
  assert.equal(result.items[0]?.productName,"REFRIGERANTE TESTE");
  assert.equal(result.items[0]?.movedAt,"2026-10-19T13:02:30.000Z");
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE|cpf|numCartao/);
  await assert.rejects(()=>source.details({vendaId:"1",branchId:"37651",terminalId:"AA:BB:CC:DD:EE:FF"}),/branch/);
  await assert.rejects(()=>source.details({vendaId:"1",branchId:"37766",terminalId:"OTHER"}),/branch/);
});

test("warm token cache renews using the current batch callback before expiry", async ()=>{
  let now=0, acquisitions=0;
  const bind=createPdvTokenCache(()=>now);
  const first=bind(async()=>{ acquisitions++; return {accessToken:"first",expiresIn:28800}; });
  const later=bind(async()=>{ acquisitions++; return {accessToken:"later",expiresIn:28800}; });
  assert.equal(await first.get(),"first");
  now=60_000;
  assert.equal(await later.get(),"first");
  now=(28800-299)*1000;
  assert.equal(await later.get(),"later");
  assert.equal(acquisitions,2);
});
