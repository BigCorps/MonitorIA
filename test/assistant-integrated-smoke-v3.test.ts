import test from "node:test";
import assert from "node:assert/strict";
import { runIntegratedSmoke, type IntegratedSmokeManifest } from "../src/assistant/integrated-smoke-v3";
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const surface=(label:'standard'|'vip',n:number)=>({label,origin:`http://localhost:${3000+n}/`,organizationId:id(n+900),cameraId:id(n+910),foreignCameraId:id(999),fromDate:'2026-10-09',toDate:'2026-10-10',
  evidenceIds:[id(n+1)],assetId:id(n+20),expiredAssetId:id(n+30),foreignAssetId:id(n+40),
  cookies:{aal2:`COOKIE_${label.toUpperCase()}_AAL2`,aal1:`COOKIE_${label.toUpperCase()}_AAL1`,refresh:`COOKIE_${label.toUpperCase()}_REFRESH`},
  tokens:{aal2:`TOKEN_${label.toUpperCase()}_AAL2`,aal1:`TOKEN_${label.toUpperCase()}_AAL1`,outsider:`TOKEN_${label.toUpperCase()}_OUTSIDER`,revoked:`TOKEN_${label.toUpperCase()}_REVOKED`,expired:`TOKEN_${label.toUpperCase()}_EXPIRED`}});
const manifest:IntegratedSmokeManifest={syntheticOnly:true,supabaseOrigin:'http://localhost:54321/',publishableKeyEnv:'TEST_PUBLISHABLE_KEY',surfaces:[surface('standard',0),surface('vip',1)]};
const env:Record<string,string>={MONITORIA_SMOKE_ISOLATED_APPROVED:'synthetic-local-only',MONITORIA_SMOKE_PAID_PROVIDERS_DISABLED:'true',TEST_PUBLISHABLE_KEY:'test-public'};
for(const s of manifest.surfaces)for(const name of [...Object.values(s.tokens),...Object.values(s.cookies)])env[name]=name.startsWith('COOKIE')?`sb-test=${name}`:name;
test('smoke protocol covers Standard/VIP real-service assertions without publishing credentials',async()=>{
  const fake:typeof fetch=async(input,init)=>{
    const url=new URL(String(input)),h=new Headers(init?.headers);
    const s=manifest.surfaces.find(s=>new URL(s.origin).port===url.port)??manifest.surfaces[0];
    if(url.pathname.includes('/rpc/')) {
      if(h.get('authorization')?.endsWith('_EXPIRED'))return new Response('{}',{status:401});
      const allowed=h.get('authorization')?.endsWith('_AAL2');
      const access=url.pathname.endsWith('/assistant_search_access_v3');
      return new Response(JSON.stringify(access?Boolean(allowed):{}),{status:allowed||access?200:403});
    }
    if(url.pathname==='/dashboard')return new Response('synthetic SSR',{headers:{'set-cookie':'sb-test=opaque; Path=/'}});
    if(url.pathname==='/api/assistant/query') {
      const body=JSON.parse(String(init?.body));
      if(!h.get('cookie'))return Response.json({ok:false},{status:401});
      if(!h.get('cookie')?.endsWith('_AAL2'))return Response.json({ok:false},{status:503});
      if(body.cameraId===s.foreignCameraId)return Response.json({ok:false},{status:400});
      return Response.json({ok:true,evidence:[{id:s.evidenceIds[0]}],assistantMessage:{evidenceEventIds:s.evidenceIds}});
    }
    if(url.pathname.startsWith('/api/storage-assets/'))return h.get('cookie')?.endsWith('_AAL2')&&url.pathname.endsWith(s.assetId)?new Response(null,{status:307,headers:{location:'http://localhost:54321/storage/v1/object/sign/synthetic.png?token=private-url','cache-control':'private, no-store'}}):new Response(null,{status:404});
    return new Response('synthetic PNG',{headers:{'content-type':'image/png'}});
  };
  const report=await runIntegratedSmoke(manifest,env,fake);
  assert.equal(report.checks.length,44);assert.ok(report.checks.every(c=>c.passed));
  assert.doesNotMatch(JSON.stringify(report),/sb-test|private-url|TOKEN_|COOKIE_|localhost/);
});
test('production origins and missing isolation/cost attestation are blocked before HTTP',async()=>{
  let calls=0;const fake:typeof fetch=async()=>{calls++;return Response.json({});};
  await assert.rejects(runIntegratedSmoke({...manifest,supabaseOrigin:'https://xwejfayeackbrilipgrj.supabase.co/'},env,fake),/isolated_local_origin/);
  await assert.rejects(runIntegratedSmoke({...manifest,surfaces:[{...manifest.surfaces[0],origin:'https://monitoria.cam/'},manifest.surfaces[1]]},env,fake),/isolated_local_origin/);
  await assert.rejects(runIntegratedSmoke(manifest,{...env,MONITORIA_SMOKE_PAID_PROVIDERS_DISABLED:'false'},fake),/authorization_required/);
  assert.equal(calls,0);
});
