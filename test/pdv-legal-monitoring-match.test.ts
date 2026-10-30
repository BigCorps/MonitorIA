import assert from "node:assert/strict";
import test from "node:test";
import {matchPdvSalesByTime} from "../src/pdv-legal/monitoring-match";
import type {PdvMonitoringSale} from "../src/pdv-legal/monitoring-sales";
const sample:PdvMonitoringSale={
  key:"s1",cameraId:"c1",cameraName:"Caixa 1",branchCode:"37766",
  terminalId:"8CFE728B0857",openedAt:"2026-10-19T12:00:00Z",
  receivedAt:"2026-10-19T12:02:00Z",registeredUnits:4,cancelledUnits:0,
  totalAmount:40,hasItemCancellation:false,
};
const event=(id:string,startedAt:string,cameraId="c1")=>({
  id,cameraId,startedAt,endedAt:new Date(Date.parse(startedAt)+30000).toISOString(),
});
test("sem calibração de relógios não associa vendas mesmo no mesmo horário",()=>{
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:01:00Z")],[sample],false),[]);
});
test("mesma câmera e janela única cria hipótese temporal, sem acusação",()=>{
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:01:00Z")],[sample],true),[
    {eventId:"e1",saleKey:"s1",status:"time_window_only"}]);
});
test("duas vendas ou dois acontecimentos possíveis falham fechados",()=>{
  const ev=event("e1","2026-10-19T12:01:00Z");
  assert.deepEqual(matchPdvSalesByTime([ev],[sample,{...sample,key:"s2"}],true),[]);
  assert.deepEqual(matchPdvSalesByTime([ev,event("e2","2026-10-19T12:01:30Z")],[sample],true),[]);
});
test("outra câmera, janela distante ou cupom anômalo não vincula",()=>{
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:01:00Z","c2")],[sample],true),[]);
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:25:00Z")],[sample],true),[]);
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:01:00Z")],
    [{...sample,openedAt:null}],true),[]);
  assert.deepEqual(matchPdvSalesByTime([event("e1","2026-10-19T12:01:00Z")],
    [{...sample,openedAt:"2026-10-19T11:00:00Z"}],true),[]);
});
test("datas sem fuso explícito nunca geram hipótese de associação",()=>{
  const ev=event("e1","2026-10-19T12:01:00Z");
  assert.deepEqual(matchPdvSalesByTime([ev],[{...sample,openedAt:"2026-10-19T12:00:00"}],true),[]);
  assert.deepEqual(matchPdvSalesByTime([ev],[{...sample,receivedAt:"2026-10-19T12:02:00"}],true),[]);
  assert.deepEqual(matchPdvSalesByTime([{...ev,startedAt:"2026-10-19T12:01:00"}],[sample],true),[]);
  assert.deepEqual(matchPdvSalesByTime([{...ev,endedAt:"2026-10-19T12:01:30"}],[sample],true),[]);
  assert.deepEqual(matchPdvSalesByTime([ev],[sample,{...sample,key:"s2",openedAt:null}],true),[]);
  assert.deepEqual(matchPdvSalesByTime([ev,{...ev,id:"e2",startedAt:"2026-10-19T12:01:00"}],[sample],true),[]);
});
