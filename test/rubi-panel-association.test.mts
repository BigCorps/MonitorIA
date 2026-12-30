import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {rubiFiscalAnchor,readRubiAssociation,rubiAssociationKey} from "../src/pdv-legal/rubi-panel-association.ts";
import {authorityScopeDigest,createRubiVisitAuthority,type RubiBindings} from "../src/pdv-legal/rubi-visit-authority.ts";
import {createRubiVisitCatalog,type CatalogStore} from "../src/pdv-legal/rubi-visit-catalog.ts";
import type {ExpectedVisit} from "../src/pdv-legal/rubi-visit-r2-contract.ts";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales.ts";
const h=(s:string)=>createHash("sha256").update(s).digest("hex");
const uuid=(n:number)=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const now=1800000000000,s=new AbortController().signal;
const scope=[{organization:uuid(1),unit:"unit",establishment:"site",installation:"a",camera:uuid(2),scope:h("scope-a"),repository:"repo"},
 {organization:uuid(1),unit:"unit",establishment:"site",installation:"b",camera:uuid(3),scope:h("scope-b"),repository:"repo"}];
const bindings:RubiBindings={organizationId:uuid(1),siteId:uuid(4),moduleId:uuid(5),branchCode:"unit",terminalId:"1",zoneId:uuid(6),zonePolygonHash:h("polygon"),
 cameras:[{agentId:uuid(7),profileId:uuid(8),planCode:"standard"},{agentId:uuid(9),profileId:uuid(10),planCode:"intensive"}]};
const saleId="0123456789abcdef01234567",sale:PdvMonitoringSale={key:"onii:"+uuid(5)+":"+saleId,localReceipt:{provider:"onii",moduleId:uuid(5),saleId},
 cameraId:uuid(3),cameraName:"Caixa",zoneId:uuid(6),branchCode:"unit",terminalId:"1",receivedAt:new Date(now-3000).toISOString(),
 openedAt:null,registeredUnits:3,cancelledUnits:0,totalAmount:10,hasItemCancellation:false,hasPaymentRecord:true,isReversed:false};
const anchor=(v:PdvMonitoringSale)=>rubiFiscalAnchor(uuid(1),v,bindings,uuid(3));
const fiscal=anchor(sale)!,slot={visitRef:h("a distinct visit"),viewVersion:h("review version")};
const sd=authorityScopeDigest(scope,bindings),keys=generateKeyPairSync("ed25519"),pub=keys.publicKey.export({format:"der",type:"spki"});
const assoc={scopeDigest:sd,lookup:fiscal.lookup,fiscalRevision:fiscal.revision,atMs:fiscal.atMs,slot,kind:"approximate_window",
 authorityRevision:h("decision"),issuedAtMs:now-1000,untilMs:now+10000};
function wire(body:unknown,domain="rubi-panel-association-v1\0",key=keys.privateKey){
 const b=JSON.stringify(body);return JSON.stringify({body:b,signature:sign(null,Buffer.from(domain+sd+"\0"+b),key).toString("hex")});
}
test("current native Onii sale binds the revision, never becomes a visit id",()=>{
 assert.ok(fiscal);assert.notEqual(fiscal.lookup,slot.visitRef);
 assert.equal(anchor({...sale,registeredUnits:5})?.lookup,fiscal.lookup);
 assert.notEqual(anchor({...sale,registeredUnits:5})?.revision,fiscal.revision);
 assert.notEqual(anchor({...sale,receivedAt:new Date(now-4000).toISOString()})?.revision,fiscal.revision);
 for(const bad of [{...sale,cameraId:uuid(2)},{...sale,zoneId:uuid(8)},{...sale,terminalId:"2"},
  {...sale,localReceipt:undefined},{...sale,key:"onii:"+uuid(7)+":"+saleId}])assert.equal(anchor(bad),null);
 assert.equal(rubiFiscalAnchor(uuid(99),sale,bindings,uuid(3)),null);
});
test("signed mapping is exact, scoped, expires and cannot attach a raw object key",()=>{
 const v=readRubiAssociation(wire(assoc),sd,fiscal.lookup,pub,now);
 assert.equal(v?.association.kind,"approximate_window");
 assert.deepEqual(v?.association.slot,slot);
 assert.match(rubiAssociationKey(sd,fiscal.lookup),/^visitas\/associacoes\/v1\/[a-f0-9]{64}\.json$/);
 const foreign=generateKeyPairSync("ed25519").privateKey;
 for(const bad of [wire(assoc,undefined,foreign),wire({...assoc,scopeDigest:h("foreign")}),wire({...assoc,lookup:h("foreign")}),
  wire({...assoc,untilMs:now}),wire({...assoc,kind:"unknown"}),wire({...assoc,objectKey:"not allowed"}),
  wire({...assoc,slot:{...slot,object:"raw"}}),wire(assoc).replace("approximate_window","verified_visit")]){
  assert.equal(readRubiAssociation(bad,sd,fiscal.lookup,pub,now),null);
 }
 assert.equal(readRubiAssociation(wire(assoc),sd,h("different sale"),pub,now),null);
});
test("explicit approximate reader remains disjoint from verified, opt-in, revocable",async()=>{
 const map=new Map<string,{etag:string;body:string}>();
 const store:CatalogStore={async read(k){return map.get(k)??null;},async cas(k,p,b){
  if((map.get(k)?.etag??null)!==p)return false;map.set(k,{etag:'"'+h(b)+'"',body:b});return true;
 }};
 const expected=scope.map((v,i)=>({object:{...v,visit:slot.visitRef,object:"clip-"+i,generation:"gen-"+i,etag:"etag-"+i},
 sha256:h("clip"),byteSize:4,captureStartMs:now-5000,captureEndMs:now-3000,expiresMs:now+60000})) as [ExpectedVisit,ExpectedVisit];
 const a=createRubiVisitAuthority({enabled:true,scope,bindings,publicKeySpki:pub},store,async()=>now+5000,async()=>now+5000,()=>now)!;
 const draft={v:1,scopeDigest:sd,slot,issuedAtMs:now-1000,previousRevision:null,state:"active",kind:"approximate_window",validUntilMs:now+10000,expected,civil:null};
 const active=await a.acceptSignedDecision(slot,wire(draft,"rubi-independent-authority-v1\0"),s);assert.ok(active);
 const c=createRubiVisitCatalog({enabled:true,scope,sealKey:Buffer.alloc(32,1)},store,async()=>[h("clip")],()=>now)!;
 assert.equal((await c.publish(slot,a.publication,s))?.state,"published");
 const t={...slot,principal:uuid(11),role:"ordinary" as const};
 assert.equal(await c.authorizePlayback(a.reading)(t,s),null);
 assert.equal(await c.authorizeApproximatePlayback(a.readingApproximate,false)(t,s),null);
 assert.ok(await c.authorizeApproximatePlayback(a.readingApproximate,true)(t,s));
 assert.equal(await c.authorizeApproximatePlayback(a.readingApproximate,true)({...t,viewVersion:h("wrong")},s),null);
 const r=await a.acceptSignedDecision(slot,wire({v:1,scopeDigest:sd,slot,issuedAtMs:now,previousRevision:active!.revision,state:"revoked"},"rubi-independent-authority-v1\0"),s);
 assert.ok(r);assert.equal(await c.authorizeApproximatePlayback(a.readingApproximate,true)(t,s),null);
});
