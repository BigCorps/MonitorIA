import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash,generateKeyPairSync} from "node:crypto";
import {projectRubiPreview,rubiPreviewUploadPlan,rubiPilotSigner,publishRubiPreview} from "../src/pdv-legal/rubi-pair-pilot.ts";
import {authorityScopeDigest,createRubiVisitAuthority,type RubiBindings} from "../src/pdv-legal/rubi-visit-authority.ts";
import {createRubiVisitCatalog,type CatalogStore} from "../src/pdv-legal/rubi-visit-catalog.ts";
import {rubiAssociationKey,readRubiAssociation} from "../src/pdv-legal/rubi-panel-association.ts";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales.ts";
const h=(s:string)=>createHash("sha256").update(s).digest("hex"),uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=1800000000000,at=now-86400000,signal=new AbortController().signal,saleId="0123456789abcdef01234567";
const scope=[{organization:uuid(1),unit:"unit",establishment:"site",installation:"a",camera:uuid(2),scope:h("a"),repository:"repo"},
 {organization:uuid(1),unit:"unit",establishment:"site",installation:"b",camera:uuid(3),scope:h("b"),repository:"repo"}];
const bindings:RubiBindings={organizationId:uuid(1),siteId:uuid(4),moduleId:uuid(5),branchCode:"unit",terminalId:"1",zoneId:uuid(6),zonePolygonHash:h("polygon"),
 cameras:[{agentId:uuid(7),profileId:uuid(8),planCode:"standard"},{agentId:uuid(9),profileId:uuid(10),planCode:"intensive"}]};
const sale:PdvMonitoringSale={key:"onii:"+uuid(5)+":"+saleId,localReceipt:{provider:"onii",moduleId:uuid(5),saleId},cameraId:uuid(3),cameraName:"Caixa",
 zoneId:uuid(6),branchCode:"unit",terminalId:"1",receivedAt:new Date(at).toISOString(),openedAt:null,registeredUnits:3,cancelledUnits:0,
 totalAmount:10,hasItemCancellation:false,hasPaymentRecord:true,isReversed:false};
const w={saleId,start:new Date(at-130000).toISOString(),end:new Date(at+10000).toISOString()};
const clips=[{sha256:h("video a"),byteSize:10000,durationSeconds:140},{sha256:h("video b"),byteSize:10000,durationSeconds:140}];
const complete=clips.map((c,i)=>({...c,etag:"etag-"+i}));
const project=(c=complete,s=sale,window=w)=>projectRubiPreview(uuid(1),s,bindings,scope,window,c,now,true);
const p=project()!,sd=authorityScopeDigest(scope,bindings),keys=generateKeyPairSync("ed25519"),pub=keys.publicKey.export({format:"der",type:"spki"});
function fixture(){
 const map=new Map<string,{etag:string;body:string}>();
 const store:CatalogStore={async read(k){return map.get(k)??null;},async cas(k,prev,b){if((map.get(k)?.etag??null)!==prev)return false;map.set(k,{etag:'"'+h(b)+'"',body:b});return true;}};
 let indexed=0,fail=false,live=true;
 const auth=createRubiVisitAuthority({enabled:true,scope,bindings,publicKeySpki:pub},store,async()=>live?now+5000:null,async()=>live?now+5000:null,()=>now)!;
 const cat=createRubiVisitCatalog({enabled:true,scope,sealKey:Buffer.alloc(32,1)},store,async()=>{indexed++;return fail&&indexed===2?null:[h("index")];},()=>now)!;
 const run=(q=p)=>publishRubiPreview({projection:q,scopeDigest:sd,key:keys.privateKey,publicKeySpki:pub},auth,cat,store,async()=>live,signal,()=>now);
 return {store,auth,cat,run,indexed:()=>indexed,failSecond:()=>{fail=true;},allow:()=>{fail=false;},deny:()=>{live=false;}};
}
test("prepare/upload key identity survives exact publish, no tenant or time substitution",()=>{
 const pre=projectRubiPreview(uuid(1),sale,bindings,scope,w,clips,now,false)!;
 assert.ok(pre&&p);assert.deepEqual(pre.slot,p.slot);
 assert.deepEqual(rubiPreviewUploadPlan(pre),rubiPreviewUploadPlan(p));
 assert.equal(project(complete,{...sale,cameraId:uuid(2)}),null);
 assert.equal(project(complete,sale,{...w,start:new Date(at-129000).toISOString()}),null);
 assert.equal(project([{...complete[0],durationSeconds:129},complete[1]]),null);
 assert.notEqual(project(complete,{...sale,registeredUnits:4})?.slot.visitRef,p.slot.visitRef);
 assert.ok(rubiPilotSigner(keys.privateKey.export({format:"der",type:"pkcs8"}).toString("hex"),pub));
 assert.equal(rubiPilotSigner(generateKeyPairSync("ed25519").privateKey.export({format:"der",type:"pkcs8"}).toString("hex"),pub),null);
});
test("pair receipt and signed fiscal association only after both indexed, replay without rereading media",async()=>{
 const f=fixture();const r=await f.run();assert.ok(r);assert.equal(r.sourceRelease,false);assert.equal(r.kind,"approximate_window");
 const row=await f.store.read(rubiAssociationKey(sd,p.fiscal.lookup),signal);
 assert.equal(readRubiAssociation(row!.body,sd,p.fiscal.lookup,pub,now)?.association.kind,"approximate_window");
 assert.deepEqual(await f.run(),r);assert.equal(f.indexed(),2);
 const t={...p.slot,principal:uuid(11),role:"ordinary" as const};
 assert.ok(await f.cat.authorizeApproximatePlayback(f.auth.readingApproximate,true)(t,signal));
 assert.equal(await f.cat.authorizePlayback(f.auth.reading)(t,signal),null);
 assert.equal(await f.run(project([{...complete[0],sha256:h("another")},complete[1]])!),null);
 f.deny();assert.equal(await f.run(),null);
});
test("partial result never links panel or releases source; exact retry after second object available",async()=>{
 const f=fixture();f.failSecond();assert.equal(await f.run(),null);
 assert.equal(await f.store.read(rubiAssociationKey(sd,p.fiscal.lookup),signal),null);
 f.allow();assert.ok(await f.run());
});
