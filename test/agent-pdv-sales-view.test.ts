import assert from "node:assert/strict";
import test from "node:test";
import { projectModuleSale } from "../src/lib/pdv-module-sales";
test("PDV receipt projection preserves zone, cancellation and source identity",()=>{
  const scope={id:"m1",provider:"syndata",branch_code:"1"};
  const b=[{module_id:"m1",terminal_id:"1",camera_id:"c",zone_id:"z1"},
    {module_id:"m1",terminal_id:"2",camera_id:"c",zone_id:"z2"}];
  const receipt={source:"syndata",branchCode:"1",saleId:"a",terminalId:"2",
    receivedAt:"2026-12-07T12:00:00-03:00",openedAt:"2026-12-07T11:59:00-03:00",
    hasPaymentRecord:true,isReversed:true,registeredUnits:"2.000",cancelledUnits:"0.000",totalAmount:"19.90"};
  const row={module_id:"m1",sale_id:"a",terminal_id:"2",revision:2,receipt};
  const sale=projectModuleSale(scope,row,b);
  assert.equal(sale?.zoneId,"z2");
  assert.equal(sale?.isReversed,true);
  assert.equal(sale?.evidenceStatus,"not_verified");
  assert.equal(projectModuleSale(scope,{...row,module_id:"other"},b),null);
  assert.equal(projectModuleSale(scope,row,[...b,b[1]]),null);
  assert.equal(projectModuleSale(scope,{...row,receipt:{...receipt,branchCode:"2"}},b),null);
  assert.equal(projectModuleSale(scope,{...row,receipt:{...receipt,registeredUnits:"NaN"}},b),null);
});
