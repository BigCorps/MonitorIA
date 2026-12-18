import {z} from "zod";
import {parseLocalFiscalDetails} from "../pdv/local-fiscal-details";
import {fiscalUnitsComparable} from "./fiscal-quantity";
import type {V4Receipt} from "./local-pdv-v4-receipt";
const uuid=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/);
export const legacyContextConfigSchema=z.object({version:z.literal(1),enabled:z.literal(true),cameraId:uuid,moduleId:uuid,effectiveFrom:z.string().datetime({offset:true})}).strict();
export type LegacyContextConfig=z.infer<typeof legacyContextConfigSchema>;
/** Accept the same strict provider-specific identifiers as temporal ingestion. */
const validContextScope=(branchCode:string,saleId:string,source?:"syndata"|"onii")=>
 (source!=="onii"&&/^[1-9]\d{0,9}$/.test(branchCode)&&/^\d{1,120}$/.test(saleId))||
 (source!=="syndata"&&/^[a-z0-9][a-z0-9_-]{0,29}$/.test(branchCode)&&/^[a-f0-9]{24}$/i.test(saleId));
export const legacyContextJobSchema=z.object({
 key:z.string().min(1).max(300),permit:z.string().regex(/^\d+$/),saleId:z.string().min(1).max(120),terminalId:z.string().regex(/^[1-9]\d{0,9}$/),branchCode:z.string().min(1).max(30),revision:z.number().int().positive(),
 clips:z.array(z.object({id:uuid,hash:digest,digest,part:z.number().int().min(0).max(3),zoneId:uuid}).strict()).min(1).max(4),
}).strict().refine(j=>validContextScope(j.branchCode,j.saleId)&&j.clips.every((c,i)=>c.part===i)&&new Set(j.clips.map(c=>c.id)).size===j.clips.length&&new Set(j.clips.map(c=>c.zoneId)).size===1);
export type LegacyContextJob=z.infer<typeof legacyContextJobSchema>;
/** Only the paid, validated unit-based fiscal details may enter the contextual
 * provider. No payment methods, identifiers, monetary amounts or clock hints
 * are included in the provider payload. */
export function legacyContextReceipt(raw:unknown,scope:{branchCode:string;terminalId:string;saleId:string},revisionDigest:string):V4Receipt|null{
 if(!raw||typeof raw!=="object"||!digest.safeParse(revisionDigest).success)return null;
 const r=raw as Record<string,unknown>;
 if((r.source!=="syndata"&&r.source!=="onii")||!validContextScope(scope.branchCode,scope.saleId,r.source)||r.branchCode!==scope.branchCode||r.terminalId!==scope.terminalId||r.saleId!==scope.saleId||r.hasPaymentRecord!==true||r.isReversed!==false||
 r.cancelledUnits!=="0.000"||typeof r.registeredUnits!=="string"||!/^\d{1,11}\.000$/.test(r.registeredUnits)||typeof r.totalAmount!=="string")return null;
 const registeredUnits=Number(r.registeredUnits);
 if(!Number.isSafeInteger(registeredUnits)||registeredUnits<1||registeredUnits>100)return null;
 const details=parseLocalFiscalDetails(r.fiscalDetails,{registeredUnits:r.registeredUnits,cancelledUnits:r.cancelledUnits,totalAmount:r.totalAmount});
 if(!details?.items?.length||!fiscalUnitsComparable(details)||details.items.some(i=>i.cancelledQuantity!=="0.000"||!/^\d{1,11}\.000$/.test(i.quantity)||Number(i.quantity)<=0))return null;
 return {fiscal:{registeredUnits,cancelledUnits:0,hasPaymentRecord:true,isReversed:false,revision:revisionDigest},items:details.items.map(i=>({name:i.name,quantity:Number(i.quantity),cancelled:false}))};
}
export function legacyContextFrameBudgets(parts:number):number[]{
 if(!Number.isInteger(parts)||parts<1||parts>4)return [];
 return Array.from({length:parts},(_,i)=>Math.floor(12/parts)+(i<12%parts?1:0));
}
