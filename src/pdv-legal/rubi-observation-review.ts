/** Read-only projection of an already authenticated native observation.
 * This is not a visit, quantity, identity or fiscal outcome. */
import {createHash} from "node:crypto";
import {parseRubiObservation,observationEventBounds} from "./rubi-observation-wire";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
export type ReviewScope=Readonly<{scopeDigest:string;organizationId:string;cameraId:string;secondCameraId:string;profileId:string}>;
export type ReviewEvent=Readonly<{id:string;organizationId:string;cameraId:string;profileId:string;profileVersion:number;analysisJobId:string;startedAt:string;endedAt:string}>;
export type ReviewIngestion=Readonly<{analysisJobId:string;agentEventId:string;captureSessionId:string;profileRevision:string;resultAgentEventId:string;startedAt:string;endedAt:string}>;
export type ReviewObservation=Readonly<{eventId:string;startedAt:string;endedAt:string;sampleCount:number;usableSamples:number}>;
export function reviewObservationKey(s:ReviewScope,e:ReviewEvent,i:ReviewIngestion):string|null{
 if(!SHA.test(s.scopeDigest)||![s.organizationId,s.cameraId,s.secondCameraId,s.profileId,e.id,e.analysisJobId,i.agentEventId,i.captureSessionId].every(x=>typeof x==="string"&&UUID.test(x))||
  s.cameraId===s.secondCameraId||e.organizationId!==s.organizationId||e.cameraId!==s.cameraId||e.profileId!==s.profileId||e.analysisJobId!==i.analysisJobId||
  !Number.isSafeInteger(e.profileVersion)||e.profileVersion<1||!SHA.test(i.profileRevision)||i.resultAgentEventId!==i.agentEventId||
  !Number.isFinite(Date.parse(e.startedAt))||!Number.isFinite(Date.parse(e.endedAt))||
  Date.parse(e.startedAt)!==Date.parse(i.startedAt)||Date.parse(e.endedAt)!==Date.parse(i.endedAt)||Date.parse(e.endedAt)<Date.parse(e.startedAt))return null;
 const ref=createHash("sha256").update(s.organizationId+s.cameraId+i.profileRevision+i.agentEventId).digest("hex");
 return "visitas/observacoes/v1/"+s.scopeDigest+"/"+ref+".json";
}
export function reviewObservation(raw:string,s:ReviewScope,e:ReviewEvent,i:ReviewIngestion,now=Date.now()):ReviewObservation|null{
 const key=reviewObservationKey(s,e,i),p=parseRubiObservation(raw,now);
 if(!key||!p||key!=="visitas/observacoes/v1/"+s.scopeDigest+"/"+p.observationRef+".json"||
  p.organizationId!==s.organizationId||p.cameraId!==s.cameraId||p.secondCameraId!==s.secondCameraId||p.profileId!==s.profileId||p.profileVersion!==e.profileVersion||
  p.agentEventId!==i.agentEventId||p.captureSessionId!==i.captureSessionId||p.profileRevision!==i.profileRevision||
  !observationEventBounds(p,e.startedAt,e.endedAt,Date.parse(e.startedAt),now))return null;
 const samples=(JSON.parse(raw) as {samples:unknown[][]}).samples;
 return {eventId:e.id,startedAt:p.startedAt,endedAt:p.endedAt,sampleCount:samples.length,usableSamples:samples.filter(x=>x[3]==="one_usable_zone_sample").length};
}
