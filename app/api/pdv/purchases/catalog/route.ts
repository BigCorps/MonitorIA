import {NextResponse} from "next/server";
import {getPdvPurchaseScope} from "@/src/pdv-legal/pilot-access";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {decryptPdvCredentials} from "@/src/pdv-legal/credentials";
import {requestTabletCloudToken,readTabletCloudAccessSummary,TABLETCLOUD_ORIGIN} from "@/src/pdv-legal/tabletcloud-api";
export const dynamic="force-dynamic";
export const runtime="nodejs";
const DREAMS="551ce365-83ed-40b4-9b28-574e0adb228f";
const reply=(data:unknown,status=200)=>NextResponse.json(data,{status,headers:{"Cache-Control":"private, no-store"}});
const str=(x:unknown,max=160)=>typeof x==="string"?x.slice(0,max).trim():"";
const code=(x:unknown)=>/^[1-9]\d{0,9}$/.test(String(x??""))?String(x):"";
function rows(x:unknown,max:number):Record<string,unknown>[] {
  if(!Array.isArray(x)||x.length>max||x.some(y=>!y||typeof y!=="object"||Array.isArray(y)))throw new Error("invalid_response");
  return x as Record<string,unknown>[];
}
export async function GET(req:Request){
  const branch=new URL(req.url).searchParams.get('branch');
  if(branch!==null&&!/^[1-9]\d{0,9}$/.test(branch))return reply({error:'invalid_branch'},400);
  const scope=await getPdvPurchaseScope();
  const e=process.env;
  if(!scope||scope.organizationId!==DREAMS||e.PDV_LEGAL_PILOT_ORGANIZATION_ID!==DREAMS)return reply({error:"forbidden"},403);
  // Separate gate: existing sales authorization does not imply authorization to read the full catalog.
  if(e.PDV_PURCHASE_CATALOG_READ_ENABLED!=="true"||e.PDV_LEGAL_API_PROVIDER!=="tabletcloud"||e.PDV_LEGAL_FORMAL_AUTHORIZATION_VERIFIED!=="true"||!e.PDV_LEGAL_CREDENTIALS_KEY_B64||!e.PDV_LEGAL_INTEGRATION_USERNAME||!e.PDV_LEGAL_INTEGRATION_PASSWORD)return reply({error:"catalog_not_enabled"},503);
  let stage="connection";
  try{
    const admin=createAdminClient();
    const c=await admin.from("pdv_legal_connections").select("credential_ciphertext").eq("organization_id",DREAMS).maybeSingle();
    if(c.error||!c.data?.credential_ciphertext)return reply({error:"connection_unavailable"},503);
    const credentials=decryptPdvCredentials(DREAMS,c.data.credential_ciphertext,e.PDV_LEGAL_CREDENTIALS_KEY_B64);
    const request:typeof fetch=async(input,init)=>{
      const url=new URL(input instanceof Request?input.url:String(input));
      const method=init?.method??"GET";
      if(url.origin!==TABLETCLOUD_ORIGIN||!((method==="POST"&&url.pathname==="/token")||(method==="GET"&&(["/dataaccess","/filial/get","/produtos/get"].includes(url.pathname)||(branch!==null&&url.pathname==="/tabelapreco/get/"+branch)))))throw new Error("route_not_allowed");
      await new Promise(resolve=>setTimeout(resolve,1100));
      const {data,error}=await admin.rpc("pdv_legal_try_reserve_read_slot",{p_organization_id:DREAMS});
      if(error||data!==true)throw new Error("budget_unavailable");
      return fetch(input,{...init,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
    };
    stage="authentication";
    const token=await requestTabletCloudToken({...credentials,integrationUsername:e.PDV_LEGAL_INTEGRATION_USERNAME,integrationPassword:e.PDV_LEGAL_INTEGRATION_PASSWORD},request);
    stage="scope";
    const access=await readTabletCloudAccessSummary(token.accessToken,credentials.code,"37766",request);
    if(access.companyMatches!==true||access.master!==true||access.production!==true)return reply({error:"company_scope_unverified"},403);
    async function get(path:string,max:number){
      const res=await request(new URL(path,TABLETCLOUD_ORIGIN),{method:"GET",headers:{Authorization:"Bearer "+token.accessToken,Accept:"application/json"}});
      if(!res.ok){console.warn("pdv_purchase_read_http",{stage,status:res.status});throw new Error(res.status===401||res.status===403?"provider_access_denied":"provider_error");}
      // Bound response bytes before parsing; never log raw data or return fiscal secrets.
      const reader=res.body?.getReader();if(!reader)throw new Error("empty_response");
      let bytes=0,body="";const decoder=new TextDecoder();
      try{while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>12_000_000)throw new Error("response_limit");body+=decoder.decode(value,{stream:true});}body+=decoder.decode();}finally{await reader.cancel().catch(()=>{});}
      return rows(JSON.parse(body),max);
    }
    stage="branches";
    const branches=(await get("/filial/get",500)).map(r=>({code:code(r.codigo),name:str(r.nome)})).filter(r=>r.code&&r.name);
    if(branch!==null){
      if(!branches.some(b=>b.code===branch))return reply({error:"branch_not_authorized"},403);
      const amount=(x:unknown)=>typeof x==="number"&&Number.isFinite(x)&&x>=0?x:null;
      stage="prices";
      const prices=(await get("/tabelapreco/get/"+branch,20000)).map(r=>{if(code(r.codFilial)!==branch)throw new Error("branch_mismatch");return {code:code(r.codProduto),cost:amount(r.valorCusto),price:amount(r.valor)};}).filter(r=>r.code);
      if(new Set(prices.map(p=>p.code)).size!==prices.length)throw new Error("duplicate_price");
      console.info("pdv_purchase_read_ok",{stage,count:prices.length});
      return reply({branch,prices,readAt:new Date().toISOString()});
    }
    stage="products";
    const products=(await get("/produtos/get",20000)).map(r=>({code:code(r.codigo),name:str(r.descricaoCupom),ean:str(r.codigoEAN,32),unit:str(r.unidade,20)})).filter(r=>r.code&&r.name);
    console.info("pdv_purchase_read_ok",{stage,branches:branches.length,count:products.length});
    return reply({branches,products});
  }catch(e){const raw=e instanceof Error?e.message:"";const reason=["provider_access_denied","provider_error","invalid_response","branch_mismatch","duplicate_price","response_limit","budget_unavailable"].includes(raw)?raw:"unavailable";console.warn("pdv_purchase_read_failed",{stage,reason});return reply({error:"catalog_unavailable",stage,reason},503);}
}
