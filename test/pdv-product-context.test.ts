import test from "node:test";
import assert from "node:assert/strict";
import {fiscalProductKind,contextualProductCandidates} from "../src/pdv-legal/product-context";
import {countProbablePdvItems} from "../src/pdv-legal/sale-visual-comparison";
const a="00000000-0000-4000-8000-000000000001",b="00000000-0000-4000-8000-000000000002";
const items=["CANECA CORAGEM","CANECA ALEGRIA","COPO MAE RAINHA","PORTA CONDIMENTOS 4 UN","PORTA ESCOVA TRAMA"].map((name,i)=>({lineId:String(i),productCode:String(i),name,unit:"UN",quantity:"1.000",cancelledQuantity:"0.000",unitPrice:"1.0000",totalAmount:"1.00",discount:"0.00",recordedAt:null,cancelledAt:null}));
test("real household receipt names classify physical type, not quantity or SKU",()=>{
 assert.deepEqual(items.map(i=>fiscalProductKind(i.name)),["mug","mug","cup","condiment_holder","toothbrush_holder"]);
 assert.equal(fiscalProductKind("BACIA EXTRA GIGANTE 100L"),"basin");
 assert.equal(fiscalProductKind("COLETE PROMOCIONAL"),"clothing");
 assert.equal(fiscalProductKind("PROTETOR DE ALIMENTOS"),"food_cover");
 for(const name of ["PORTA COPOS","KIT CANECA","TAMPA BACIA","REFIL GARRAFA","123",""])assert.equal(fiscalProductKind(name),null);
});
test("one visual type gives a list of possible fiscal names, not a match or quantity",()=>{
 const hints=[{trackId:"a",kind:"mug" as const,evidenceIds:[a,b],confidence:.9},{trackId:"b",kind:"mug" as const,evidenceIds:[a,b],confidence:.9},{trackId:"c",kind:"basin" as const,evidenceIds:[a,b],confidence:.9}];
 assert.deepEqual(contextualProductCandidates(items,hints),[{kind:"mug",label:"caneca",candidates:["CANECA CORAGEM","CANECA ALEGRIA"]},{kind:"basin",label:"bacia",candidates:[]}]);
 assert.deepEqual(contextualProductCandidates(items,[]),[]);
 assert.deepEqual(contextualProductCandidates(undefined,hints),[]);
 assert.deepEqual(contextualProductCandidates(items.map(i=>({...i,cancelledQuantity:"1.000"})),hints)[0]?.candidates,[]);
 const raw={version:1,sessionActivity:"checkout",tracks:[{trackId:"a",confidence:.9,probableClass:"other_merchandise",movements:[{movement:"presented",confidence:.9,evidenceIds:[a,b]}]}],uncertainties:[]};
 assert.deepEqual(countProbablePdvItems({...raw,productTypeHints:hints.slice(0,1)},{sessionComplete:false,maximumGapMs:1000}),countProbablePdvItems(raw,{sessionComplete:false,maximumGapMs:1000}));
});

test("expanded retail assortment uses explicit physical types and rejects ambiguous personal objects",()=>{
 const examples=[
  ["MANTA COLORS LISA E ESTAMPADA","home_textile"],["TOALHA DE BANHO ELEGANCE","home_textile"],["PAPEL PRESENTE P","paper_roll_sheet"],
  ["CADERNO COLORIR BOBBIE GOODS","notebook"],["CANETINHA 24 CORES","writing_supply"],["ESCOVA DE DENTE","brush"],
  ["BOLA FUTEBOL","ball"],["CABIDE INF. COLOR 3X1 POP","hanger"],["PILHA MEDIA UN","battery"],
  ["RODO 60 CM PLASTICO","cleaning_tool"],["ORGANIZADOR 40L","organizer"],["CADEIRINHA PICAOZINHO AZ","small_furniture"],
  ["APARELHO DE BARBEAR 2 LAMINA","razor"],["SACOLA DE PRESENTE ALTO RELEVO","gift_bag"],
 ] as const;
 for(const [name,expected] of examples)assert.equal(fiscalProductKind(name),expected,name);
 for(const name of ["CARTEIRA FEMININA PROMOCIONAL","CANIVETE","RELOGIO PERSONAGENS","CANETA DELINEADORA PRETA","LAPIS SOBRANCELHA","KIT MEIA INFANTIL","PAPEL","BOLA NATALINA METALIZADA","TOALHA DE MESA PVC","ESCOVA ELETRICA","JG COPOS BAIXOS VIDRO CLEAR"])assert.equal(fiscalProductKind(name),null,name);
 assert.deepEqual(contextualProductCandidates(items,[]),[]);
});
