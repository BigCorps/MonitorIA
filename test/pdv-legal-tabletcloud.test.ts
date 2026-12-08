import assert from "node:assert/strict";
import test from "node:test";
import { classifyTabletCloudBadRequest, requestTabletCloudToken, readTabletCloudBranches, projectTabletCloudSale, tabletCloudSalesPath, readTabletCloudSalesPage, readTabletCloudSale, readTabletCloudProduct } from "../src/pdv-legal/tabletcloud-api";
import { createTabletCloudSource } from "../src/pdv-legal/tabletcloud-source";
import { preparePdvLegalBatch } from "../src/pdv-legal/sync-batch";
import { normalizePdvLegalSale } from "../src/pdv-legal/contract";
import { preparePdvAuditStorageRows } from "../src/pdv-legal/storage-rows";
import { getAuthorizedPdvBranches } from "../src/pdv-legal/authorized-terminals";
import { discoverTabletCloudConnection } from "../src/pdv-legal/tabletcloud-discovery";

const credentials={code:"31142",apiToken:"SYNTHETIC_COMPANY",integrationUsername:"SYNTHETIC_USER",integrationPassword:"SYNTHETIC_PASSWORD"};
const ref={vendaId:"123",branchId:"37766",terminalId:"8CFE728B0857"};
const window={from:"2026-10-19T06:00:00-03:00",to:"2026-10-19T07:00:00-03:00",recheck:false};
const raw={venda_id:123,loja_id:37766,terminal_id:ref.terminalId,valortotal:8,valorCancelamento:4,
  iscancelado:true,isestornado:false,dtabertura:"2026-10-19T06:00:00",dtrecebimento:"2026-10-19T06:01:17",dtestorno:"0001-01-01T00:00:00",
  clientes:[{cpf_cnpj:"PRIVATE_CPF",email:"PRIVATE_EMAIL"}],tokenParceiro:"PRIVATE_TOKEN",notas:[{xml:"PRIVATE_XML"}],
  formaPgtos:[{detalhes:[{numcartao:"PRIVATE_CARD"}]}],itens:[
    {codproduto:7,codigoVenda:"1204",nomeProduto:"Pastel de frango",quantidade:2,iscancelado:false,dtmovimento:"2026-10-19T06:00:03"},
    {codproduto:8,codigoVenda:"1205",quantidade:1,iscancelado:true,dtmovimento:"2026-10-19T06:00:11",dtcancelamento:"2026-10-19T06:00:25"},
  ]};
