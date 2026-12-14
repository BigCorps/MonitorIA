import test from "node:test";
import assert from "node:assert/strict";
import {classifyPdvQuestion,resolvePdvPeriod,answerPdvIntegrationQuery} from "../src/assistant/pdv-integration-query";

test("misrouted real Dreams Foods questions are identified as fiscal, not camera events",()=>{
 assert.equal(classifyPdvQuestion("tivemos vendas canceladas?"),"cancelled");
 assert.equal(classifyPdvQuestion("quantas inconsistências tivemos hoje?"),"differences");
 assert.equal(classifyPdvQuestion("tivemos alguma inconsistência hoje?"),"differences");
 assert.equal(classifyPdvQuestion("quantas vendas hoje?"),"sales");
 assert.equal(classifyPdvQuestion("e ontem?","differences"),"differences");
 assert.equal(classifyPdvQuestion("Quais câmeras tiveram problemas?"),null);
 assert.equal(classifyPdvQuestion("Problemas na conexão da câmera"),null);
 assert.equal(classifyPdvQuestion("a assinatura foi cancelada?"),null);
});
test("calendar date boundaries preserve caller time zone with 31-day maximum",()=>{
 const today="2026-11-25";
 assert.deepEqual(resolvePdvPeriod({message:"ontem",today,fromDate:null,toDate:null}),{fromDate:"2026-11-24",toDate:"2026-11-24"});
 assert.deepEqual(resolvePdvPeriod({message:"ultimos 7 dias",today,fromDate:null,toDate:null}),{fromDate:"2026-11-19",toDate:"2026-11-25"});
 assert.deepEqual(resolvePdvPeriod({message:"hoje",today,fromDate:"2026-11-22",toDate:"2026-11-23"}),{fromDate:"2026-11-22",toDate:"2026-11-23"});
 assert.throws(()=>resolvePdvPeriod({message:"hoje",today,fromDate:"2026-10-01",toDate:"2026-11-25"}));
});
const base={organizationId:"00000000-0000-4000-8000-000000000001",today:"2026-11-25",
 timeZone:"America/Sao_Paulo",fromDate:null,toDate:null,message:"Tivemos vendas canceladas?"};
test("fiscal cancellations are counted separately from reversed sales, never camera events",async()=>{
 const calls:unknown[]=[];
 const loader=(async(input:any)=>{calls.push(input);return {connected:true,
  totalSalesCount:input.fiscalFilter==="cancelled"?3:2,sales:[],terminals:[],cameraIds:[]}}) as any;
 const result=await answerPdvIntegrationQuery({...base,kind:"cancelled",loader});
 assert.match(result.answer,/3 venda\(s\) com item cancelado/);
 assert.match(result.answer,/2 venda\(s\) revertida/);
 assert.equal(result.complete,true);
 assert.equal(result.sales.length,0);
 assert.equal(calls.length,2);
 assert.match(String((calls[0] as any).fromIso),/T03:00:00/);
});
test("two verified differences are not described as confirmed irregularities",async()=>{
 const loader=(async(input:any)=>({connected:true,reviewScope:"server_range",nextCursor:null,
  sales:[{key:"one",receivedAt:"2026-11-25T19:08:00Z",zoneName:"PDV direito",registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false}]})) as any;
 const evidenceLoader=async()=>new Map([["one",{
  image:null,images:[],videos:[],description:"fixture",movements:[],shared:false,status:"inconclusive" as const,videoStatus:"ready" as const,
  localPreview:{status:"candidate" as const,first:null,second:null,description:"fixture",needsReview:true,final:{state:"difference" as const,found:3,summary:"fixture",method:"contextual_review" as const,fiscal:{registeredUnits:2,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:"a".repeat(64)}}}
 }]]);
 const result=await answerPdvIntegrationQuery({...base,kind:"differences",loader,evidenceLoader});
 assert.match(result.answer,/1 venda\(s\) sinalizada\(s\)/);
 assert.match(result.caution??"",/não irregularidades confirmadas/);
});
test("partial fiscal rows never manufacture exact totals or product rankings",async()=>{
 const loader=(async(input:any)=>({connected:true,totalSalesCount:280,sales:[{registeredUnits:2,totalAmount:10}]})) as any;
 for(const kind of ["units","revenue","products"] as const){
  const result=await answerPdvIntegrationQuery({...base,kind,loader});
  assert.equal(result.complete,false);
  assert.doesNotMatch(result.answer,/R\$\s*10/);
 }
});
test("missing integration fails closed instead of fabricating zero fiscal cancellations",async()=>{
 const loader=(async()=>({connected:false,sales:[]})) as any;
 const result=await answerPdvIntegrationQuery({...base,kind:"cancelled",loader});
 assert.equal(result.complete,false);
 assert.match(result.answer,/Não há uma integração fiscal ativa/);
});

test("generic camera questions do not implicitly become fiscal without integration gate",async()=>{
 const readFileSync=(await import("node:fs")).readFileSync;
 const route=readFileSync("app/api/assistant/query/route.ts","utf8");
 assert.match(route,/pdv_legal_connections/);
 assert.match(route,/if\(fiscalKind==="differences"&&!explicitFiscal/);
});
