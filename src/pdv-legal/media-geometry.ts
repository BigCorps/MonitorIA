import {pdvModulePolicy} from "./module-policy";
/** Explicit, tenant-scoped display geometry. Source dimensions must match:
 * a genuine portrait camera or a legacy clip must never be guessed anamorphic.
 * Ratios use the observed reference framing, not invented source pixels. */
export type PdvMediaGeometry=Readonly<{sourceAspect:number;displayAspect:number}>;
export function pdvGeometryForScope(metadata:unknown,scope:{cameraId:string;localReceipt?:{moduleId:string}|null}):PdvMediaGeometry|undefined{
 if(!metadata||typeof metadata!=="object"||!scope.localReceipt)return;
 const value=pdvModulePolicy(metadata,scope.localReceipt.moduleId,scope.cameraId)?.pdvMediaGeometry;
 if(!value||typeof value!=="object"||Array.isArray(value))return;
 const p=value as Record<string,unknown>;
 if(p.version!==1||p.enabled!==true||p.cameraId!==scope.cameraId||p.moduleId!==scope.localReceipt.moduleId)return;
 const s=p.sourceAspect,d=p.displayAspect;
 if(typeof s!=="number"||typeof d!=="number"||!Number.isFinite(s)||!Number.isFinite(d)||s<.4||s>2.5||d<.75||d>2.5||d/s<1||d/s>2.5)return;
 return {sourceAspect:s,displayAspect:d};
}
export function pdvDisplayAspect(geometry:PdvMediaGeometry|undefined,width:number,height:number):number|undefined{
 if(!geometry||!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)return;
 return Math.abs(width/height/geometry.sourceAspect-1)<=.015?geometry.displayAspect:undefined;
}
