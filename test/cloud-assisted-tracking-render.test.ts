import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { isValidElement, type ReactNode } from 'react';
const require = createRequire(import.meta.url);
const compiled = ts.transpileModule(readFileSync('app/dashboard/first-run-setup.tsx','utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
const Tracking = () => null;
/** Execute the actual async SSR component with controlled auth/data dependencies.
 * Unlike the old source regex checks, this exercises context/commercial/reload branches. */
async function render(phase: string, active: boolean, enabled=true, readFails=false) {
 const calls: string[]=[];
 function query(table: string) {
  const q:any={}; for(const method of ['select','eq','neq','limit','in','order'])q[method]=(...args:unknown[])=>{calls.push(table+':'+method+':'+args.join(','));return q;};
  q.maybeSingle=async()=>({data:table==='cloud_assisted_requests'&&active&&!readFails?{id:'request'}:null,error:readFails?{message:'unavailable'}:null});return q;
 }
 const organization={id:'org',role:'owner'};
 const deps:Record<string,any>={
  '@/src/lib/auth':{requireAuthenticatedUser:async()=>({id:'user'})},
  '@/src/lib/dashboard-data':{getCurrentOrganization:async()=>organization},
  '@/src/lib/camera-profile-data':{getCameraProfileWorkspace:async()=>({})},
  '@/src/lib/supabase/admin':{createAdminClient:()=>({from:(table:string)=>{assert.notEqual(table,'cloud_assisted_requests','SSR tracking must use session RLS');return query(table);}})},
  '@/src/lib/supabase/server':{createClient:async()=>({from:query})},
  './first-run-status':{getFirstRunStatusAction:async()=>({phase,firstCameraId:phase==='context'?'camera':null})},
  './onboarding-dual-route/dual-route-chooser':{DualRouteChooser:Tracking},
  '@/src/onboarding/dual-route/flag':{isOnboardingDualRouteEnabled:()=>enabled},
  '@/src/cloud-assisted/activation':{isCloudAssistedBackendActive:()=>enabled},
  '@/src/lib/app-config':{appConfig:{whatsappNumber:'5511000000000'}},
 };
 const mod={exports:{} as any};
 const load=(name:string)=>name==='react/jsx-runtime'?require(name):deps[name]??(name.endsWith('.css')?{__esModule:true,default:{}}:new Proxy({},{get:()=>()=>null}));
 new Function('require','module','exports',compiled)(load,mod,mod.exports);
 const tree=await mod.exports.FirstRunSetup({organizationName:'Synthetic',userEmail:'test@example.org',site:{id:'site',name:'Original'},cameras:[],agentPaired:true,defaultCameraCount:1,message:null});
 function find(node:ReactNode):any {
  if(Array.isArray(node))return node.map(find).find(Boolean) ?? null;
  if(!isValidElement<{children?:ReactNode}>(node))return null;
  return node.type===Tracking?node:find(node.props.children);
 }
 return {tracking:find(tree),calls};
}
for(const phase of ['connect','discover','context','commercial'])test('SSR cloud tracking survives '+phase+' and a fresh page load',async()=>{
 for(let reload=0;reload<2;reload++){
  const {tracking,calls}=await render(phase,true);
  assert.ok(tracking);assert.equal(tracking.props.initialRoute,'cloud_assisted');assert.equal(tracking.props.siteId,'site');assert.equal(tracking.props.backendEnabled,true);
  assert.ok(calls.includes('cloud_assisted_requests:eq:organization_id,org'));assert.ok(calls.includes('cloud_assisted_requests:eq:site_id,site'));
 }
});
test('local context/commercial and OFF do not gain a cloud panel',async()=>{
 for(const phase of ['discover','context','commercial']){
  assert.equal((await render(phase,false)).tracking,null);
  assert.equal((await render(phase,true,false)).tracking,null);
 }
});
test('SSR lookup failure never claims an active request or bypasses session RLS',async()=>{
 assert.equal((await render('context',true,true,true)).tracking,null);
});

test('ready timeline permits trial choice only with a fresh successful status read',async()=>{
 const source=ts.transpileModule(readFileSync('app/dashboard/onboarding-dual-route/cloud-status-timeline.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 const {resolveCloudTimeline}=await import('../src/onboarding/dual-route/timeline');
 const {cloudStateCopy}=await import('../src/onboarding/dual-route/copy');
 const mod={exports:{} as any};
 const deps:Record<string,any>={
  '@/src/onboarding/dual-route/timeline':{resolveCloudTimeline},
  '@/src/onboarding/dual-route/copy':{cloudStateCopy},
  './dual-route.module.css':{__esModule:true,default:{}},
  'next/link':{__esModule:true,default:()=>null},
 };
 new Function('require','module','exports',source)((name:string)=>deps[name]??require(name),mod,mod.exports);
 function hasChoice(node:any):boolean {return Array.isArray(node)?node.some(hasChoice):isValidElement<{href?:string;children?:ReactNode}>(node)&&(node.props.href==='/dashboard/commercial-choice'||hasChoice(node.props.children));}
 const snapshot={contractVersion:'onboarding-dual-route.v1',state:'ready',updatedAt:'2026-11-15T10:00:00Z',camerasWithImage:1};
 assert.equal(hasChoice(mod.exports.CloudStatusTimeline({snapshot,diagnosisDone:true,statusFresh:true})),true);
 assert.equal(hasChoice(mod.exports.CloudStatusTimeline({snapshot,diagnosisDone:true,statusFresh:false})),false);
 assert.equal(hasChoice(mod.exports.CloudStatusTimeline({snapshot:{...snapshot,state:'connecting'},diagnosisDone:true,statusFresh:true})),false);
});
