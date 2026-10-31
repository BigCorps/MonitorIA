import {pdvTemporalSequenceSchema,type PdvTemporalSequence} from './temporal-sequence';
import {verifiedTemporalClock,type CurrentTemporalReconciliation} from './temporal-reconciliation';
import {parseTemporalZone} from './temporal-zone';
export type CrossZoneWindow=Readonly<{sequence:unknown;frames:unknown;timing:unknown;zone:{profileId:string;zoneId:string;polygon:unknown}} >;
export type CrossZoneRead=Readonly<{peers:readonly CrossZoneWindow[];multipleBindings:boolean;snapshot:'non_atomic'|'atomic'}>;
export type CrossZoneAssessment=Readonly<{
 version:1;status:'no_related_window'|'review_required';reason:'no_peers'|'time_separated'|'unverified_timing'|'overlapping_or_adjacent'|'invalid_context'|'unavailable';
 identityEstablished:false;unitsComparable:false;mergeTracks:false;peerSessionIds:readonly string[];
}>;
/** Contextual time only. Even calibrated adjacent windows are NOT proof that a
 * person/object crossed zones. No appearance/proximity score, face or track-ID
 * matching is accepted. The records must be loaded/authorized by the server. */
export function assessCrossZoneContinuity(current:CrossZoneWindow,peers:readonly CrossZoneWindow[]|null,now=Date.now()):CrossZoneAssessment{
 const result=(reason:CrossZoneAssessment['reason'],ids:readonly string[]=[]):CrossZoneAssessment=>({version:1,status:reason==='no_peers'||reason==='time_separated'?'no_related_window':'review_required',reason,identityEstablished:false,unitsComparable:false,mergeTracks:false,peerSessionIds:ids});
 if(!peers)return result('unavailable');
 if(!Array.isArray(peers)||peers.length>8)return result('invalid_context');
 try{
  const c=pdvTemporalSequenceSchema.parse(current.sequence);
  const zone=parseTemporalZone(current.zone.profileId,current.zone.zoneId,current.zone.polygon);
  if(zone.context.zoneId!==c.zoneId)return result('invalid_context');
  if(!peers.length)return result('no_peers');
  const seen=new Set<string>();const parsed:{window:CrossZoneWindow;sequence:PdvTemporalSequence}[]=[];
  for(const p of peers){const sequence=pdvTemporalSequenceSchema.parse(p.sequence);if(sequence.organizationId!==c.organizationId||sequence.cameraId!==c.cameraId||sequence.branchId!==c.branchId||sequence.zoneId===c.zoneId||sequence.terminalId===c.terminalId||sequence.sessionId===c.sessionId||seen.has(sequence.sessionId))return result('invalid_context');const pz=parseTemporalZone(p.zone.profileId,p.zone.zoneId,p.zone.polygon);if(pz.context.profileId!==zone.context.profileId||pz.context.zoneId!==sequence.zoneId)return result('invalid_context');seen.add(sequence.sessionId);parsed.push({window:p,sequence});}
  const clock=verifiedTemporalClock(c,current.frames,current.timing,zone.context,now);
  const ids=[...seen].sort();if(!clock)return result('unverified_timing',ids);
  for(const p of parsed){const pz=parseTemporalZone(p.window.zone.profileId,p.window.zone.zoneId,p.window.zone.polygon),time=verifiedTemporalClock(p.sequence,p.window.frames,p.window.timing,pz.context,now);if(!time)return result('unverified_timing',ids);
   // Conservative temporal adjacency includes uncertainty; it establishes no
   // transfer, sale attribution, identity or count across independent ROIs.
   const uncertainty=Math.max(clock.sequence.clock.uncertaintyMs??1000,time.sequence.clock.uncertaintyMs??1000),margin=5000+2*uncertainty;
   if(Date.parse(time.sequence.startedAt)<=Date.parse(clock.sequence.endedAt)+margin&&Date.parse(time.sequence.endedAt)>=Date.parse(clock.sequence.startedAt)-margin)return result('overlapping_or_adjacent',ids);
  }
  return result('time_separated',ids);
 }catch{return result('invalid_context');}
}

/** Also used by dashboard revalidation: old stored quantitative diagnostics
 * cannot bypass this guard through the pure same-terminal recomputation path. */
export function restrictCrossZoneReconciliation(result:CurrentTemporalReconciliation,current:CrossZoneWindow,snapshot:CrossZoneRead|null,now=Date.now()):CurrentTemporalReconciliation{
 const assessment=assessCrossZoneContinuity(current,snapshot?.peers??null,now);
 return !snapshot||snapshot.snapshot!=='atomic'||snapshot.multipleBindings||assessment.status==='review_required'?{...result,status:'inconclusive',reason:'ambiguous',candidateSaleKey:null,registeredUnits:null,observedUnits:null,difference:null}:result;
}

/** Only the service-only v2 RPC supplies this marker. Browser/Agent claims are
 * never passed here as an authorization decision. */
export function atomicCrossZoneRead(raw:unknown,current:PdvTemporalSequence):CrossZoneRead|null{
 if(!raw||typeof raw!=='object')return null;const r=raw as Record<string,unknown>;
 if(r.version!==1||r.snapshot!=='atomic'||typeof r.multipleBindings!=='boolean'||!Array.isArray(r.bindings)||r.bindings.length<1||r.bindings.length>4||!Array.isArray(r.peers)||r.peers.length>8||r.multipleBindings!==(r.bindings.length>1))return null;
 const bindings=r.bindings as Record<string,unknown>[];if(bindings.some(b=>b.organizationId!==current.organizationId||b.cameraId!==current.cameraId)||bindings.filter(b=>b.zoneId===current.zoneId&&b.branchId===current.branchId&&b.terminalId===current.terminalId&&b.status==='draft').length!==1)return null;
 return {peers:r.peers as CrossZoneWindow[],multipleBindings:r.multipleBindings,snapshot:'atomic'};
}
