/** Candidate bridge from committed file receipts to the existing fiscal core.
 * Server-only. No database queries, claims, publication or authorization.
 * A future reader MUST obtain the scope and persisted rows from the same
 * authorized tenant/module snapshot, never accept this context from a client.
 */
import {createHash} from "node:crypto";
import {projectModuleSale,type ModuleSale} from "../lib/pdv-module-sales";
import type {CsvFiscalReceipt} from "./csv-daily-adapter";

export type FileReceiptBinding=Readonly<{siteId:string;cameraId:string;zoneId:string;branchCode:string;terminalId:string}>;
export type FileReceiptScope=Readonly<{
 organizationId:string;moduleId:string;enabled:boolean;paused:boolean;approved:boolean;
 moduleRevision:number;profileRevision:number;grants:readonly FileReceiptBinding[];
}>;
// A trusted database read attaches the immutable admitted revision. This is
// fiscal provenance, not a historical camera/entitlement authorization.
type HistoricalAdmission=Readonly<{
 organizationId:string;moduleId:string;moduleRevision:number;profileRevision:number;
 enabled:boolean;paused:boolean;approved:boolean;binding:unknown;
}>;
export type StoredFileReceipt=Readonly<{
 organization_id:string;module_id:string;storage_id:string;branch_code:string;terminal_id:string;
 source_sale_id:string;state:"paid"|"void"|"refunded"|"unpaid";source_closed_at:string;
 module_revision:number;profile_revision:number;binding:unknown;receipt:unknown;historical:unknown;
}>;
export type FileReceiptRef=Readonly<{
 provider:"csv";organizationId:string;moduleId:string;storageId:string;sourceSaleId:string;
 binding:FileReceiptBinding;moduleRevision:number;profileRevision:number;sourceClosedAt:string;
}>;
export type FileReceiptProjection=
 | Readonly<{kind:"fiscal_sale";ref:FileReceiptRef;sale:ModuleSale;evidenceStatus:"not_verified"}>
 | Readonly<{kind:"non_payment_review";ref:FileReceiptRef;state:"void"|"unpaid";evidenceStatus:"not_verified"}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const obj=(x:unknown):x is Record<string,unknown>=>!!x&&typeof x==="object"&&!Array.isArray(x);
const revision=(x:number)=>Number.isSafeInteger(x)&&x>0;
const instant=(x:unknown)=>typeof x==="string"&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(x)&&Number.isFinite(Date.parse(x));
const keys=["siteId","cameraId","zoneId","branchCode","terminalId"] as const;
const sameBinding=(a:FileReceiptBinding,b:unknown)=>obj(b)&&Object.keys(b).length===keys.length&&keys.every(k=>a[k]===b[k]);

export function projectStoredFileReceipt(scope:FileReceiptScope,row:StoredFileReceipt):FileReceiptProjection|null{
 if(!scope.enabled||scope.paused||!scope.approved||!uuid.test(scope.organizationId)||!uuid.test(scope.moduleId)||
    row.organization_id!==scope.organizationId||row.module_id!==scope.moduleId||
    !revision(scope.moduleRevision)||!revision(scope.profileRevision)||
    !revision(row.module_revision)||!revision(row.profile_revision)||
    row.module_revision>scope.moduleRevision||row.profile_revision>scope.profileRevision||
    typeof row.source_sale_id!=="string"||!row.source_sale_id||row.source_sale_id.length>120||
    typeof row.branch_code!=="string"||!row.branch_code||row.branch_code.length>30||
    typeof row.terminal_id!=="string"||!row.terminal_id||row.terminal_id.length>60||
    !["paid","void","refunded","unpaid"].includes(row.state)||!instant(row.source_closed_at))return null;
 const matches=scope.grants.filter(g=>g.branchCode===row.branch_code&&g.terminalId===row.terminal_id);
 if(matches.length!==1)return null;
 const binding=matches[0];
 if(![binding.siteId,binding.cameraId,binding.zoneId].every(x=>uuid.test(x))||!sameBinding(binding,row.binding))return null;
 // Require the exact old admission and current grant across revisions. An
 // old receipt cannot be reinterpreted against a changed terminal or zone.
 if(!obj(row.historical))return null;
 const h=row.historical as unknown as HistoricalAdmission;
 if(h.organizationId!==scope.organizationId||h.moduleId!==scope.moduleId||
    h.moduleRevision!==row.module_revision||h.profileRevision!==row.profile_revision||
    h.enabled!==true||h.paused!==false||h.approved!==true||!sameBinding(binding,h.binding))return null;
 const storageId="csv:"+createHash("sha256").update(JSON.stringify([scope.organizationId,scope.moduleId,"csv",row.branch_code,row.terminal_id,row.source_sale_id]),"utf8").digest("hex");
 if(row.storage_id!==storageId||!obj(row.receipt))return null;
 const r=row.receipt as Partial<CsvFiscalReceipt>;
 const paid=row.state==="paid"||row.state==="refunded";
 if(r.source!=="csv"||r.saleId!==row.source_sale_id||r.branchCode!==row.branch_code||r.terminalId!==row.terminal_id||
    r.hasPaymentRecord!==paid||r.isReversed!==(row.state==="refunded")||
    (paid?(!instant(r.receivedAt)||Date.parse(r.receivedAt!)!==Date.parse(row.source_closed_at)):r.receivedAt!==null)||
    (r.openedAt!==null&&(!instant(r.openedAt)||Date.parse(r.openedAt!)>Date.parse(row.source_closed_at)))||
    (row.state==="refunded"?(!instant(r.reversedAt)||Date.parse(r.reversedAt!)<Date.parse(row.source_closed_at)):r.reversedAt!==null))return null;
 const ref:FileReceiptRef={provider:"csv",organizationId:scope.organizationId,moduleId:scope.moduleId,storageId,sourceSaleId:row.source_sale_id,
  binding:{...binding},moduleRevision:row.module_revision,profileRevision:row.profile_revision,sourceClosedAt:new Date(row.source_closed_at).toISOString()};
 // A declined/void transaction is never projected into the paid sales list,
 // even when the ERP exported positive basket quantities and amounts.
 if(row.state==="void"||row.state==="unpaid")return {kind:"non_payment_review",ref,state:row.state,evidenceStatus:"not_verified"};
 // Reuse the existing normalized fiscal projection and its fiscal detail
 // reconciliation, not a second sales engine. Staged rows are immutable:
 // receipt revision is 1, separate from module/profile configuration revision.
 const sale=projectModuleSale({id:scope.moduleId,provider:"csv",branch_code:row.branch_code},
  {module_id:scope.moduleId,sale_id:row.source_sale_id,terminal_id:row.terminal_id,revision:1,receipt:row.receipt},
  [{module_id:scope.moduleId,terminal_id:row.terminal_id,camera_id:binding.cameraId,zone_id:binding.zoneId}]);
 if(!sale||r.fiscalDetails!==undefined&&!sale.fiscalDetails||
    r.hasItemCancellation!==(Number(sale.cancelledUnits)>0))return null;
 // The shared local bridge key uses the sale ID. Use the scoped storage
 // identity here to prevent identical vendor IDs from colliding across terminals.
 return {kind:"fiscal_sale",ref,sale:{...sale,key:["csv",scope.moduleId,storageId].map(encodeURIComponent).join(":")},evidenceStatus:"not_verified"};
}
