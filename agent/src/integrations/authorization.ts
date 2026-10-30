/** Local capability gate only. The caller must supply an assignment obtained
 * through the existing authenticated server configuration channel. This module
 * neither authenticates a server response nor grants server-side access.
 * Re-evaluate on each capture cycle and after configuration refresh/revocation. */
export type IntegrationCaptureScope=Readonly<{
 organizationId:string;cameraId:string;branchId:string;terminalId:string;zoneId:string;
}>;
export type AuthorizedIntegrationAssignment=IntegrationCaptureScope & Readonly<{
 contractVersion:1;integrationId:string;enabled:true;validFrom:string;expiresAt:string;
 capabilities:readonly ["pdv_temporal_v1"];consentReference:string;maxGapMs:number;
}>;
export type IntegrationCaptureAuthorization=
 | Readonly<{allowed:false;reason:"off"|"assignment_invalid"|"scope_mismatch"|"assignment_expired"|"source_incompatible"}>
 | Readonly<{allowed:true;assignment:AuthorizedIntegrationAssignment}>;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const branch=/^[1-9]\d{0,9}$/;
const terminal=/^[a-f0-9]{12}$/i;
const ref=/^[A-Za-z0-9:_-]{1,120}$/;
const keys=new Set(["contractVersion","integrationId","organizationId","cameraId","branchId","terminalId","zoneId","enabled","validFrom","expiresAt","capabilities","consentReference","maxGapMs"]);
function instant(v:unknown):number {
 return typeof v==="string"&&v.length<=40&&/(?:Z|[+-]\d{2}:\d{2})$/i.test(v)?Date.parse(v):NaN;
}
function scope(v:IntegrationCaptureScope):boolean {
 return uuid.test(v.organizationId)&&uuid.test(v.cameraId)&&uuid.test(v.zoneId)&&branch.test(v.branchId)&&terminal.test(v.terminalId);
}
export function authorizeIntegrationCapture(input:Readonly<{
 enabled?:boolean;
 authenticatedAssignment:unknown;
 expected:IntegrationCaptureScope;
 source:Readonly<{temporalVideo:boolean;maximumGapMs:number}>;
 nowMs?:number;
}>):IntegrationCaptureAuthorization {
 if(input.enabled!==true)return {allowed:false,reason:"off"};
 const now=input.nowMs??Date.now(),value=input.authenticatedAssignment;
 if(!Number.isFinite(now)||!value||typeof value!=="object"||Array.isArray(value))return {allowed:false,reason:"assignment_invalid"};
 const a=value as Record<string,unknown>;
 if(Object.keys(a).some(k=>!keys.has(k))||Object.keys(a).length!==keys.size||a.contractVersion!==1||a.enabled!==true||
    typeof a.integrationId!=="string"||!uuid.test(a.integrationId)||
    typeof a.organizationId!=="string"||typeof a.cameraId!=="string"||typeof a.zoneId!=="string"||
    typeof a.branchId!=="string"||typeof a.terminalId!=="string"||
    typeof a.consentReference!=="string"||!ref.test(a.consentReference)||
    !Array.isArray(a.capabilities)||a.capabilities.length!==1||a.capabilities[0]!=="pdv_temporal_v1"||
    typeof a.maxGapMs!=="number"||!Number.isFinite(a.maxGapMs)||a.maxGapMs<1||a.maxGapMs>1000)
   return {allowed:false,reason:"assignment_invalid"};
 const assignmentScope={organizationId:a.organizationId,cameraId:a.cameraId,zoneId:a.zoneId,branchId:a.branchId,terminalId:a.terminalId};
 if(!scope(assignmentScope))return {allowed:false,reason:"assignment_invalid"};
 if(!scope(input.expected)||a.organizationId.toLowerCase()!==input.expected.organizationId.toLowerCase()||
    a.cameraId.toLowerCase()!==input.expected.cameraId.toLowerCase()||a.zoneId.toLowerCase()!==input.expected.zoneId.toLowerCase()||
    a.branchId!==input.expected.branchId||a.terminalId.toUpperCase()!==input.expected.terminalId.toUpperCase())return {allowed:false,reason:"scope_mismatch"};
 const start=instant(a.validFrom),end=instant(a.expiresAt);
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end-start>86400_000)return {allowed:false,reason:"assignment_invalid"};
 if(now<start||now>=end)return {allowed:false,reason:"assignment_expired"};
 if(input.source.temporalVideo!==true||!Number.isFinite(input.source.maximumGapMs)||input.source.maximumGapMs<1||input.source.maximumGapMs>a.maxGapMs)
   return {allowed:false,reason:"source_incompatible"};
 return {allowed:true,assignment:Object.freeze({contractVersion:1,integrationId:a.integrationId.toLowerCase(),
   organizationId:a.organizationId.toLowerCase(),cameraId:a.cameraId.toLowerCase(),zoneId:a.zoneId.toLowerCase(),branchId:a.branchId,terminalId:a.terminalId.toUpperCase(),
   enabled:true,validFrom:new Date(start).toISOString(),expiresAt:new Date(end).toISOString(),
   capabilities:Object.freeze(["pdv_temporal_v1"] as const),consentReference:a.consentReference,maxGapMs:a.maxGapMs})};
}
