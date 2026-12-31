/** Offline exercise of the actual transpiled panel service. Mock only the
 * Next/Auth/DB and storage/composition boundaries, not the signed mapping. */
import {test} from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,createHash,sign} from "node:crypto";
import {rubiFiscalAnchor} from "../src/pdv-legal/rubi-panel-association.mjs";
import {loadRubiPanelPair,serveRubiPanelPair} from "../src/pdv-legal/rubi-panel-service.mjs";
const h=s=>createHash("sha256").update(s).digest("hex"),uuid=n=>"00000000-0000-0000-0000-"+String(n).padStart(12,"0");
const keys=generateKeyPairSync("ed25519"),sd=h("scope"),now=Date.now();
const bindings={organizationId:uuid(1),siteId:uuid(4),moduleId:uuid(5),branchCode:"unit",terminalId:"1",zoneId:uuid(6)};
const saleId="0123456789abcdef01234567",sale={key:"onii:"+uuid(5)+":"+saleId,localReceipt:{provider:"onii",moduleId:uuid(5),saleId},
 cameraId:uuid(3),zoneId:uuid(6),branchCode:"unit",terminalId:"1",receivedAt:new Date(now-3000).toISOString(),openedAt:null,
 registeredUnits:3,cancelledUnits:0,totalAmount:10,hasItemCancellation:false,hasPaymentRecord:true,isReversed:false};
const a=rubiFiscalAnchor(uuid(1),sale,bindings,uuid(3));
const association={scopeDigest:sd,lookup:a.lookup,fiscalRevision:a.revision,atMs:a.atMs,slot:{visitRef:h("visit"),viewVersion:h("view")},
 kind:"approximate_window",authorityRevision:h("authority"),issuedAtMs:now-1000,untilMs:now+120000};
const sig=o=>{const body=JSON.stringify(o);return JSON.stringify({body,signature:sign(null,Buffer.from("rubi-panel-association-v1\0"+sd+"\0"+body),keys.privateKey).toString("hex")});};
const cfg={scopeDigest:sd,preview:true,config:{bindings,scope:[{camera:uuid(2)},{camera:uuid(3)}],authorityPublicKeySpki:keys.publicKey.export({format:"der",type:"spki"})}};
const st=globalThis.__rubiOffline={cfg,org:uuid(1),principal:uuid(12),wire:sig(association),sale,reads:0,db:0,authorizations:0};
test("native page projection and GET/HEAD route fail closed under disabled/tenant/revision/changed sale",async()=>{
 st.cfg=null;assert.equal(await loadRubiPanelPair(st.principal,st.org,sale),null);assert.equal(st.reads,0);
 st.cfg=cfg;assert.equal(await loadRubiPanelPair(st.principal,uuid(99),sale),null);assert.equal(st.reads,0);
 cfg.preview=false;assert.equal(await loadRubiPanelPair(st.principal,st.org,sale),null);cfg.preview=true;
 const p=await loadRubiPanelPair(st.principal,st.org,sale);assert.equal(p.kind,"approximate_window");
 assert.deepEqual(Object.keys(p).sort(),["checkoutPath","endMs","generalPath","kind","startMs"]);
 const [lookup,revision,role]=p.generalPath.split("/").slice(-3),params={lookup,revision,role};
 const request=method=>new Request("https://example.invalid"+p.generalPath,{method,headers:{Range:"bytes=0-3"}});
 assert.equal((await serveRubiPanelPair(request("GET"),params)).status,206);
 assert.equal((await serveRubiPanelPair(request("HEAD"),params)).status,200);
 st.org=uuid(99);const before=st.reads;assert.equal((await serveRubiPanelPair(request("GET"),params)).status,404);assert.equal(st.reads,before);
 st.org=uuid(1);assert.equal((await serveRubiPanelPair(request("GET"),{...params,revision:h("wrong")})).status,404);
 st.sale={...sale,registeredUnits:4};assert.equal((await serveRubiPanelPair(request("GET"),params)).status,404);
 st.sale=sale;st.wire=sig({...association,untilMs:now});assert.equal((await serveRubiPanelPair(request("GET"),params)).status,404);
});

