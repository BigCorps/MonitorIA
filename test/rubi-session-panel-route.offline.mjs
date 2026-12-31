/** Execute the actual server modules in an isolated directory, without a
 * Next.js server, network, credentials, real R2 or database. Only existing
 * authentication, DB transport and playback/storage boundaries are stubs. */
import {test,after} from "node:test";
import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {stripTypeScriptTypes} from "node:module";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
const dir=mkdtempSync(join(tmpdir(),"rubi-session-route-"));
after(()=>rmSync(dir,{recursive:true,force:true}));
function translate(path,out,aliases={}){
 let code=stripTypeScriptTypes(readFileSync(new URL("../"+path,import.meta.url),"utf8"),{mode:"strip"});
 code=code.replace(/^import\s+["']server-only["'];\s*/m,"");
 for(const [from,to] of Object.entries(aliases)){
  assert.ok(code.includes('"'+from+'"'),from);
  code=code.replaceAll('"'+from+'"','"'+to+'"');
 }
 writeFileSync(join(dir,out),code);
}
translate("src/pdv-legal/rubi-session-association.ts","rubi-session-association.mjs");
translate("src/pdv-legal/rubi-panel-association.ts","rubi-panel-association.mjs");
translate("src/lib/operational-session-data.ts","session-data.mjs",{"@/src/lib/supabase/server":"./ports.mjs"});
translate("src/pdv-legal/rubi-visit-r2-contract.ts","r2-contract.mjs");
translate("src/pdv-legal/rubi-period-review.ts","period.mjs",{"./rubi-visit-r2-contract":"./r2-contract.mjs"});
translate("src/pdv-legal/rubi-panel-service.ts","service.mjs",{
 "./rubi-period-review":"./period.mjs","./rubi-period-review-service":"./ports.mjs",
 "@/src/lib/operational-session-data":"./session-data.mjs",
 "./rubi-session-association":"./rubi-session-association.mjs",
 "./rubi-panel-association":"./rubi-panel-association.mjs",
 "@/src/lib/auth":"./ports.mjs","@/src/lib/dashboard-data":"./ports.mjs",
 "@/src/lib/pdv-module-sales-data":"./ports.mjs","@/src/pdv/local-monitoring-sale":"./ports.mjs",
 "./rubi-panel-config":"./ports.mjs","./rubi-visit-r2-catalog-store":"./ports.mjs",
 "./rubi-visit-live-scope":"./ports.mjs","./rubi-visit-catalog-service":"./ports.mjs","./rubi-visit-r2":"./ports.mjs"
});
writeFileSync(join(dir,"ports.mjs"),`
const state=()=>globalThis.__sessionOffline;
export const periodReviewEnabled=()=>!!state().period;
export const getRubiPeriodReviewAnchor=async(c,id)=>state().period?.id===id?state().period:null;
export const withPeriodReviewAssociation=async(c,a,signal,run)=>{
 const s=state();
 if(!s.part||a.revision!==s.part.revision)return null;
 return run({revision:s.partRef,association:{slot:{},authorityRevision:s.authRevision,untilMs:Date.now()+15000}},async()=>s.authorized);
};
export const getAuthenticatedUser=async()=>state().principal?{id:state().principal}:null;
export const getCurrentOrganization=async()=>({id:state().org});
export const rubiLivePrincipal=org=>async(principal)=>state().authorized&&org===state().org&&principal===state().principal?Date.now()+9000:null;
export const rubiPanelConfig=()=>state().cfg;
export const loadRecentModuleSales=async()=>{throw Error("fiscal path must not be used by session");};
export const localMonitoringSale=()=>{throw Error("no fake sale");};
export const openRubiAssociationStore=()=>({store:{read:async key=>{
 const st=state();st.keys.push(key);return key===st.key&&st.wire?{etag:'"etag"',body:st.wire}:null;
}},close(){}});
export const rubiPanelUnavailable=()=>new Response(null,{status:404});
export const withRubiPanelPlayback=async(c,kind,preview,revision,until,fresh,signal,run)=>{
 if((state().period?(kind!=="approximate_window"||preview!==true):(kind!=="verified_visit"||preview!==false))||revision!==state().authRevision||until<=Date.now())return null;
 return run(async(_target,active)=>{
  const s=state();s.authorizations++;
  return s.authorized&&await fresh(active)?{pair:[0,1].map(()=>({expected:{captureStartMs:s.from,captureEndMs:s.to}}))}:null;
 });
};
export const serveRubiVisitPlayback=async(c,target,request,authorize)=>await authorize(target,request.signal)?
 new Response(null,{status:request.method==="HEAD"?200:206}):rubiPanelUnavailable();
export const createClient=async()=>({from(table){
 const st=state();if(!Object.hasOwn(st.tables,table))throw Error("unexpected table");
 const log={table,eq:[],in:[],is:[],gt:[],limit:null,signal:false};
 st.queries.push(log);
 let rows=[...st.tables[table]],selection,aborted=false;
 const q={
  select(v){selection=v;return q},
  eq(k,v){log.eq.push([k,v]);rows=rows.filter(r=>r[k]===v);return q},
  in(k,v){log.in.push([k,v]);rows=rows.filter(r=>v.includes(r[k]));return q},
  is(k,v){log.is.push([k,v]);rows=rows.filter(r=>r[k]===v);return q},
  gt(k,v){log.gt.push([k,v]);rows=rows.filter(r=>r[k]>v);return q},
  order(){return q},
  limit(n){log.limit=n;rows=rows.slice(0,n);return q},
  abortSignal(s){log.signal=true;aborted=s.aborted;return q},
  maybeSingle(){return Promise.resolve({data:rows.length===1?project(rows[0]):null,error:aborted||rows.length>1?{}:null})},
  then(resolve){return Promise.resolve({data:rows.map(project),error:aborted?{}:null}).then(resolve)}
 };
 function project(r){return Object.fromEntries(selection.split(",").map(k=>[k,r[k]]))}
 return q;
}});
`);
const {rubiSessionAnchor,rubiSessionAssociationKey}=await import(pathToFileURL(join(dir,"rubi-session-association.mjs")).href);
const {getOperationalSessionEvidenceSnapshot}=await import(pathToFileURL(join(dir,"session-data.mjs")).href);
const {loadRubiSessionPanel,serveRubiSessionPair}=await import(pathToFileURL(join(dir,"service.mjs")).href);
const h=s=>createHash("sha256").update(s).digest("hex"),uuid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=Date.now(),from=now-400000,to=now-200000,org=uuid(1),site=uuid(2),cam=uuid(3),checkout=uuid(4),profile=uuid(5),sessionId=uuid(6);
const bindings={organizationId:org,siteId:site,cameras:[{profileId:profile},{profileId:uuid(7)}]};
const keys=generateKeyPairSync("ed25519"),sd=h("scope");
const cfg={scopeDigest:sd,preview:true,config:{bindings,scope:[{camera:cam},{camera:checkout}],authorityPublicKeySpki:keys.publicKey.export({format:"der",type:"spki"})}};
const details={id:sessionId,cameraId:cam,siteId:site,sessionType:"visitor_stay"};
const session={id:sessionId,organization_id:org,site_id:site,camera_id:cam,session_type:"visitor_stay",status:"completed",
 started_at:new Date(from).toISOString(),ended_at:new Date(to).toISOString(),chapter_count:2,probable_people_count:1};
const chapters=[0,1].map(i=>({id:uuid(20+i),event_id:uuid(22+i),organization_id:org,session_id:sessionId,chapter_order:i+1,chapter_type:i?"departure":"arrival"}));
const events=[0,1].map(i=>({id:uuid(22+i),organization_id:org,site_id:site,camera_id:cam,profile_id:profile,profile_version:1,
 started_at:new Date(from+i*100000).toISOString(),ended_at:new Date(from+(i+1)*100000).toISOString(),
 primary_event_type:"scene_change",corrected_event_type:null,human_verdict:null,deleted_at:null,expires_at:new Date(now+100000).toISOString()}));
const st=globalThis.__sessionOffline={cfg,org,principal:uuid(8),authorized:true,from,to,wire:null,key:null,queries:[],keys:[],
 tables:{operational_sessions:[session],operational_session_events:chapters,events},authRevision:h("authority"),authorizations:0};
const signal=new AbortController().signal;
const snapshot=await getOperationalSessionEvidenceSnapshot(org,site,cam,profile,sessionId,signal);
assert.ok(snapshot);
const anchor=rubiSessionAnchor(snapshot,bindings,cam);assert.ok(anchor);st.key=rubiSessionAssociationKey(sd,anchor.lookup);
const record={scopeDigest:sd,lookup:anchor.lookup,sessionRevision:anchor.revision,fromMs:from,toMs:to,
 slot:{visitRef:h("visit"),viewVersion:h("view")},authorityRevision:st.authRevision,issuedAtMs:now-100,untilMs:now+30000,subject:"operational_session"};
const body=JSON.stringify(record),signature=sign(null,Buffer.from("rubi-operational-session-association-v1\0"+sd+"\0"+body),keys.privateKey).toString("hex");
const wire=JSON.stringify({body,signature});
const env="MONITORIA_RUBI_SESSION_PANEL_ENABLED";
test("default-off and wrong organization/camera do not read session or bucket",async()=>{
 const n=st.queries.length;
 delete process.env[env];assert.equal(await loadRubiSessionPanel(st.principal,org,details),null);
 process.env[env]="true";assert.equal(await loadRubiSessionPanel(st.principal,uuid(99),details),null);
 assert.equal(await loadRubiSessionPanel(st.principal,org,{...details,cameraId:checkout}),null);
 assert.equal(st.queries.length,n);assert.equal(st.keys.length,0);
});
test("exact scoped RLS metadata query and revoked chapter never produces a snapshot",async()=>{
 const q=st.queries.slice(0,3);assert.equal(q.length,3);assert.ok(q.every(x=>x.signal));
 assert.ok(q.find(x=>x.table==="operational_sessions").eq.some(([k,v])=>k==="camera_id"&&v===cam));
 const event=q.find(x=>x.table==="events");assert.ok(event.eq.some(([k,v])=>k==="profile_id"&&v===profile));
 assert.ok(event.is.some(([k,v])=>k==="deleted_at"&&v===null));assert.equal(event.limit,129);
 const before=st.queries.length;
 assert.equal(await getOperationalSessionEvidenceSnapshot(org,site,checkout,profile,sessionId,signal),null);
 assert.equal(st.queries.length,before+1);assert.equal(st.queries.at(-1).table,"operational_sessions");
 events[0].deleted_at=new Date(now).toISOString();
 assert.equal(await getOperationalSessionEvidenceSnapshot(org,site,cam,profile,sessionId,signal),null);
 events[0].deleted_at=null;
});
test("session pending, verified paired route, revision/authorization/expiry and exact interval",async()=>{
 process.env[env]="true";st.wire=null;
 assert.deepEqual(await loadRubiSessionPanel(st.principal,org,details),{state:"pending"});
 st.wire=wire;
 const p=await loadRubiSessionPanel(st.principal,org,details);assert.equal(p.state,"available");assert.equal(p.kind,"verified_visit");
 assert.deepEqual(Object.keys(p).sort(),["checkoutPath","endMs","generalPath","kind","startMs","state"]);
 const [id,revision,role]=p.generalPath.split("/").slice(-3);const params={sessionId:id,revision,role};
 const request=(method,path=p.generalPath,headers={Range:"bytes=0-3"})=>new Request("https://example.invalid"+path,{method,headers});
 assert.equal((await serveRubiSessionPair(request("GET"),params)).status,206);
 assert.equal((await serveRubiSessionPair(request("HEAD"),{...params,role:"onii"})).status,200);
 assert.equal((await serveRubiSessionPair(request("GET"),{...params,revision:h("bad")})).status,404);
 assert.equal((await serveRubiSessionPair(request("GET",p.generalPath+"?x=1"),params)).status,404);
 assert.equal((await serveRubiSessionPair(request("GET",p.generalPath,{"sec-fetch-site":"cross-site"}),params)).status,404);
 st.from=from-1;assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);st.from=from;
 st.authorized=false;assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);st.authorized=true;
 events[1].corrected_event_type="movement";assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);events[1].corrected_event_type=null;
 st.authRevision=h("revoked");assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);st.authRevision=record.authorityRevision;
 st.wire=null;assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);st.wire=wire;
 st.org=uuid(99);const n=st.queries.length;assert.equal((await serveRubiSessionPair(request("GET"),params)).status,404);
 assert.equal(st.queries.length,n);st.org=org;
});
test("part selector uses both authenticated roles, keeps missing parts visible and rejects a swapped route",async()=>{
 const {periodPart}=await import(pathToFileURL(join(dir,"period.mjs")).href);
 process.env[env]="true";
 Object.assign(st,{org,authorized:true,wire:null,period:{id:sessionId,lookup:h("long"),revision:h("parent"),fromMs:now-720001,toMs:now-1},partRef:h("part-2")});
 st.part=periodPart(st.period,1);st.from=st.part.fromMs;st.to=st.part.toMs;
 const panel=await loadRubiSessionPanel(st.principal,org,details,2);
 assert.equal(panel.state,"available");assert.equal(panel.kind,"approximate_window");
 assert.deepEqual(panel.segment,{number:2,count:3,startMs:st.from,endMs:st.to});
 const missing=await loadRubiSessionPanel(st.principal,org,details,3);
 assert.equal(missing.state,"pending");assert.equal(missing.segment.number,3);
 for(const path of [panel.generalPath,panel.checkoutPath]){
  const [id,revision,role]=path.split("/").slice(-3);
  const get=r=>serveRubiSessionPair(new Request("https://example.invalid"+path),{sessionId:id,revision:r,role});
  assert.equal((await get(revision)).status,206);
  assert.equal((await get("2-"+st.partRef)).status,404);
  assert.equal((await get("1-"+h("stale"))).status,404);
  st.authorized=false;assert.equal((await get(revision)).status,404);st.authorized=true;
 }
});