const page={current_page:1,total_pages:1,total_records:1,total_on_this_page:1,data:[raw]};
test("TabletCloud OAuth uses password grant at fixed HTTPS origin with all five fields",async()=>{
  const request=(async(url,init)=>{
    assert.equal(String(url),"https://api.tabletcloud.com.br/token");assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");
    const body=init?.body as URLSearchParams;
    assert.equal(body.get("grant_type"),"password");assert.equal(body.get("client_id"),"31142");
    assert.equal(body.get("username"),credentials.integrationUsername);assert.equal(body.get("password"),credentials.integrationPassword);
    assert.deepEqual([...body.keys()].sort(),["client_id","client_secret","grant_type","password","username"]);
    return Response.json({access_token:"SYNTHETIC_JWT",token_type:"bearer",expires_in:"43199"});
  }) as typeof fetch;
  assert.deepEqual(await requestTabletCloudToken(credentials,request),{accessToken:"SYNTHETIC_JWT",expiresIn:43199});
});
test("branch discovery returns only authorized code/name, strips fiscal keys and contacts",async()=>{
  const result=await readTabletCloudBranches("SYNTHETIC",["37766"],(async()=>Response.json([
    {codigo:37766,nome:"IDEAL LIFE",tokenP:"PRIVATE",cnpj:"PRIVATE",email:"PRIVATE"},
    {codigo:37651,nome:"OTHER_PRIVATE_BRANCH"},
  ])) as typeof fetch);
  assert.deepEqual(result,[{code:"37766",name:"IDEAL LIFE"}]);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|tokenP|cnpj|email/);
});
test("native field projection preserves partial cancellation without personal or fiscal data",()=>{
  const minimal=projectTabletCloudSale(raw,ref), sale=normalizePdvLegalSale(minimal);
  assert.equal(sale.registeredUnits,2);assert.equal(sale.cancelledUnits,1);assert.equal(sale.hasCancellation,true);
  assert.equal(sale.totalAmount,8);assert.equal(sale.cancelledAmount,4);assert.equal(sale.paymentRecorded,true);
  assert.equal(sale.items[0]?.reference,"1204");assert.equal(sale.items[0]?.productName,"Pastel de frango");assert.equal(sale.items[1]?.cancelledAt,"2026-10-19T06:00:25");
  assert.equal(sale.reversedAt,null);assert.doesNotMatch(JSON.stringify(minimal),/PRIVATE|clientes|notas|detalhes|tokenParceiro/);
  assert.throws(()=>preparePdvAuditStorageRows("00000000-0000-4000-8000-000000000001",sale),/timezone_required/);
  assert.throws(()=>projectTabletCloudSale({...raw,loja_id:37651},ref),/mismatch/);
});
test("list path requires explicit verified zone; UTC windows converted to supplier local time",()=>{
  const path=tabletCloudSalesPath({ ...window,from:"2026-10-19T09:00:00Z",to:"2026-10-19T10:00:00Z"},"37766",null,"America/Sao_Paulo");
  assert.equal(path,"/cupom/get/1/2026-10-19T06%3A00%3A00/2026-10-19T07%3A00%3A00/37766");
  assert.throws(()=>tabletCloudSalesPath(window,"37766",null,""),/timezone_required/);
  assert.throws(()=>tabletCloudSalesPath(window,"37766,37651",null,"America/Sao_Paulo"),/identifier_invalid/);
  assert.throws(()=>tabletCloudSalesPath({...window,from:"2026-10-19T06:00:00"},"37766",null,"America/Sao_Paulo"),/window_invalid/);
});
test("native pages accept 100 maximum, reject unexpected filial and wrong page before details",async()=>{
  const read=(data:unknown)=>readTabletCloudSalesPage("SYNTHETIC",window,"37766",null,"America/Sao_Paulo",(async()=>Response.json(data)) as typeof fetch);
  assert.deepEqual(await read(page),{references:[ref],nextCursor:null});
  await assert.rejects(()=>read({...page,data:[{...raw,loja_id:37651}]}),/branch/);
  await assert.rejects(()=>read({...page,current_page:2}),/page_invalid/);
  await assert.rejects(()=>read({...page,total_pages:0}),/page_invalid/);
});
test("401 retry budgets OAuth and every GET; batch contains minimized native detail",async()=>{
  let tokens=0,slots=0,calls=0;
  const detailPaths:string[]=[];
  const request=(async(url,init)=>{
    calls++;const path=new URL(String(url)).pathname;
    assert.equal(new URL(String(url)).origin,"https://api.tabletcloud.com.br");
    if(path==="/token") {tokens++;return Response.json({access_token:"jwt-"+tokens,token_type:"bearer",expires_in:43199});}
    assert.equal(init?.method,"GET");assert.equal((init?.headers as Record<string,string>).clientid,undefined);
    if(path.startsWith("/cupom/get/")) return tokens===1?new Response("PRIVATE",{status:401}):Response.json(page);
    detailPaths.push(path);
    return Response.json(raw);
  }) as typeof fetch;
  const source=createTabletCloudSource({organizationId:"org-a",authorizedOrganizationId:"org-a",branchId:"37766",terminalIds:[ref.terminalId],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",credentials,
    async beforeRequest(){},async reserveRequestSlot(){slots++;},request});
  const result=await preparePdvLegalBatch({organizationId:"org-a",branchId:"37766",window,source});
  assert.equal(result.sales.length,1);assert.equal(tokens,2);assert.equal(calls,5);assert.equal(slots,calls);
  assert.deepEqual(detailPaths,[`/cupom/getByMac/${ref.vendaId}/${ref.branchId}/${ref.terminalId}`]);
  assert.equal(result.sales[0]?.items[0]?.productName,"Pastel de frango");
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  await assert.rejects(()=>source.details({...ref,terminalId:"FC77706E2048"}),/branch/);
  await assert.rejects(()=>source.list(window,"37651",null),/branch/);
});
test("auth, rate limit and network failures expose safe codes only, no implicit provider fallback",async()=>{
  for(const [status,code] of [[401,"pdv_auth_rejected"],[429,"pdv_rate_limited"],[503,"pdv_provider_unavailable"]] as const)
    await assert.rejects(()=>requestTabletCloudToken(credentials,(async()=>new Response("PRIVATE",{status})) as typeof fetch),{message:code});
  let calls=0;
  const source=createTabletCloudSource({organizationId:"org-a",authorizedOrganizationId:"org-a",branchId:"37766",terminalIds:[ref.terminalId],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",credentials,
    async beforeRequest(){},async reserveRequestSlot(){throw Error("pdv_rate_limited");},request:(async()=>{calls++;return Response.json({});}) as typeof fetch});
  await assert.rejects(()=>source.list(window,"37766",null),{message:"pdv_rate_limited"});assert.equal(calls,0);
  await assert.rejects(()=>readTabletCloudSale("SYNTHETIC",{...ref,terminalId:"../../"},"37766"),/identifier_invalid/);
  assert.throws(()=>createTabletCloudSource({organizationId:"org-a",authorizedOrganizationId:"org-b",branchId:"37766",terminalIds:[ref.terminalId],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",credentials,async beforeRequest(){},async reserveRequestSlot(){}}),/scope_invalid/);
});
test("MAC case differences do not discard authorized sales; unknown cancellation is rejected",async()=>{
  const minimal=projectTabletCloudSale({...raw,terminal_id:ref.terminalId.toLowerCase()},ref);
  assert.equal(minimal.terminalId,ref.terminalId);
  assert.throws(()=>projectTabletCloudSale({...raw,iscancelado:"false"},ref),/payload_invalid/);
  const source=createTabletCloudSource({organizationId:"org-a",authorizedOrganizationId:"org-a",branchId:"37766",terminalIds:[ref.terminalId.toLowerCase()],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",credentials,
    async beforeRequest(){},async reserveRequestSlot(){},request:(async(url)=>new URL(String(url)).pathname==="/token"?
      Response.json({access_token:"SYNTHETIC",token_type:"bearer",expires_in:43199}):Response.json(page)) as typeof fetch});
  assert.equal((await source.list(window,"37766",null)).references.length,1);
});
test("product read is restricted to item IDs already seen in scoped sales and returns minimum fields",async()=>{
  let calls=0;
  const request=(async()=>{calls++;return Response.json({codigo:7,codigoVenda:1204,unidade:"UN",custo:"PRIVATE"});}) as typeof fetch;
  assert.deepEqual(await readTabletCloudProduct("SYNTHETIC","7",["7"],request),{productCode:"7",reference:"1204",unit:"UN"});
  await assert.rejects(()=>readTabletCloudProduct("SYNTHETIC","8",["7"],request),/scope_invalid/);assert.equal(calls,1);
});
test("camera selections expose only trusted organization branch/terminal inventory",()=>{
  const encoded=JSON.stringify([
    {organizationId:"org-a",branchId:"37766",branchName:"IDEAL LIFE",terminalIds:[ref.terminalId],apiToken:"PRIVATE"},
    {organizationId:"org-b",branchId:"37651",branchName:"PRIVATE",terminalIds:["FC77706E2048"]},
  ]);
  const branches=getAuthorizedPdvBranches(encoded,"org-a");
  assert.deepEqual(branches,[{code:"37766",name:"IDEAL LIFE",terminalIds:[ref.terminalId]}]);
  assert.doesNotMatch(JSON.stringify(branches),/PRIVATE|apiToken|org-b/);
  assert.deepEqual(getAuthorizedPdvBranches("{}","org-a"),[]);
});
test("one-shot discovery connects credentials to authorized branches and observed terminals without leaking JWT",async()=>{
  let slots=0,calls=0;
  const request=(async(url)=>{
    calls++;const path=new URL(String(url)).pathname;
    if(path==="/token")return Response.json({access_token:"PRIVATE_JWT",token_type:"bearer",expires_in:43199});
    if(path==="/filial/get")return Response.json([{codigo:37766,nome:"IDEAL LIFE",tokenP:"PRIVATE_FISCAL_KEY"},{codigo:37651,nome:"PRIVATE_OTHER_BRANCH"}]);
    return Response.json(page);
  }) as typeof fetch;
  const result=await discoverTabletCloudConnection({credentials,allowedBranches:[{code:"37766",name:"IDEAL LIFE",terminalIds:[ref.terminalId,"FC77706E2048"]}],window,verifiedTimeZone:"America/Sao_Paulo",async reserveRequestSlot(){slots++;},request});
  assert.deepEqual(result,[{code:"37766",name:"IDEAL LIFE",terminalIds:[ref.terminalId]}]);
  assert.equal(calls,3);assert.equal(slots,3);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});

test("provider 400 diagnostics emit only safe categories, never raw messages",async()=>{
  const {classifyTabletCloudBadRequest}=await import("../src/pdv-legal/tabletcloud-api");
  for(const [body,expected] of [["Data inicial inválida SECRET","date_or_interval"],["Nenhum registro encontrado","no_records_message"],["Object reference not set","provider_processing"],["PRIVATE_CUSTOMER","unclassified_body"],["","empty_body"]] as const){
    assert.equal(await classifyTabletCloudBadRequest(new Response(body,{status:400})),expected);
  }
});

test("official unpaged fallback after first-page 400 preserves scope and refuses truncation",async()=>{
  const paths:string[]=[];
  const read=(rows:unknown,cursor:string|null=null,status=400,body="generic error",enabled=true)=>readTabletCloudSalesPage("SYNTHETIC",window,"37766",cursor,"America/Sao_Paulo",(async(url)=>{
    const path=new URL(String(url)).pathname;paths.push(path);
    return /^\/cupom\/get\/\d+\//.test(path)?new Response(body,{status}):Response.json(rows);
  }) as typeof fetch,enabled);
  assert.deepEqual(await read([raw]),{references:[ref],nextCursor:null});
  assert.equal(paths.length,2);
  assert.equal(paths[1],paths[0].replace("/get/1/","/get/"));
  await assert.rejects(()=>read(Array.from({length:100},()=>raw)),/page_invalid/);
  await assert.rejects(()=>read([{...raw,loja_id:37651}]),/branch/);
  paths.length=0;await assert.rejects(()=>read([raw],"2"),/pdv_read_failed/);assert.equal(paths.length,1);
  paths.length=0;await assert.rejects(()=>read([raw],null,403),/pdv_auth_rejected/);assert.equal(paths.length,1);
  paths.length=0;await assert.rejects(()=>read([raw],null,400,"Filial inválida"),/pdv_read_failed/);assert.equal(paths.length,1);
  paths.length=0;await assert.rejects(()=>read([raw],null,400,"generic error",false),/pdv_read_failed/);assert.equal(paths.length,1);
});

test("diagnose access projects booleans only and consumes budget for each authorized request",async()=>{
  let slots=0;
  const source=createTabletCloudSource({organizationId:"org-a",authorizedOrganizationId:"org-a",branchId:"37766",terminalIds:[ref.terminalId],supplierScopeVerified:true,verifiedTimeZone:"America/Sao_Paulo",credentials,
    async beforeRequest(){},async reserveRequestSlot(){slots++;},request:(async(url)=>{
      const path=new URL(String(url)).pathname;
      if(path==="/token")return Response.json({access_token:"SYNTHETIC",token_type:"bearer",expires_in:43199});
      if(path==="/filial/get")return Response.json([{codigo:37766,nome:"IDEAL",tokenP:"PRIVATE"},{codigo:37651,nome:"OTHER"}]);
      if(path==="/dataaccess")return Response.json({codEmpresa:31142,codLoja:37766,ambienteProducao:true,isMaster:false,parceiro:{client_secret:"PRIVATE"}});
      throw Error("unexpected");
    }) as typeof fetch});
  const result=await source.diagnoseAccess();
  assert.deepEqual(result,{branchVisible:true,branchCheck:"read_ok",accessCheck:"read_ok",companyMatches:true,branchMatches:true,production:true,master:false});
  assert.equal(slots,3);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|OTHER|31142/);
});


test("same-day fiscal fallback after both timed HTTP 400 responses preserves exact interval and scope",async()=>{
  const paths:string[]=[];
  const range={...window,from:"2026-11-28T21:35:00Z",to:"2026-11-28T21:41:00Z"};
  const current={...raw,dtabertura:"2026-11-28T18:36:00",dtrecebimento:"2026-11-28T18:37:00",dtmovimento:"2026-11-28T18:37:00",dtestorno:null,itens:[]};
  const old={...current,venda_id:12345,dtabertura:"2026-11-28T12:00:00",dtrecebimento:"2026-11-28T12:01:00",dtmovimento:"2026-11-28T12:01:00"};
  const read=(rows:unknown,secondStatus=400,secondBody="generic error")=>readTabletCloudSalesPage("SYNTHETIC",range,"37766",null,"America/Sao_Paulo",(async(url)=>{
    const path=new URL(String(url)).pathname;paths.push(path);
    if(paths.length===1)return new Response("generic error",{status:400});
    if(paths.length===2)return new Response(secondBody,{status:secondStatus});
    return Response.json(rows);
  }) as typeof fetch,true);
  assert.deepEqual(await read([old,current,current]),{references:[ref],nextCursor:null});
  assert.equal(paths[2],"/cupom/get/2026-11-28/2026-11-28/37766");
  paths.length=0;await assert.rejects(()=>read([]),/pdv_read_failed/);
  paths.length=0;await assert.rejects(()=>read(Array.from({length:100},()=>current)),/pdv_read_failed/);
  paths.length=0;await assert.rejects(()=>read([{...current,loja_id:37651}]),/branch/);
  paths.length=0;await assert.rejects(()=>read([{...current,dtabertura:null,dtrecebimento:null,dtmovimento:null}]),/pdv_read_failed/);
  paths.length=0;await assert.rejects(()=>read([{...current,dtabertura:"2026-11-27T18:00:00",dtrecebimento:"2026-11-27T18:01:00",dtmovimento:"2026-11-27T18:01:00"}]),/pdv_read_failed/);
  paths.length=0;await assert.rejects(()=>read([current],403),/pdv_auth_rejected/);assert.equal(paths.length,2);
  paths.length=0;await assert.rejects(()=>read([current],400,"Filial inválida"),/pdv_read_failed/);assert.equal(paths.length,2);
});


test("TabletCloud token error diagnostics expose only an allowlisted OAuth code",async()=>{
  for(const code of ["invalid_grant","invalid_client","invalid_request","unsupported_grant_type","temporarily_unavailable","rate_limited"]){
    assert.equal(await classifyTabletCloudBadRequest(Response.json({error:code,error_description:"SECRET_TEST_PASSWORD",access_token:"SECRET_TOKEN"},{status:400}),"token"),"oauth_"+code);
  }
  assert.equal(await classifyTabletCloudBadRequest(Response.json({error:"SECRET_UNTRUSTED_CODE",error_description:"SECRET_TEST_PASSWORD"},{status:400}),"token"),"oauth_unclassified");
  assert.equal(await classifyTabletCloudBadRequest(new Response("SECRET_TEXT",{status:400}),"token"),"oauth_unclassified");
  assert.equal(await classifyTabletCloudBadRequest(new Response("",{status:400}),"token"),"empty_body");
  assert.equal(await classifyTabletCloudBadRequest(new Response("Nenhum registro encontrado",{status:400})),"no_records_message");
});
