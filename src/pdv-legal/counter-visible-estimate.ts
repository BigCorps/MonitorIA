import {pdvTemporalObservationSchema} from "./temporal-sequence";
/** Independent static estimate: two separate cited frames with the same count.
 * Never add observations across frames, clips or trajectories.
 */
export function estimateSimultaneouslyVisibleItems(raw:unknown,allowedFrameIds:readonly string[]):number|null{
 const parsed=pdvTemporalObservationSchema.safeParse(raw);
 if(!parsed.success||parsed.data.sessionActivity!=="checkout")return null;
 const allowed=new Set(allowedFrameIds), counts=new Map<number,Set<string>>(), seen=new Set<string>();
 for(const snapshot of parsed.data.counterSnapshots??[]){
  if(!allowed.has(snapshot.evidenceId)||seen.has(snapshot.evidenceId))return null;
  seen.add(snapshot.evidenceId);
  if(snapshot.confidence<.8)continue;
  const group=counts.get(snapshot.visibleItems)??new Set<string>();
  group.add(snapshot.evidenceId);counts.set(snapshot.visibleItems,group);
 }
 const supported=[...counts.entries()].filter(([,ids])=>ids.size>=2).map(([n])=>n);
 return supported.length?Math.max(...supported):null;
}
export function maximumVisibleEstimate(parts:readonly (number|null|undefined)[]):number|null{
 const counts=parts.filter((v):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=1&&v<=100);
 return counts.length?Math.max(...counts):null;
}
