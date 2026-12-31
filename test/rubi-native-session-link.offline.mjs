/** Focused tests of the actual #445 session loader + writer gate with synthetic
 * DB/Auth ports. No real backend, secret, route, R2 or publication. */
import {test,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {stripTypeScriptTypes} from "node:module";
const dir=mkdtempSync(join(tmpdir(),"rubi-native-link-"));
after(()=>rmSync(dir,{recursive:true,force:true}));
function translate(path,destination,aliases){
 let code=stripTypeScriptTypes(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{mode:"strip"});
 code=code.replace(/^import\s+["']server-only["'];\s*/m,"");
 for(const [a,b] of Object.entries(aliases))code=code.replaceAll('"'+a+'"','"'+b+'"');
 writeFileSync(join(dir,destination),code);
}
translate("src/lib/operational-session-data.ts","data.mjs",{"@/src/lib/supabase/server":"./ports.mjs"});
translate("src/pdv-legal/rubi-pair-publication-service.ts","service.mjs",Object.fromEntries([
 "./rubi-panel-config","./rubi-pair-pilot","./rubi-visit-authority","./rubi-visit-catalog","./rubi-visit-r2-catalog-store",
 "./rubi-visit-live-scope","./rubi-visit-r2","@/src/lib/auth","@/src/lib/supabase/admin",
 "./rubi-session-association","@/src/lib/pdv-module-sales-data","@/src/pdv/local-monitoring-sale","./rubi-panel-association"
].map(k=>[k,"./ports.mjs"]).concat([["@/src/lib/operational-session-data","./data.mjs"]])));
writeFileSync(join(dir,"ports.mjs"),`
const st=()=>globalThis.__rubiNative;
function client(admin){return {from(table){
 const s=st();
 if(admin&&table!=="event_ingestions"||!admin&&table==="event_ingestions")throw Error("wrong client");
 const log={table,admin,eq:[],in:[],is:[],gt:[],limit:null,signal:false};
 s.logs.push(log);let rows=[...(s.tables[table]??[])],selection,aborted=false;
 const q={select(v){selection=v;return q},eq(k,v){log.eq.push([k,v]);rows=rows.filter(r=>r[k]===v);return q},
 in(k,v){log.in.push([k,v]);rows=rows.filter(r=>v.includes(r[k]));return q},
 is(k,v){log.is.push([k,v]);rows=rows.filter(r=>r[k]===v);return q},
 gt(k,v){log.gt.push([k,v]);rows=rows.filter(r=>r[k]>v);return q},
 order(){return q},limit(n){log.limit=n;rows=rows.slice(0,n);return q},
 abortSignal(signal){log.signal=true;aborted=signal.aborted;return q},
 maybeSingle(){return Promise.resolve({data:rows.length===1?project(rows[0]):null,error:aborted||rows.length>1?{}:null})},
 then(resolve){return Promise.resolve({data:rows.map(project),error:aborted?{}:null}).then(resolve)}};
 function project(r){return Object.fromEntries(selection.split(",").map(k=>[k,r[k]]));}
 return q;
}};}
export const createClient=async()=>client(false);
export const createAdminClient=()=>client(true);
export const getAuthenticatedUser=async()=>st().logged?{id:st().user}:null;
export const rubiLivePrincipal=org=>async id=>st().principal&&org===st().org&&id===st().user?Date.now()+6000:null;
export const rubiLiveCaptureScope=async()=>st().scope?Date.now()+6000:null;
export const rubiPanelConfig=()=>st().cfg;
export const rubiPilotSigner=()=>({});
export const rubiSessionAnchor=snapshot=>{st().anchors.push(snapshot.id);return {lookup:"anchor",revision:"revision"}};
export const readRubiSessionAssociation=()=>null; // an unsigned observation must not publish
const forbidden=()=>{throw Error("not part of the new review lookup");};
export const projectRubiPreview=forbidden,publishRubiPreview=forbidden,rubiPreviewUploadPlan=forbidden;
export const createRubiVisitAuthority=forbidden,createRubiVisitCatalog=forbidden,openRubiCatalogStore=forbidden,
 openRubiAuthorityStore=forbidden,openRubiAssociationStore=forbidden,rubiLiveBinding=forbidden,indexRubiVisitStorage=forbidden,
 loadRecentModuleSales=forbidden,localMonitoringSale=forbidden,rubiFiscalAnchor=forbidden,readRubiAssociation=forbidden,
 promoteRubiAssociation=forbidden,commitRubiSessionAssociation=forbidden;
`);
const {getOperationalSessionForRubiCapture}=await import(pathToFileURL(join(dir,"data.mjs")));
const {handleRubiVerifiedSessionAssociation}=await import(pathToFileURL(join(dir,"service.mjs")));
const uuid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const org=uuid(1),site=uuid(2),cam=uuid(3),caixa=uuid(4),agent=uuid(5),caixaAgent=uuid(6),
 profile=uuid(7),moduleId=uuid(8),zoneId=uuid(9),sessionId=uuid(10),eventId=uuid(11),job=uuid(12),
 nativeEvent=uuid(13),captureSession=uuid(14),chapterId=uuid(15),user=uuid(16);
const now=Date.now(),from=new Date(now-300000).toISOString(),to=new Date(now-100000).toISOString();
const pointer={agentEventId:nativeEvent,captureSessionId:captureSession,profileId:profile,profileVersion:6,startedAt:from,endedAt:to};
const receipt={organization_id:org,camera_id:cam,source_agent_id:agent,agent_event_id:nativeEvent,capture_session_id:captureSession,
 analysis_job_id:job,started_at:from,ended_at:to,status:"completed"};
const event={id:eventId,organization_id:org,site_id:site,camera_id:cam,profile_id:profile,profile_version:6,analysis_job_id:job,
 started_at:from,ended_at:to,primary_event_type:"scene_change",corrected_event_type:null,human_verdict:null,deleted_at:null,
 expires_at:new Date(now+300000).toISOString()};
const chapter={id:chapterId,event_id:eventId,organization_id:org,session_id:sessionId,chapter_order:0,chapter_type:"review"};
const session={id:sessionId,organization_id:org,site_id:site,camera_id:cam,session_type:"visitor_stay",status:"completed",
 started_at:from,ended_at:to,chapter_count:1,probable_people_count:1};
const grant={organizationId:org,moduleId,agentId:caixaAgent,cameraId:caixa,zoneId,branchCode:"a",terminalId:"1"};
const cfg={scopeDigest:"a".repeat(64),preview:true,config:{
 scope:[{camera:cam},{camera:caixa}],bindings:{...grant,siteId:site,cameras:[{agentId:agent,profileId:profile},
  {agentId:caixaAgent,profileId:uuid(17)}]},authorityPublicKeySpki:new Uint8Array(44),
 media:{accountId:"account",bucket:"synthetic",accessKeyId:"a".repeat(20)},
 catalog:{accessKeyId:"b".repeat(20)},authority:{accessKeyId:"c".repeat(20)}}};
const vars=["MONITORIA_RUBI_SESSION_PANEL_ENABLED","MONITORIA_RUBI_VERIFIED_VISIT_PUBLICATION_ENABLED","MONITORIA_RUBI_PAIR_PUBLICATION_ENABLED"];
function reset(){
 for(const key of vars)process.env[key]="true";
 process.env.MONITORIA_RUBI_PAIR_PUBLICATION_PROFILE=JSON.stringify({authorityPrivateKeyPkcs8Hex:"artificial",
 catalogWriter:{accountId:"account",bucket:"synthetic",accessKeyId:"d".repeat(20),secretAccessKey:"d".repeat(40)},
 authorityWriter:{accountId:"account",bucket:"synthetic",accessKeyId:"e".repeat(20),secretAccessKey:"e".repeat(40)}});
 return globalThis.__rubiNative={cfg,org,user,logged:true,principal:true,scope:true,anchors:[],logs:[],
 tables:{event_ingestions:[{...receipt}],operational_sessions:[{...session}],
 operational_session_events:[{...chapter}],events:[{...event}]}};
}
after(()=>{for(const key of [...vars,"MONITORIA_RUBI_PAIR_PUBLICATION_PROFILE"])delete process.env[key];});
const signal=()=>new AbortController().signal;
const lookup=(p,rows,active=signal())=>getOperationalSessionForRubiCapture(org,site,cam,agent,profile,p,async()=>rows,active);
const handoff=(p=pointer,sid=sessionId)=>handleRubiVerifiedSessionAssociation(grant,
 {sessionId:sid,capture:p,decisionWire:"",associationWire:"",previousAssociationRevision:null},signal());
test("exact capture tuple resolves an existing dashboard session; no sale or time-only match",async()=>{
 const s=reset();
 const found=await lookup(pointer,[receipt]);
 assert.equal(found?.id,sessionId);
 assert.notEqual(found.id,captureSession);
 assert.ok(s.logs.every(q=>q.signal&&!q.admin));
 assert.ok(s.logs.some(q=>q.table==="events"&&q.eq.some(([k,v])=>k==="analysis_job_id"&&v===job)));
 assert.equal(s.logs.find(q=>q.table==="operational_session_events").limit,2);
});
test("receipt missing, duplicated, foreign, changed clock or wrong capture ID cannot link",async()=>{
 const s=reset();
 for(const rows of [null,[],[receipt,receipt],[{...receipt,camera_id:caixa}],
   [{...receipt,capture_session_id:uuid(50)}],[{...receipt,ended_at:from}]])
   assert.equal(await lookup(pointer,rows),null);
 assert.equal(s.logs.length,0);
 let called=0;
 assert.equal(await getOperationalSessionForRubiCapture(org,site,cam,agent,profile,
  {...pointer,profileId:uuid(50)},async()=>{called++;return [receipt]},signal()),null);
 assert.equal(called,0);
});
test("ambiguous chapter, expired event, wrong site and changed profile fail closed",async()=>{
 const s=reset();
 s.tables.operational_session_events.push({...chapter,id:uuid(55),session_id:uuid(56)});
 assert.equal(await lookup(pointer,[receipt]),null);
 s.tables.operational_session_events.pop();
 s.tables.events[0].expires_at=from;
 assert.equal(await lookup(pointer,[receipt]),null);
 s.tables.events[0].expires_at=event.expires_at;s.tables.events[0].site_id=uuid(66);
 assert.equal(await lookup(pointer,[receipt]),null);
 s.tables.events[0].site_id=site;s.tables.events[0].profile_version=7;
 assert.equal(await lookup(pointer,[receipt]),null);
});
test("real writer gate: no service-role receipt query with flags off, revocation or unavailable binding",async()=>{
 let s=reset();delete process.env[vars[0]];assert.equal(await handoff(),null);assert.equal(s.logs.length,0);
 s=reset();s.principal=false;assert.equal(await handoff(),null);assert.equal(s.logs.length,0);
 s=reset();s.scope=false;assert.equal(await handoff(),null);assert.equal(s.logs.length,0);
});
test("real writer gate scopes the one private receipt and does not treat unsigned metadata as an approval",async()=>{
 const s=reset();
 assert.equal(await handoff(),null);
 const a=s.logs.filter(q=>q.admin);
 assert.equal(a.length,1);assert.equal(a[0].table,"event_ingestions");assert.equal(a[0].limit,2);
 assert.deepEqual(a[0].eq,[["organization_id",org],["camera_id",cam],["source_agent_id",agent],
 ["agent_event_id",nativeEvent],["capture_session_id",captureSession],["status","completed"]]);
 assert.equal(s.anchors[0],sessionId);
 s.anchors.length=0;
 assert.equal(await handoff(pointer,captureSession),null);
 assert.equal(s.anchors.length,0);
});
