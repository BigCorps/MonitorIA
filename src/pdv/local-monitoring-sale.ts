import {parseSharedReceiptKey,validReceiptBinding} from "./shared-receipt-identity";
import type {ModuleSale} from "@/src/lib/pdv-module-sales";
import type {PdvMonitoringSale} from "@/src/pdv-legal/monitoring-sales";
export function localMonitoringSale(s:ModuleSale&{visualEstimate?:PdvMonitoringSale["visualEstimate"]},cameraName:string,cameraTerminalCount=1):PdvMonitoringSale|null{
 const identity=parseSharedReceiptKey(s.key);
 if(!identity||s.provider!==identity.provider||!validReceiptBinding(identity.provider,s.branchCode,s.terminalId))return null;
 const {provider,moduleId,saleId}=identity;
 return {key:s.key,localReceipt:{provider,moduleId,saleId},cameraId:s.cameraId,cameraName,
 branchCode:s.branchCode,terminalId:s.terminalId,zoneId:s.zoneId,zoneName:"Caixa "+s.terminalId,cameraTerminalCount,
 receivedAt:s.receivedAt,openedAt:s.openedAt,registeredUnits:Number(s.registeredUnits),
 cancelledUnits:Number(s.cancelledUnits),totalAmount:s.totalAmount===null?null:Number(s.totalAmount),
 hasItemCancellation:Number(s.cancelledUnits)>0,hasPaymentRecord:true,isReversed:s.isReversed,
 ...(s.fiscalDetails?{fiscalDetails:s.fiscalDetails}:{}),
 ...(s.visualEstimate?{visualEstimate:s.visualEstimate}:{})};
}
