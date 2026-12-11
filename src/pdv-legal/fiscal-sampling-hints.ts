import {parseLocalFiscalDetails} from "../pdv/local-fiscal-details";

/** Used only by an immutable, authorized per-clip sampling plan. The fiscal clock is not a
 * camera clock. No hint without independently measured calibration for this
 * exact camera/terminal/module. Never export product names or quantities to AI.
 * Caller must freeze the resulting offsets before creating a reservation. */
export type FiscalTimingScope=Readonly<{cameraId:string;moduleId:string;terminalId:string;branchCode:string;saleId:string;startedAt:string;endedAt:string}>;
export type MeasuredFiscalCalibration=Readonly<{
 version:1;cameraId:string;moduleId:string;terminalId:string;verifiedAt:string;validFrom:string;validUntil:string;
 /** video wall-clock timestamp minus fiscal timestamp, measured visually */
 offsetMs:number;uncertaintyMs:number;sampleCount:number;
}>;
export function calibratedFiscalOffsets(scope:FiscalTimingScope,receipt:unknown,calibration:MeasuredFiscalCalibration|null|undefined):number[]{
 if(!calibration||calibration.version!==1||calibration.cameraId!==scope.cameraId||calibration.moduleId!==scope.moduleId||calibration.terminalId!==scope.terminalId)return [];
 const start=Date.parse(scope.startedAt),end=Date.parse(scope.endedAt),from=Date.parse(calibration.validFrom),until=Date.parse(calibration.validUntil),verified=Date.parse(calibration.verifiedAt);
 if(![start,end,from,until,verified].every(Number.isFinite)||end<=start||end-start>180000||
   verified>from||start<from||end>until||until-from>24*3600000||
   !Number.isSafeInteger(calibration.sampleCount)||calibration.sampleCount<3||
   !Number.isSafeInteger(calibration.offsetMs)||Math.abs(calibration.offsetMs)>30000||
   !Number.isSafeInteger(calibration.uncertaintyMs)||calibration.uncertaintyMs<0||calibration.uncertaintyMs>750)return [];
 if(!receipt||typeof receipt!=="object")return [];
 const r=receipt as Record<string,unknown>;
 if(r.source!=="syndata"||r.branchCode!==scope.branchCode||r.terminalId!==scope.terminalId||r.saleId!==scope.saleId||r.hasPaymentRecord!==true||r.isReversed!==false||
   typeof r.registeredUnits!=="string"||typeof r.cancelledUnits!=="string"||typeof r.totalAmount!=="string")return [];
 const details=parseLocalFiscalDetails(r.fiscalDetails,{registeredUnits:r.registeredUnits,cancelledUnits:r.cancelledUnits,totalAmount:r.totalAmount});
 if(!details?.items?.length)return [];
 const offsets=new Set<number>();
 for(const item of details.items){
  if(!item.recordedAt||Number(item.cancelledQuantity)>0)continue;
  const t=Date.parse(item.recordedAt)+calibration.offsetMs-start;
  if(Number.isSafeInteger(t)&&t>=0&&t<=end-start)offsets.add(t);
 }
 return [...offsets].sort((a,b)=>a-b);
}
