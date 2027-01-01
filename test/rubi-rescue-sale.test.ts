import assert from "node:assert/strict";
import test from "node:test";
import {loadRubiSaleRescues,rubiCheckoutContextAllowed,selectRubiSaleContext} from "../src/pdv-legal/rubi-rescue-sale";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
import type {RubiBindings} from "../src/pdv-legal/rubi-visit-authority";
import {localMonitoringSale} from "../src/pdv/local-monitoring-sale";
import {projectModuleSale} from "../src/lib/pdv-module-sales";

const id=(i:number)=>"11111111-1111-4111-8111-"+String(i).padStart(12,"0");
const saleId="0123456789abcdef01234567",org=id(1),camera=id(2),at="2026-12-31T15:30:00-03:00";
const b:RubiBindings={organizationId:org,siteId:id(3),moduleId:id(4),branchCode:"unit",terminalId:"1",
 zoneId:id(5),zonePolygonHash:"a".repeat(64),cameras:[{agentId:id(6),profileId:id(7),planCode:"standard"},
 {agentId:id(8),profileId:id(9),planCode:"intensive"}]};
const binding={module_id:b.moduleId,terminal_id:b.terminalId,camera_id:camera,zone_id:b.zoneId};
const moduleSale=projectModuleSale({id:b.moduleId,provider:"onii",branch_code:b.branchCode},
 {...binding,sale_id:saleId,revision:1,receipt:{source:"onii",branchCode:b.branchCode,saleId,terminalId:b.terminalId,
 timestampKind:"transaction_reported_gmt_minus_3",receivedAt:null,sourceTransactionAt:at,openedAt:null,
 hasPaymentRecord:true,isReversed:false,registeredUnits:"3.000",cancelledUnits:"0.000",totalAmount:"11.00"}},[binding])!;
const sale=localMonitoringSale(moduleSale,"Caixa")!;
const link={moduleId:b.moduleId,terminalId:b.terminalId,cameraId:camera,dailyFile:true};
const fact={sale_id:saleId,review_channel:"tef",status:"Sucesso",at:new Date(at).toISOString()};
const ok=(s:PdvMonitoringSale=sale,links=[link],facts=[fact])=>rubiCheckoutContextAllowed(org,s,b,camera,links,facts);
const now=Date.parse(at);
const row={eventId:id(20),fromMs:now-12000,toMs:now+17000,index:1,total:1,partial:false};
const span=(a:number,z:number)=>({startedAt:new Date(a).toISOString(),endedAt:new Date(z).toISOString()});

test("Onii exige comprovante pago do caixa com data e origem exatas",()=>{
 assert.equal(ok(),true);
 for(const change of [{review_channel:"ecommerce"},{review_channel:"unknown"},{status:"Cancelada"},{status:"Pendente"},
  {at:new Date(now+1).toISOString()},{sale_id:"a".repeat(24)}]){
  assert.equal(ok(sale,[link],[{...fact,...change}]),false);
 }
 assert.equal(ok(sale,[link],[fact,fact]),false);
 for(const change of [{isReversed:true},{cancelledUnits:1},{hasPaymentRecord:false},{cameraId:id(99)},
  {key:"other"},{branchCode:"else"},{zoneId:id(93)},{terminalId:"2"},{cameraTerminalCount:2}]){
  assert.equal(ok({...sale,...change}),false);
 }
 assert.equal(rubiCheckoutContextAllowed(id(33),sale,b,camera,[link],[fact]),false);
 assert.equal(ok(sale,[link,link]),false);
 assert.equal(ok(sale,[{...link,moduleId:id(39)}]),false);
 assert.equal(ok(sale,[{...link,dailyFile:false}]),false);
});

test("venda de outro dia ou fornecedor não consulta mídia",async()=>{
 const prev={...sale,receivedAt:"2026-12-30T23:59:59-03:00"};
 assert.equal(ok(prev,[link],[{...fact,at:prev.receivedAt}]),false);
 const other={...sale,localReceipt:undefined};
 assert.equal((await loadRubiSaleRescues(org,[prev,other],new Map())).size,0);
});

test("contexto usa reprodutor restrito, sem download e sem duplicar intervalos cobertos",()=>{
 const clips=selectRubiSaleContext(at,[row],[]);
 assert.equal(clips.length,1);
 assert.deepEqual(Object.keys(clips[0]).sort(),["id","label","onDemand","url"]);
 assert.match(clips[0].label,/^Contexto do caixa · .* a /);
 assert.doesNotMatch(clips[0].label,/recuper|venda|fiscal/i);
 assert.equal(clips[0].url,"/api/pdv/rubi-rescue/"+row.eventId+"/1");
 assert.equal(clips[0].onDemand,true);
 assert.deepEqual(selectRubiSaleContext(at,[row],[span(row.fromMs,row.toMs)]),[]);
 assert.equal(selectRubiSaleContext(at,[row],[span(row.fromMs,row.toMs-1000)]).length,1);
});

test("contexto respeita limites Onii, janela de Brasília, rotas e teto de candidatos",()=>{
 const after={...row,fromMs:now+120000,toMs:now+155000};
 const before={...row,fromMs:now-160000,toMs:now-130000};
 assert.deepEqual(selectRubiSaleContext(at,[after,before,{...row,eventId:"../"}],[]),[]);
 assert.deepEqual(selectRubiSaleContext("2027-01-01T00:00:00-03:00",[{...row,
  fromMs:Date.parse("2027-01-01T02:59:00Z"),toMs:Date.parse("2027-01-01T03:00:00Z")}],[]),[]);
 const many=Array.from({length:17},(_,i)=>({...row,eventId:id(100+i)}));
 assert.deepEqual(selectRubiSaleContext(at,many,[]),[]);
 assert.equal(selectRubiSaleContext(at,many.slice(0,6),[]).length,4);
});

test("partes irmãs de um evento continuam juntas e identificadas como parciais",()=>{
 const one={...row,partial:true,total:2},two={...one,index:2};
 const clips=selectRubiSaleContext(at,[two,one],[]);
 assert.equal(clips.length,2);
 assert.match(clips[0].label,/parcial 1\/2$/);
 assert.match(clips[1].label,/parcial 2\/2$/);
 assert.deepEqual(selectRubiSaleContext(at,[one],[]),[]);
 assert.deepEqual(selectRubiSaleContext(at,[one,one],[]),[]);
 assert.deepEqual(selectRubiSaleContext(at,[one,{...two,toMs:row.toMs+1}],[]),[]);
});