test("scoped profiles use a unique signed module revision and never reuse pilot preview permissions",async()=>{
 const {rubiPanelConfig}=await import("../src/pdv-legal/rubi-panel-config.mjs");
 const storage=i=>({accountId:"a".repeat(32),bucket:"private-test",accessKeyId:"id"+String(i).repeat(16),secretAccessKey:"x".repeat(32)});
 const profile={enabled:true,bindings:{...bindings,provider:"syndata",zonePolygonHash:h("zone"),
  cameras:[{agentId:uuid(8),profileId:uuid(9),planCode:"standard"},{agentId:uuid(10),profileId:uuid(11),planCode:"intensive"}]},
  scope:[2,3].map(i=>({organization:uuid(1),unit:"unit",establishment:"site",installation:"agent",camera:uuid(i),scope:h(String(i)),repository:"repo"})),
  media:storage(1),catalog:storage(2),authority:storage(3),sealKeyHex:h("test"),
  authorityPublicKeySpkiHex:keys.publicKey.export({format:"der",type:"spki"}).toString("hex")};
 const set=v=>process.env.MONITORIA_VISIT_PRIVATE_PANEL_PROFILES=JSON.stringify(v);
 delete process.env.MONITORIA_RUBI_PRIVATE_PANEL_PROFILE;
 process.env.MONITORIA_RUBI_PRIVATE_PANEL_ENABLED="true";
 process.env.MONITORIA_RUBI_APPROXIMATE_PREVIEW_ENABLED="true";
 const selector={organizationId:uuid(1),provider:"syndata",moduleId:uuid(5),terminalId:"1"};
 const other={...profile,bindings:{...profile.bindings,moduleId:uuid(12)}};
 set([profile,other]);
 assert.equal(rubiPanelConfig(),null);
 const c=rubiPanelConfig(selector);
 assert.equal(c.preview,false);
 assert.notEqual(rubiPanelConfig({...selector,moduleId:uuid(12)}).scopeDigest,c.scopeDigest);
 assert.equal(rubiPanelConfig({...selector,provider:"onii"}),null);
 const item={...sale,key:"syndata:"+uuid(5)+":42",localRevision:12,localReceipt:{provider:"syndata",moduleId:uuid(5),saleId:"42"}};
 const anchor=rubiFiscalAnchor(st.org,item,c.config.bindings,item.cameraId);
 assert.ok(anchor);
 assert.equal(rubiFiscalAnchor(st.org,sale,c.config.bindings,item.cameraId),null);
 assert.equal(rubiFiscalAnchor(st.org,item,bindings,item.cameraId),null);
 assert.equal(rubiFiscalAnchor(st.org,{...item,localRevision:undefined},c.config.bindings,item.cameraId),null);
 const signed=kind=>{
  const body=JSON.stringify({...association,scopeDigest:c.scopeDigest,lookup:anchor.lookup,fiscalRevision:anchor.revision,kind});
  return JSON.stringify({body,signature:sign(null,Buffer.from("rubi-panel-association-v1\0"+c.scopeDigest+"\0"+body),keys.privateKey).toString("hex")});
 };
 st.cfg="select";st.sale=item;st.wire=signed("approximate_window");
 assert.deepEqual(await loadRubiPanelPair(st.principal,st.org,item),{kind:"unavailable"});
 st.wire=signed("verified_visit");
 const p=await loadRubiPanelPair(st.principal,st.org,item);
 assert.equal(p.kind,"verified_visit");
 const [lookup,revision,role]=p.generalPath.split("/").slice(-3),params={lookup,revision,role};
 assert.equal(lookup,c.scopeDigest+"."+anchor.lookup);
 const req=()=>new Request("https://example.invalid"+p.generalPath,{headers:{Range:"bytes=0-3"}});
 assert.equal((await serveRubiPanelPair(req(),params)).status,206);
 st.sale={...item,localRevision:13};
 assert.equal((await serveRubiPanelPair(req(),params)).status,404);
 st.sale=item;
 set([profile,profile]);
 assert.equal(rubiPanelConfig(selector),null);
 assert.equal((await serveRubiPanelPair(req(),params)).status,404);
 set([other]);
 assert.equal((await serveRubiPanelPair(req(),params)).status,404);
});
