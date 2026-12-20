import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFileSync} from "node:fs";
// Canonical functions come from the production catalog snapshot and migration, not a stub
// returning true. The schema is deliberately minimal; native concurrent test
// required in addition to this PGlite behavioral proof.
const fixture=(file:string)=>readFileSync(new URL("./"+file,import.meta.url),"utf8");
const migration=(file:string)=>readFileSync(new URL("../../supabase/migrations/"+file,import.meta.url),"utf8");
const pilotMigration=()=>readFileSync(new URL("../../supabase/migrations/20261220183338_phase2d_shadow_single_sale_pilot.sql",import.meta.url),"utf8");
function canonical(file:string,name:string){
 const src=migration(file),pattern=new RegExp("create(?: or replace)? function "+name.replaceAll(".","\\.")+"\\([\\s\\S]*?\\$\\$[\\s\\S]*?\\$\\$;","i");
 const result=src.match(pattern);assert.ok(result,"missing canonical function "+name);return result[0];
}
const canonicalDefinitions=()=>
 canonical("20261002003111_monitoria_vip_gate5_entitlement_foundation.sql","private.vip_contract_is_current")+"\n"+
 fixture("phase2d-shadow-canonical-functions.sql");
const q=(s:string)=>"'"+s.replaceAll("'","''")+"'";
const json=(v:unknown)=>q(JSON.stringify(v))+"::jsonb";
const id=()=>randomUUID();
const poly=[{x:0.1,y:0.1},{x:0.8,y:0.1},{x:0.8,y:0.8},{x:0.1,y:0.8}];
const sha="a".repeat(64),worker="b".repeat(64);
const gallery={version:1,videoSha256:sha,frames:["start","middle","end"].map((role,i)=>({role,offsetMs:i*2000,sha256:String(i+1).repeat(64),byteSize:2048}))};
function seed(){
 const o=id(),ca=id(),ag=id(),site=id(),mod=id(),anchorP=id(),activeP=id(),analysisP=id(),anchor=id(),active=id(),analysis=id(),clip=id(),price=id(),job=id();
 const receipt={source:"syndata",saleId:"synthetic",terminalId:"1",branchCode:"1",hasPaymentRecord:true,isReversed:false};
 const sql=`
 INSERT INTO cameras VALUES(${q(ca)},${q(o)},${q(site)},'paired','rtsp','intensive');
 INSERT INTO agents VALUES(${q(ag)},${q(o)},${q(site)},'online');
 INSERT INTO agent_cameras VALUES(${q(ag)},${q(ca)},true);
 INSERT INTO camera_profiles VALUES(${q(anchorP)},${q(o)},${q(ca)},false),(${q(activeP)},${q(o)},${q(ca)},true),(${q(analysisP)},${q(o)},${q(ca)},false);
 INSERT INTO camera_zones VALUES(${q(anchor)},${q(o)},${q(anchorP)},'checkout','service',${json(poly)}),(${q(active)},${q(o)},${q(activeP)},'checkout','service',${json(poly)}),(${q(analysis)},${q(o)},${q(analysisP)},'checkout','service',${json(poly)});
 INSERT INTO agent_pdv_modules VALUES(${q(mod)},${q(ag)},${q(o)},${q(site)},'syndata','1',now()-interval '6 hours',now()-interval '6 hours',1,true,false);
 INSERT INTO agent_pdv_terminals VALUES(${q(mod)},'1',${q(ca)},${q(anchor)});
 INSERT INTO agent_pdv_receipts VALUES(${q(mod)},'synthetic','1',1,${json(receipt)},now()-interval '4 hours');
 INSERT INTO pdv_temporal_gates VALUES(${q(o)},true);
 INSERT INTO billing_accounts VALUES(${q(o)},true);
 INSERT INTO camera_subscriptions VALUES(${q(ca)},${q(o)},'intensive',${q(price)},'active',now()-interval '8 hours',now()+interval '1 day',NULL);
 INSERT INTO camera_plan_catalog VALUES('intensive',7,8,1,4,50,true,60,7);
 INSERT INTO pdv_sale_clips VALUES(${q(clip)},${q(o)},${q(ca)},${q(ag)},${q(anchor)},${q(analysis)},${q(mod)},NULL,'1','1','synthetic',0,1,now()-interval '4 hours 1 minute',now()-interval '4 hours',now()+interval '1 day',12000,${q(sha)},60,${json(gallery)},'ready','analyzed',true,now()-interval '3 hours 50 minutes',now()-interval '3 hours 55 minutes',NULL,NULL);
 INSERT INTO storage.buckets VALUES('pdv-sale-clips',false);
 INSERT INTO storage.objects VALUES('pdv-sale-clips',${q(o+"/"+ca+"/"+clip+".mp4")},'synthetic-v1',now()-interval '4 hours',${json({size:12000,mimetype:"video/mp4",eTag:'"'+ "d".repeat(32)+'"'})});
 `;
 return {sql,o,ca,ag,site,mod,anchorP,activeP,analysisP,anchor,active,analysis,clip,job,receipt};
}
export {canonicalDefinitions,seed,fixture,pilotMigration,worker,gallery,sha,q,json,id,poly};

