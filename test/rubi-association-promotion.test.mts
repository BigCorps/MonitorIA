import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign} from "node:crypto";
import {promoteRubiAssociation,readRubiAssociation,rubiAssociationKey} from "../src/pdv-legal/rubi-panel-association.ts";
import type {FiscalAnchor,PanelAssociation} from "../src/pdv-legal/rubi-panel-association.ts";
import type {PublishAuthority,CatalogStore} from "../src/pdv-legal/rubi-visit-catalog.ts";

const h=(s:string)=>s.repeat(64);
const now=1780000010000,at=now-5000,until=now+10000;
const sd=h("a"),fiscal: FiscalAnchor={lookup:h("b"),revision:h("c"),atMs:at};
const key=generateKeyPairSync("ed25519");
const publicKeySpki=key.publicKey.export({format:"der",type:"spki"});
const priorSlot={visitRef:h("d"),viewVersion:h("e")};
const slot={visitRef:h("f"),viewVersion:h("1")};
const revision=h("2"),oldAuth=h("3");
function wire(kind:PanelAssociation["kind"],extra:Partial<PanelAssociation>={}){
 const a:PanelAssociation={scopeDigest:sd,lookup:fiscal.lookup,fiscalRevision:fiscal.revision,atMs:at,
   slot:kind==="verified_visit"?slot:priorSlot,kind,authorityRevision:kind==="verified_visit"?revision:oldAuth,
   issuedAtMs:now,untilMs:until,...extra};
 const body=JSON.stringify(a);
 return JSON.stringify({body,signature:sign(null,Buffer.from("rubi-panel-association-v1\0"+sd+"\0"+body),key.privateKey).toString("hex")});
}
function fixture(){
 const old=wire("approximate_window"),next=wire("verified_visit");
 let row:{etag:string;body:string}|null={etag:'"old"',body:old};
 let writes=0,publications=0,live=true;
 let afterPublication:()=>void=()=>{};
 const previous=readRubiAssociation(old,sd,fiscal.lookup,publicKeySpki,now)!.revision;
 const store:CatalogStore={
   read:async(k)=>{assert.equal(k,rubiAssociationKey(sd,fiscal.lookup));return row;},
   cas:async(k,etag,body)=>{assert.equal(k,rubiAssociationKey(sd,fiscal.lookup));writes++;
      if(etag!==(row?.etag??null))return false;
      row={etag:'"next"',body};return true;}
 };
 const expected=[0,1].map(()=>({object:{visit:slot.visitRef},captureStartMs:at-100,captureEndMs:at+100,expiresMs:until}));
 let authority={slot,revision,validUntilMs:until,kind:"verified_visit",proofRef:h("5"),expected} as unknown as PublishAuthority;
 const resolve=async()=>authority;
 const publish=async(_slot:any,fresh:any,signal:AbortSignal)=>{
   publications++;
   if(!await fresh(slot,signal))return null;
   afterPublication();
   return {state:"published",receipt:h("6"),sourceRelease:false as const};
 };
 const run=(opts:Partial<Parameters<typeof promoteRubiAssociation>[0]>={})=>promoteRubiAssociation(
    {scopeDigest:sd,fiscal,wire:next,publicKeySpki,previousAssociationRevision:previous,...opts},
    store,resolve,publish,async()=>live,new AbortController().signal,()=>now);
 return {run,old,next,previous,read:()=>row,writes:()=>writes,publications:()=>publications,
    setAuthority:(a:PublishAuthority)=>{authority=a;},authority:()=>authority,
    change:(r:typeof row)=>{row=r;},
    hook:(fn:()=>void)=>{afterPublication=fn;},revoked:()=>{live=false;}};
}
test("the verified signed link replaces one lookup with exact CAS; retry is idempotent",async()=>{
 const f=fixture();
 const result=await f.run();
 assert.equal(result?.kind,"verified_visit");
 assert.equal(result?.sourceRelease,false);
 assert.equal(f.read()?.body,f.next);
 assert.equal(f.writes(),1);
 assert.equal((await f.run())?.associationRevision,result?.associationRevision);
 assert.equal(f.writes(),1);
 assert.notEqual(readRubiAssociation(f.old,sd,fiscal.lookup,publicKeySpki,now)?.revision,result?.associationRevision);
});
test("wrong previous revision, other fiscal revision and approximate downgrade cannot replace",async()=>{
 const f=fixture();
 assert.equal(await f.run({previousAssociationRevision:h("7")}),null);
 assert.equal(await f.run({wire:wire("verified_visit",{fiscalRevision:h("8")})}),null);
 assert.equal(await f.run({wire:f.old}),null);
 assert.equal(f.writes(),0);
 assert.equal(f.publications(),0);
});
test("no independent civil proof or exact authority prevents any publication",async()=>{
 for(const bad of [{proofRef:null},{kind:"approximate_window",proofRef:null},{revision:h("9")}]) {
   const f=fixture();
   f.setAuthority({...f.authority(),...bad} as PublishAuthority);
   assert.equal(await f.run(),null);
   assert.equal(f.writes(),0);
   assert.equal(f.publications(),0);
 }
});
test("signed link outside the actual visit cannot be published",async()=>{
 const f=fixture();
 const p=f.authority();
 f.setAuthority({...p,expected:p.expected.map(e=>({...e,captureEndMs:at})) as unknown as PublishAuthority["expected"]});
 assert.equal(await f.run(),null);
 assert.equal(f.publications(),0);
});
test("changes while catalog publishes cannot substitute another association",async()=>{
 const f=fixture();
 f.hook(()=>f.change({etag:'"race"',body:wire("approximate_window",{issuedAtMs:now-1})}));
 assert.equal(await f.run(),null);
 assert.equal(f.writes(),0);
 assert.equal(f.read()?.etag,'"race"');
});
test("revocation between publication and CAS leaves old detail untouched",async()=>{
 const f=fixture();
 f.hook(f.revoked);
 assert.equal(await f.run(),null);
 assert.equal(f.writes(),0);
 assert.equal(f.read()?.body,f.old);
});
test("new verified relation requires actual association absence; exact old row not replaced by null precondition",async()=>{
 const f=fixture();
 assert.equal(await f.run({previousAssociationRevision:null}),null);
 f.change(null);
 assert.equal((await f.run({previousAssociationRevision:null}))?.kind,"verified_visit");
 assert.equal(f.writes(),1);
});
