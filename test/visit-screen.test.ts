import test from "node:test";
import assert from "node:assert/strict";
import {reviewPath,screenAttempts,screenCues,screenComparison,type ScreenBasket,type ScreenSource} from "../src/lib/visit-screen";
import {oniiScreenBaskets} from "../src/pdv/onii-visit-screen";
import {parseOniiVisitFile} from "../src/pdv/onii-visit-file";

const item=(sku:string,milli=1000n)=>({sku,milli});
const row=(key:string,at:number,state:ScreenBasket["state"]="paid",channel:ScreenBasket["channel"]="tef",
           lines=[item("one")]):ScreenBasket=>({key,at,state,channel,lines});
const view:ScreenSource={role:"checkout",from:100,to:400,cues:[
  {at:190,kind:"counter",shapes:3,cleared:true,edge:false},{at:200,kind:"support"}
]};
const wide:ScreenSource={role:"entrance",from:80,to:500,cues:[{at:120,kind:"shelf"},{at:225,kind:"door"}]};
test("format guides routing independently of tender or quantity",()=>{
  assert.equal(reviewPath("ecommerce"),"route_then_exit");
  assert.equal(reviewPath("tef"),"counter_then_exit");
  assert.equal(reviewPath("unknown"),"both");
  const [a]=screenCues([row("a",150,"paid","ecommerce")],[wide],60,90);
  assert.deepEqual(a.route.map(c=>c.kind),["shelf","door"]);
  assert.equal(a.decision,"review_only");
  assert.equal(a.counterCandidate,null);
});
test("a surface change never adds a unit and repeated perspectives do not accumulate",()=>{
  const [a]=screenCues([row("a",160)],[view,wide],100,100);
  assert.equal(a.counterCandidate?.shapes,3);
  assert.equal(a.route.filter(c=>c.kind==="support").length,1);
  const [b]=screenCues([row("b",160)],[view,view],100,100);
  assert.equal(b.counterCandidate,null);
  assert.equal(b.counterAmbiguous,true);
});
test("same visual result even when basket units change",()=>{
  const one=screenCues([row("a",160)],[view],100,100);
  const many=screenCues([row("a",160,"paid","tef",[item("else",20000n)])],[view],100,100);
  assert.deepEqual(many,one);
});
test("competing ecommerce and TEF or unseen transaction at clip edge block exclusive cue",()=>{
  for(const rival of [row("y",200,"paid","ecommerce"),row("y",99),row("y",180,"unknown","unknown")]){
    const matches=screenCues([rival,row("x",150)],[view],100,100);
    assert.ok(matches.every(r=>r.counterCandidate===null&&r.counterAmbiguous));
  }
});
test("incomplete evidence and interrupted purchases stay in review",()=>{
  for(const c of [{edge:true},{cleared:false}]) {
    const [r]=screenCues([row("x",180)],[{...view,cues:[{...view.cues[0],...c}]}],100,100);
    assert.equal(r.counterCandidate,null);
  }
  for(const state of ["unknown","interrupted","pending"] as const)
    assert.equal(screenCues([row("x",180,state)],[view],100,100)[0].counterCandidate,null);
  assert.deepEqual(screenCues([row("x",400)],[view],100,100),[]);
});
test("two interrupted attempts can point at one later payment without becoming sales",()=>{
  const input=[row("c",14),row("a",1,"interrupted","ecommerce"),row("b",3,"interrupted")];
  const results=screenAttempts(input,13);
  assert.deepEqual(results.map(r=>r.candidate?.key),["c","c"]);
  assert.equal(input.filter(x=>x.state==="paid").length,1);
});
test("nonconsecutive rows, decimals and a larger cart retain exact quantities",()=>{
  const left=row("a",1,"interrupted","tef",[item("a",200n),item("b"),item("a",300n)]);
  const sale=(lines:ScreenBasket["lines"])=>({...row("b",2),lines});
  const compare=(lines:ScreenBasket["lines"])=>screenAttempts([left,sale(lines)],100)[0].candidate?.relation;
  assert.equal(compare([item("b"),item("a",500n)]),"same");
  assert.equal(compare([item("a",500n),item("b"),item("other")]),"expanded");
  assert.equal(compare([item("a",499n),item("b")]),undefined);
  assert.equal(compare([item("b"),item("wrong",500n)]),undefined);
});
test("no arbitrary retry match when close payments compete or clocks tie",()=>{
  const paused=row("1",100,"interrupted");
  assert.equal(screenAttempts([paused,row("2",100),row("3",111)],10)[0].kind,"none");
  const result=screenAttempts([paused,row("2",105),row("3",108)],10)[0];
  assert.equal(result.kind,"ambiguous");
  assert.equal(result.candidate,null);
  assert.deepEqual(screenAttempts([row("a",80,"unknown"),row("b",85)],10),[]);
});
test("reject invalid scope evidence, duplicate transactions and invalid sizes",()=>{
  assert.throws(()=>screenAttempts([row("a",10),row("a",20)],30));
  assert.throws(()=>screenAttempts([row("x",5,"paid","unknown",[item("",0n)])],15));
  assert.throws(()=>screenCues([],[{...view,role:"entrance"}],50,50));
  assert.throws(()=>screenCues([],[{...view,cues:[{kind:"counter",at:400}]}],90,90));
  assert.throws(()=>screenCues([],[{...view,cues:[{kind:"support",at:200,shapes:1}]}],90,90));
});
test("operator-supplied export is screened without exposing raw customer references",()=>{
  const headers=["Data / Hora (GMT -3)","ID Transação","Status","Loja","Item","Cód. de Barras","Qtd",
    "Preço Un.","Total Item","Total Carrinho","Total Pago","Crédito Pré-pago","Demais formas de pagto.",
    "Modalidade","Desconto (cashback)","Desconto (cupom)","Desconto Promoção","Formato Transação","Cliente"];
  const scope={organizationId:"00000000-0000-4000-8000-000000000001",moduleId:"00000000-0000-4000-8000-000000000002",
    terminalId:"K",branchCode:"Q",headers,exportStore:"Store"};
  const source=[headers,["2026-02-01 00:00:11","a".repeat(24),"Sucesso","Store","item","42","3",
    "2","6","6","6","0","6","pix","0","0","0","tef","PRIVATE"]].map(r=>r.join(";")).join("\n");
  const file=parseOniiVisitFile(Buffer.from(source),"demo.csv",scope);
  const [b]=oniiScreenBaskets(file);
  const [open]=oniiScreenBaskets(parseOniiVisitFile(Buffer.from(source.replace("Sucesso","Pendente")),"demo.csv",scope));
  assert.equal(open.state,"pending");
  assert.deepEqual(screenAttempts([open,{...b,key:"another",at:b.at+1000}],120000),[]);
  assert.equal(b.channel,"tef");
  assert.equal(b.lines[0].milli,3000n);
  assert.equal(JSON.stringify(b,(_,x)=>typeof x==="bigint"?String(x):x).includes("PRIVATE"),false);
  assert.throws(()=>oniiScreenBaskets({...file,channels:new Map()}));
});

test("a candidate can only support a numeric cue for explicitly unitary packages",()=>{
  const sale=row("a",160,"paid","tef",[item("pkg",3000n)]);
  const [r]=screenCues([sale],[view],100,100);
  const known=new Set(["pkg"]);
  assert.equal(screenComparison(sale,r,known),"same_number_only");
  assert.equal(screenComparison(sale,r,new Set()),"unverified_packaging");
  assert.equal(screenComparison({...sale,lines:[item("pkg",1500n),item("pkg",1500n)]},r,known),"unverified_packaging");
  assert.equal(screenComparison({...sale,lines:[item("pkg",4000n)]},r,known),"different_number_review");
  assert.throws(()=>screenComparison({...sale,key:"other"},r,known));
  const [contested]=screenCues([sale,row("b",170,"paid","ecommerce")],[view],100,100);
  assert.equal(screenComparison(sale,contested,known),"shared_context");
});
