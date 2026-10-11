import { z } from "zod";

const Surface = z.object({
  label:z.enum(["standard","vip"]),origin:z.string().url(),organizationId:z.string().uuid(),
  cameraId:z.string().uuid(),foreignCameraId:z.string().uuid(),fromDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),toDate:z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dashboardPath:z.enum(["/dashboard","/vip/dashboard"]).optional(),
  evidenceIds:z.array(z.string().uuid()).min(1),assetId:z.string().uuid(),expiredAssetId:z.string().uuid(),foreignAssetId:z.string().uuid(),
  cookies:z.object({aal2:z.string(),aal1:z.string(),refresh:z.string()}),
  tokens:z.object({aal2:z.string(),aal1:z.string(),outsider:z.string(),revoked:z.string(),expired:z.string()}),
}).strict();
export const SmokeManifest = z.object({syntheticOnly:z.literal(true),supabaseOrigin:z.string().url(),publishableKeyEnv:z.string(),surfaces:z.array(Surface).length(2)}).strict();
export type IntegratedSmokeManifest = z.infer<typeof SmokeManifest>;

function isolatedOrigin(value:string) {
  const url=new URL(value);
  if(url.protocol!=="http:"||url.username||url.password||url.search||url.hash||url.pathname!=="/"||
    !["localhost","127.0.0.1","[::1]"].includes(url.hostname)&&!url.hostname.endsWith(".local")) throw new Error("isolated_local_origin_required");
  return url.origin;
}
export async function runIntegratedSmoke(input:unknown,env:Record<string,string|undefined>,fetcher:typeof fetch=fetch) {
  if(env.MONITORIA_SMOKE_ISOLATED_APPROVED!=="synthetic-local-only"||env.MONITORIA_SMOKE_PAID_PROVIDERS_DISABLED!=="true")throw new Error("isolated_smoke_authorization_required");
  const manifest=SmokeManifest.parse(input),db=isolatedOrigin(manifest.supabaseOrigin);
  if(new Set(manifest.surfaces.map(s=>s.label)).size!==2)throw new Error("standard_and_vip_required");
  for(const s of manifest.surfaces)isolatedOrigin(s.origin);
  const credential=(name:string)=>{const value=env[name];if(!/^[A-Z][A-Z0-9_]+$/.test(name)||!value||/[\r\n]/.test(value))throw new Error("smoke_credential_missing");return value;};
  const checks:Array<{surface:string;check:string;passed:boolean}>=[];
  const verify=(surface:string,check:string,passed:boolean)=>{checks.push({surface,check,passed});if(!passed)throw new Error(`smoke_check_failed:${surface}:${check}`);};
  const request=(url:string,init:RequestInit={})=>fetcher(url,{...init,redirect:"manual",signal:AbortSignal.timeout(10000)});
  for(const surface of manifest.surfaces) {
    const origin=isolatedOrigin(surface.origin),label=surface.label;
    for(const kind of ["aal2","aal1","outsider","revoked","expired"] as const) {
      const response=await request(db+"/rest/v1/rpc/assistant_search_access_v3",{method:"POST",headers:{"content-type":"application/json",apikey:credential(manifest.publishableKeyEnv),authorization:"Bearer "+credential(surface.tokens[kind])},body:JSON.stringify({p_organization_id:surface.organizationId})});
      const value=response.status===200?await response.json():null;
      verify(label,"rpc_"+kind,kind==='aal2'?response.status===200&&value===true:
        kind==='expired'?response.status===401:[401,403].includes(response.status)||response.status===200&&value===false);
      const probe=await request(db+"/rest/v1/rpc/assistant_hybrid_event_search_v3",{method:"POST",headers:{"content-type":"application/json",apikey:credential(manifest.publishableKeyEnv),authorization:"Bearer "+credential(surface.tokens[kind])},body:JSON.stringify({p_organization_id:surface.organizationId,p_from:surface.fromDate+'T00:00:00Z',p_to:new Date(Date.parse(surface.toDate+'T00:00:00Z')+86400000).toISOString(),p_query:'entrega',p_limit:5})});
      verify(label,"protected_search_"+kind,kind==='aal2'?probe.status===200:[401,403].includes(probe.status));
    }
    const body={message:"Mostre acontecimentos",threadId:null,fromDate:surface.fromDate,toDate:surface.toDate,cameraId:surface.cameraId,siteId:null,ageGroup:null};
    const query=(cookie:string|null,payload=body)=>request(origin+"/api/assistant/query",{method:"POST",headers:{"content-type":"application/json",...(cookie?{cookie:credential(cookie)}:{})},body:JSON.stringify(payload)});
    const success=await query(surface.cookies.aal2),data=await success.json();
    verify(label,"ssr_authenticated_query",success.status===200&&data.ok===true&&Array.isArray(data.evidence)&&data.evidence.length>0);
    verify(label,"evidence_scope",data.evidence.every((e:any)=>surface.evidenceIds.includes(e.id))&&data.assistantMessage.evidenceEventIds.every((id:string)=>surface.evidenceIds.includes(id)));
    const anonymous=await query(null);verify(label,"anonymous_query_denied",anonymous.status===401);
    const aal1=await query(surface.cookies.aal1),denied=await aal1.json();
    verify(label,"mfa_query_no_evidence",[401,403,404,503].includes(aal1.status)&&denied.ok===false&&!denied.evidence);
    const foreign=await query(surface.cookies.aal2,{...body,cameraId:surface.foreignCameraId});verify(label,"foreign_camera_denied",foreign.status===400);
    const refresh=await request(origin+(surface.dashboardPath??"/dashboard"),{headers:{cookie:credential(surface.cookies.refresh)}});
    verify(label,"real_ssr_refresh",refresh.status===200&&Boolean(refresh.headers.get("set-cookie")));
    for(const [kind,id,cookie] of [["ready",surface.assetId,surface.cookies.aal2],["expired",surface.expiredAssetId,surface.cookies.aal2],["foreign",surface.foreignAssetId,surface.cookies.aal2],["aal1",surface.assetId,surface.cookies.aal1]] as const) {
      const response=await request(origin+"/api/storage-assets/"+id,{headers:{cookie:credential(cookie)}});
      if(kind!=="ready")verify(label,"storage_"+kind+"_denied",response.status===404);
      else {
        verify(label,"storage_private_signed_redirect",response.status===307&&/private.*no-store/.test(response.headers.get("cache-control")??""));
        const signed=new URL(response.headers.get("location")??"");verify(label,"storage_test_origin",signed.origin===db&&signed.pathname.startsWith("/storage/v1/object/sign/"));
        const image=await request(signed.toString());verify(label,"real_synthetic_storage_image",image.status===200&&(image.headers.get("content-type")??"").startsWith("image/"));
      }
    }
  }
  return {syntheticOnly:true,targetPolicy:"local-only; operator must verify backend binding",paidProviderPolicy:"disabled required; cost not measured by runner",checks};
}
