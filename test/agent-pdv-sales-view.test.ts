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

test("optional fiscal detail projection reconciles quantities and payments without altering legacy identity",()=>{
 const scope={id:"m1",provider:"syndata",branch_code:"1"},bindings=[{module_id:"m1",terminal_id:"2",camera_id:"c",zone_id:"z"}];
 const receipt={source:"syndata",branchCode:"1",saleId:"16234",terminalId:"2",receivedAt:"2026-12-10T12:53:42-03:00",openedAt:"2026-12-10T12:51:00-03:00",hasPaymentRecord:true,isReversed:false,registeredUnits:"2.000",cancelledUnits:"0.000",totalAmount:"19.99"};
 const items=[{lineId:"1",productCode:"001",name:"Produto",unit:"UN",quantity:"2.000",cancelledQuantity:"0.000",unitPrice:"9.9950",totalAmount:"19.99",discount:"0.00",recordedAt:"2026-12-10T12:51:08-03:00",cancelledAt:null}];
 const payments=[{lineId:"1",code:"1",label:"DINHEIRO",method:"cash",amount:"20.00",change:"0.01",discount:"0.00"}];
 const fiscalDetails={version:1,items,payments};
 const row={module_id:"m1",sale_id:"16234",terminal_id:"2",revision:2,receipt:{...receipt,fiscalDetails}};
 const result=projectModuleSale(scope,row,bindings);
 assert.deepEqual(result?.fiscalDetails,fiscalDetails);
 assert.equal(result?.key,"syndata:m1:16234");
 assert.equal(projectModuleSale(scope,{...row,receipt},bindings)?.fiscalDetails,undefined);
 for(const invalid of [{...fiscalDetails,items:[{...items[0],quantity:"3.000"}]}, {...fiscalDetails,payments:[{...payments[0],change:"0.00"}]}, {...fiscalDetails,payments:[{...payments[0],cardNumber:"not-allowed"}]}]){
  const result=projectModuleSale(scope,{...row,receipt:{...receipt,fiscalDetails:invalid}},bindings);
  assert.ok(result);assert.equal(result.fiscalDetails,undefined);
 }
});
