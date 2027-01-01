import assert from "node:assert/strict";
import test from "node:test";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {PeriodJourney} from "../app/dashboard/sessions/[sessionId]/period-journey";
import {periodJourney} from "../src/pdv-legal/rubi-period-journey";
import {periodPart} from "../src/pdv-legal/rubi-period-review";
import {linkedReviewState} from "../src/pdv-legal/rubi-human-review";

const start=Date.parse("2026-12-31T23:58:40-03:00"),at=(s:number)=>start+s*1000;
const iso=(s:number)=>new Date(at(s)).toISOString();
const anchor={id:"synthetic",lookup:"1".repeat(64),revision:"2".repeat(64),fromMs:start,toMs:at(540)};
const first=periodPart(anchor,0)!;
const segment={number:1,count:3,startMs:first.fromMs,endMs:first.toMs};
const chapter=(eventId:string,eventType:string,from:number,to:number)=>({eventId,eventType,startedAt:iso(from),endedAt:iso(to)});
const session={id:anchor.id,startedAt:iso(0),endedAt:iso(540),chapters:[
 chapter("a","person_entered",0,80),chapter("b","other",120,390),chapter("c","person_exited",460,540),
]};
const input:Parameters<typeof periodJourney>[0]={session,anchor,segment,human:null,itemCancelled:false,observations:[],
 windows:[{kind:"return",fromMs:at(350),lastMs:at(354),eventId:"b"},{kind:"remove",fromMs:at(180),lastMs:at(182),eventId:"b"}],
 context:[{atMs:at(400),channel:"Caixa",status:"Transação cancelada"},{atMs:at(455),channel:"Aplicativo",status:"Venda registrada"}]};
test("references sorted by time, exact cuts, current part and fiscal records are separate",()=>{
 const journey=periodJourney(input);
 assert.deepEqual(journey.rows.map(r=>[r.kind,r.part]),[
  ["entry",1],["remove",2],["return",2],["cancelled",undefined],["sale",undefined],["exit",3]]);
 assert.ok(journey.rows.filter(r=>!r.part).every(r=>!r.eventId));
 assert.match(journey.notes,/cancelamento pode ter ocorrido/);
 assert.doesNotMatch(journey.payment,/iguais|diferença/);
 const html=renderToStaticMarkup(createElement(PeriodJourney,{journey,timezone:"America/Sao_Paulo",manual:false,segmentHref:n=>"?parte="+n+"#videos"}));
 assert.match(html,/31\/12 23:58:40.*01\/01 00:01:40/);
 assert.match(html,/href="\?parte=2#videos"/);
 assert.match(html,/href="\/dashboard\/events\/b"/);
 assert.match(html,/href="#transacoes"/);
 assert.doesNotMatch(html,/href="#conferencia"|<video|<img/);
});
test("presence, a door sighting and an unknown report do not confirm entry, departure or nonpayment",()=>{
 const only={...session,chapters:[chapter("a","presence",0,80)]};
 const journey=periodJourney({...input,session:only,context:null,windows:[...input.windows,{kind:"door",fromMs:at(25),lastMs:at(30),eventId:"a"}]});
 assert.deepEqual(journey.rows.map(r=>r.kind),["door"]);
 assert.match(journey.notes,/Entrada sem confirmação.*Saída sem confirmação.*indisponíveis/);
 assert.doesNotMatch(journey.notes,/sem venda|não pagou/i);
 const stale=periodJourney({...input,segment:{...segment,startMs:at(1)}});
 assert.ok(stale.rows.every(r=>!r.part));
});
test("no sum of views, no quantity from repeated images, no invented crossing at the door",()=>{
 const o={eventId:"b",startedAt:iso(120),endedAt:iso(390),sampleCount:30,usableSamples:26,
  product:{atMs:at(230),hands:2,counter:3,generalRead:true,checkoutRead:true},
  trail:{doorFromMs:at(360),fromMs:at(220),lastMs:at(370),removalAtMs:null,handsAtMs:at(230),doorHands:2}};
 for(const reason of ["approach","overlap","repeat"] as const){
  const journey=periodJourney({...input,observations:[{...o,sequence:{fromMs:at(230),lastMs:at(370),reason}}]});
  const hands=journey.rows.find(r=>r.kind==="hands")!;
  assert.equal(hands.part,2);
  assert.match(hands.text,reason==="approach"?/≈ 2.*≈ 3/:/inconclusivas/);
  assert.doesNotMatch(hands.text,/5/);
  const door=journey.rows.find(r=>r.kind==="door")!;
  assert.equal(door.part,3);
  assert.doesNotMatch(door.text,/saída|travessia/i);
 }
});
test("comparison requires a current manual link, including an app order from the previous day",()=>{
 const key="3".repeat(64);
 const human=linkedReviewState.parse({state:"ready",source:"4".repeat(64),version:1,changed:false,decision:"checked",taken:3,
  returned:1,units:2,recordedAt:iso(800),links:[key],comparable:true,choices:[{key,claimed:false,channel:"ecommerce",
  at:iso(-86400),paidCents:"400",paidQuantityMilli:"2000",items:[{name:"A",quantityMilli:"2000",occurrences:1}]}]});
 assert.match(periodJourney({...input,human}).payment,/retiradas 3.*devoluções 1.*na saída 2.*Aplicativo.*quantidades iguais, produtos a conferir/);
 assert.match(periodJourney({...input,human:{...human,units:0,decision:"recheck"}}).payment,/na saída 0.*quantidades diferentes/);
 assert.match(periodJourney({...input,human:{...human,comparable:false}}).payment,/sem comparação/);
 for(const override of [{changed:true},{decision:"reopened" as const},{decision:"unclear" as const},{links:[],comparable:false}]){
  assert.doesNotMatch(periodJourney({...input,human:{...human,...override}}).payment,/Aplicativo|quantidades iguais/);
 }
});
test("repeated signals collapse, pending and cancelled items remain visible",()=>{
 const journey=periodJourney({...input,itemCancelled:true,windows:[...input.windows,...input.windows],
  context:[{atMs:at(320),channel:"Canal não informado",status:"Transação pendente"}]});
 assert.equal(journey.rows.filter(r=>r.kind==="remove").length,1);
 assert.match(journey.rows.find(r=>r.kind==="pending")!.text,/pendente.*Canal não informado/);
 assert.match(journey.notes,/itens cancelados/);
});
