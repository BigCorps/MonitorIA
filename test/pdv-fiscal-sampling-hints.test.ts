import test from "node:test";
import assert from "node:assert/strict";
import {calibratedFiscalOffsets,type MeasuredFiscalCalibration} from "../src/pdv-legal/fiscal-sampling-hints";
const scope={cameraId:"camera",moduleId:"module",terminalId:"2",branchCode:"1",saleId:"42",startedAt:"2026-12-10T15:00:00Z",endedAt:"2026-12-10T15:03:00Z"};
const calibration:MeasuredFiscalCalibration={version:1,cameraId:"camera",moduleId:"module",terminalId:"2",verifiedAt:"2026-12-10T14:50:00Z",validFrom:"2026-12-10T15:00:00Z",validUntil:"2026-12-11T00:00:00Z",offsetMs:250,uncertaintyMs:500,sampleCount:4};
const item=(lineId:string,recordedAt:string)=>({lineId,productCode:"001",name:"Produto",unit:"UN",quantity:"1.000",cancelledQuantity:"0.000",unitPrice:"5.0000",totalAmount:"5.00",discount:"0.00",recordedAt,cancelledAt:null});
const receipt={source:"syndata",branchCode:"1",saleId:"42",terminalId:"2",hasPaymentRecord:true,isReversed:false,registeredUnits:"3.000",cancelledUnits:"0.000",totalAmount:"15.00",fiscalDetails:{version:1,items:[item("1","2026-12-10T12:00:02-03:00"),item("2","2026-12-10T12:00:02-03:00"),item("3","2026-12-10T12:03:01-03:00")]}};
test("verified camera and terminal clock produces only distinct in-window offsets",()=>{
 assert.deepEqual(calibratedFiscalOffsets(scope,receipt,calibration),[2250]);
});
test("no calibration, mismatched scope, old or uncertain calibration and invalid details fail closed",()=>{
 for(const invalid of [null,{...calibration,terminalId:"1"},{...calibration,cameraId:"other"},{...calibration,moduleId:"other"},{...calibration,sampleCount:2},{...calibration,uncertaintyMs:751},{...calibration,validUntil:"2026-12-10T15:01:00Z"}])assert.deepEqual(calibratedFiscalOffsets(scope,receipt,invalid),[]);
 for(const invalid of [{...receipt,saleId:"43"},{...receipt,terminalId:"1"},{...receipt,isReversed:true},{...receipt,registeredUnits:"9.000"},{...receipt,fiscalDetails:undefined}])assert.deepEqual(calibratedFiscalOffsets(scope,invalid,calibration),[]);
});
