import assert from "node:assert/strict";
import test from "node:test";
import { orderPdvMonitoringTimeline } from "../src/pdv-legal/monitoring-timeline";
import type { PdvMonitoringSale } from "../src/pdv-legal/monitoring-sales";

const s:PdvMonitoringSale={
  key:"org:37766:MAC:sale",cameraId:"cameraA",cameraName:"Conferência",
  branchCode:"37766",terminalId:"8CFE728B0857",
  openedAt:"2026-10-19T12:00:00.000Z",
  receivedAt:"2026-10-19T12:02:00.000Z",
  registeredUnits:5,cancelledUnits:1,totalAmount:75,
  hasItemCancellation:true,
};
test("sem vendas, ordem e IDs dos acontecimentos permanecem iguais",()=>{
  const events=[{id:"new",cameraId:"cameraA",startedAt:"2026-10-19T12:05:00Z"},
    {id:"old",cameraId:"cameraB",startedAt:"2026-10-19T11:00:00Z"}];
  assert.deepEqual(orderPdvMonitoringTimeline(events,[]).map(x=>x.key),["new","old"]);
});
test("quando a venda chega primeiro, aparece no horário sem criar acontecimento falso",()=>{
  const events=[{id:"event",cameraId:"cameraA",startedAt:"2026-10-19T11:55:00Z"}];
  const ordered=orderPdvMonitoringTimeline(events,[s]);
  assert.deepEqual(ordered.map(x=>x.kind),["sale","event"]);
  assert.equal(ordered[0]?.sale?.registeredUnits,5);
  assert.equal(ordered[1]?.eventIndex,0);
});
test("ao chegar o acontecimento, a cronologia se reorganiza sem alterar venda",()=>{
  const before=orderPdvMonitoringTimeline([],[s]);
  const after=orderPdvMonitoringTimeline([
    {id:"event",cameraId:"cameraA",startedAt:"2026-10-19T12:03:00Z"},
  ],[s]);
  assert.equal(before.length,1);
  assert.deepEqual(after.map(x=>x.kind),["event","sale"]);
  assert.equal(after.filter(x=>x.kind==="sale").length,1);
});
