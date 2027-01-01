/** Candidate 1.1.0: an explicitly opted-in, local-only capture authorization.
 * This object is obtained over the existing authenticated TLS request. It is
 * not a bearer credential and MUST NOT authorize an upload, claim or read.
 * Only a live, in-memory consumer is supported; no persistence/replay on reboot.
 */
export const PRIVATE_CAPTURE_MAX_MS=2*60*60*1000;
type Purpose="onii"|"ordinary";
export type CaptureLeaseScope=Readonly<{
 purpose:Purpose;organizationId:string;agentId:string;cameraId:string;bindingId:string;revision:string;
}>;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const revision=/^[a-f0-9]{64}$/;
export function privateCaptureLeaseOptIn(scope:Pick<CaptureLeaseScope,"purpose"|"organizationId"|"agentId"|"cameraId">,requested:boolean,configured:string|undefined){
 if(!requested||!["onii","ordinary"].includes(scope.purpose))return false;
 if(![scope.organizationId,scope.agentId,scope.cameraId].every(v=>uuid.test(v)))return false;
 const key=[scope.purpose,scope.organizationId,scope.agentId,scope.cameraId].join("/");
 return (configured??"").split(",").map(s=>s.trim()).includes(key);
}
/** Caller must have performed all live entitlement/installation/profile checks.
 * An unknown or expired entitlement end is never eligible. */
export function buildPrivateCaptureLease(scope:CaptureLeaseScope,captureFrom:string,captureUntil:string,nowMs=Date.now()){
 if(!["onii","ordinary"].includes(scope.purpose)||![scope.organizationId,scope.agentId,scope.cameraId,scope.bindingId].every(v=>uuid.test(v))||!revision.test(scope.revision))return null;
 const from=Date.parse(captureFrom),until=Date.parse(captureUntil);
 if(!Number.isSafeInteger(nowMs)||nowMs<=0||!Number.isFinite(from)||!Number.isFinite(until)||from>nowMs||until<=nowMs)return null;
 return {schemaVersion:1 as const,capability:"private_capture_only" as const,scope,
  issuedAtMs:nowMs,expiresAtMs:Math.min(nowMs+PRIVATE_CAPTURE_MAX_MS,until),captureFromMs:from,captureUntilMs:until};
}
