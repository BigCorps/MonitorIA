import {parseLocalFiscalDetails,type LocalFiscalDetails} from "../pdv/local-fiscal-details";
/** Provider-neutral sales view for internal pilot verification.
 * A receipt confirms ERP data, not image evidence or item discrepancies.
 */
type ReceiptRow=Readonly<{module_id:string;sale_id:string;terminal_id:string;revision:number;receipt:unknown}>;
type Binding=Readonly<{module_id:string;terminal_id:string;camera_id:string;zone_id:string}>;
type Scope=Readonly<{id:string;provider:string;branch_code:string}>;
export type ModuleSale=Readonly<{
  key:string;provider:string;branchCode:string;terminalId:string;cameraId:string;zoneId:string;
  receivedAt:string;openedAt:string|null;revision:number;totalAmount:string|null;
  registeredUnits:string;cancelledUnits:string;isReversed:boolean;
  fiscalDetails?:LocalFiscalDetails;
  evidenceStatus:"not_verified";
}>;
export function projectModuleSale(scope:Scope,row:ReceiptRow,bindings:readonly Binding[]):ModuleSale|null{
  if(row.module_id!==scope.id||!Number.isSafeInteger(row.revision)||row.revision<1)return null;
  const matches=bindings.filter(b=>b.module_id===scope.id&&b.terminal_id===row.terminal_id);
  if(matches.length!==1)return null;
  const b=matches[0];
  if(!row.receipt||typeof row.receipt!=="object"||Array.isArray(row.receipt))return null;
  const r=row.receipt as Record<string,unknown>;
  const receivedAt=scope.provider==="onii"&&r.timestampKind==="transaction_reported_gmt_minus_3"&&r.receivedAt===null?r.sourceTransactionAt:r.receivedAt;
  if(r.source!==scope.provider||r.branchCode!==scope.branch_code||r.saleId!==row.sale_id||r.terminalId!==row.terminal_id||
     r.hasPaymentRecord!==true||typeof r.isReversed!=="boolean"||typeof receivedAt!=="string"||
     !Number.isFinite(Date.parse(receivedAt))||
     (r.openedAt!==null&&(typeof r.openedAt!=="string"||!Number.isFinite(Date.parse(r.openedAt))))||
     typeof r.registeredUnits!=="string"||!/^\d{1,11}\.\d{3}$/.test(r.registeredUnits)||
     typeof r.cancelledUnits!=="string"||!/^\d{1,11}\.\d{3}$/.test(r.cancelledUnits)||
     (r.totalAmount!==null&&(typeof r.totalAmount!=="string"||!/^\d{1,11}\.\d{2}$/.test(r.totalAmount))))return null;
  const fiscalDetails=parseLocalFiscalDetails(r.fiscalDetails,{registeredUnits:r.registeredUnits,cancelledUnits:r.cancelledUnits,totalAmount:r.totalAmount as string|null});
  return {key:[scope.provider,scope.id,row.sale_id].map(encodeURIComponent).join(":"),
    provider:scope.provider,branchCode:scope.branch_code,terminalId:row.terminal_id,cameraId:b.camera_id,zoneId:b.zone_id,
    receivedAt,openedAt:r.openedAt as string|null,revision:row.revision,
    totalAmount:r.totalAmount as string|null,registeredUnits:r.registeredUnits,cancelledUnits:r.cancelledUnits,
    isReversed:r.isReversed,...(fiscalDetails?{fiscalDetails}:{}),evidenceStatus:"not_verified"};
}
