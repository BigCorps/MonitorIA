/** Offline smoke test of actual panel service; no production connections.
 * Transform the exact sources into a private temporary directory and
 * replace external boundary imports with the reviewed offline mocks.
 */
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {stripTypeScriptTypes} from "node:module";
import {spawnSync} from "node:child_process";
const d=mkdtempSync(join(tmpdir(),"rubi-panel-ci-"));
try {
 const root=join(d,"src/pdv-legal")+"/";
 mkdirSync(root,{recursive:true});mkdirSync(join(d,"test"));
 for(const name of ["rubi-panel-association","rubi-panel-service","rubi-panel-config","rubi-visit-authority","rubi-visit-r2-contract"]){
   const input=readFileSync("src/pdv-legal/"+name+".ts","utf8");
   let src=stripTypeScriptTypes(input,{mode:"transform"});
   if(name==="rubi-panel-config"||name==="rubi-visit-authority"){
     src=src.replace(/^import ["']server-only["'];\s*/m,"")
       .replace('"./rubi-visit-authority"','"./rubi-visit-authority.mjs"')
       .replace('"./rubi-visit-r2-contract"','"./rubi-visit-r2-contract.mjs"');
   }
   if(name==="rubi-panel-service"){
     src=src.replace(/^import ["']server-only["'];\s*/m,"");
     // Session-enabled builds have a second entry point. Keep its real
     // association checks and fail the test on any extra session DB lookup.
     if(src.includes('"./rubi-session-association"')){
       const session=readFileSync("src/pdv-legal/rubi-session-association.ts","utf8");
       writeFileSync(root+"rubi-session-association.mjs",stripTypeScriptTypes(session,{mode:"transform"}));
       src=src.replace('"./rubi-session-association"','"./rubi-session-association.mjs"')
         .replace('"@/src/lib/operational-session-data"','"./offline-boundaries.mjs"');
     }
     for(const p of ["@/src/lib/auth","@/src/lib/dashboard-data","@/src/lib/pdv-module-sales-data","@/src/pdv/local-monitoring-sale",
       "./rubi-panel-config","./rubi-visit-r2-catalog-store","./rubi-visit-live-scope","./rubi-visit-catalog-service","./rubi-visit-r2"]){
       if(!src.includes('"'+p+'"')) throw Error("Missing mock boundary "+p);
       src=src.replace('"'+p+'"','"./offline-boundaries.mjs"');
     }
     src=src.replace('"./rubi-panel-association"','"./rubi-panel-association.mjs"');
   }
   writeFileSync(root+name+".mjs",src);
 }
 writeFileSync(root+"offline-boundaries.mjs",`
const state=()=>globalThis.__rubiOffline;
import {rubiPanelConfig as selectProfile} from "./rubi-panel-config.mjs";
export const rubiPanelConfig=selector=>state().cfg==="select"?selectProfile(selector):state().cfg;
export const getAuthenticatedUser=async()=>({id:state().principal});
export const getOperationalSessionEvidenceSnapshot=async()=>{state().db++;throw Error("unexpected session read");};
export const getCurrentOrganization=async()=>({id:state().org});
export const rubiLivePrincipal=org=>async()=>org===state().org?Date.now()+10000:null;
export const loadRecentModuleSales=async()=>{state().db++;return {limited:false,sales:[state().sale]};};
export const localMonitoringSale=s=>s;
export const openRubiAssociationStore=()=>({store:{read:async()=>{state().reads++;return {body:state().wire};}},close(){}});
export const rubiPanelUnavailable=()=>new Response(null,{status:404});
export async function withRubiPanelPlayback(c,kind,preview,revision,until,fresh,signal,run){
 if(kind==="approximate_window"&&!preview)return null;
 return run(async()=>{state().authorizations++;return await fresh(signal)?{pair:[{expected:{captureStartMs:Date.now()-6000,captureEndMs:Date.now()-3000}}]}:null;});
}
export async function serveRubiVisitPlayback(c,t,r,authorize){return await authorize(t,r.signal)?new Response(null,{status:r.method==="HEAD"?200:206}):rubiPanelUnavailable();}
`);
 copyFileSync("test/rubi-panel-route.offline.mjs",join(d,"test/rubi-panel-route.offline.mjs"));
 const r=spawnSync(process.execPath,["--test",join(d,"test/rubi-panel-route.offline.mjs")],
    {encoding:"utf8",timeout:40000,maxBuffer:1024*1024});
 process.stdout.write(r.stdout??"");process.stderr.write(r.stderr??"");
 if(r.error)throw r.error;
 if(r.status!==0)process.exitCode=1;
}finally{rmSync(d,{recursive:true,force:true});}
