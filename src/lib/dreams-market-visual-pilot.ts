import type {AnalyzedEvent} from "../contracts/analyzed-event";

// Legacy pilot identity; additional cameras require explicit profile configuration.
// Fiscal processing and existing local ordinary paths remain untouched.
export function isDreamsMarketVisualPilot(organizationId:string,cameraId:string){
 return organizationId==="551ce365-83ed-40b4-9b28-574e0adb228f"&&cameraId==="95e7288a-575b-4921-872e-8300837b93bf";
}
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const goods=/\b(produt\w*|mercador\w*|embalag\w*|pacot\w*|garraf\w*|lata\w*|biscoit\w*|chocolat\w*|refrigerant\w*|alimento\w*)\b/;
const personal=/\b(celular|telefone|cartao|chave|carteira|dinheiro|documento|oculos)\b/;
const container=/\b(bolso|bolsa|mochila|sacola pessoal|roupa)\b/;
const uncertainty=/\b(nao|sem|possivel|possivelmente|parece|talvez|provavel|incert\w*|oclu\w*|poderia|supost\w*)\b/;
const placement=/\b(coloca\w*|guarda\w*|insere\w*|introduz\w*|enfia\w*|transfere\w*)\b/;
export const MARKET_JOURNEY_GOAL="Prevenção de perdas — trajetória de clientes";
export type MarketVisualProfile={cameraId:string;monitoringGoals:readonly string[];zones:readonly {id:string;type:string;personRoleHint?:string}[]};
export type MarketAccessZones={accessZoneIds:readonly string[];interiorZoneIds:readonly string[]};
// Availability is generic, activation is explicit. Never infer an entrance from
// a checkout, an ignore zone or the camera name. The existing Ideal Life access
// remains an explicit exception because its confirmed access is an ignore zone.
export function resolveMarketVisualScope(organizationId:string,cameraId:string,profile?:MarketVisualProfile):MarketAccessZones|null{
 if(isDreamsMarketVisualPilot(organizationId,cameraId))return {accessZoneIds:[IDEAL_ACCESS_ZONE],interiorZoneIds:IDEAL_INTERIOR_ZONES};
 if(!profile||profile.cameraId!==cameraId||!profile.monitoringGoals.some(g=>norm(g.trim())===norm(MARKET_JOURNEY_GOAL)))return null;
 const accessZoneIds=[...new Set(profile.zones.filter(z=>z.type==="entry"||z.type==="exit").map(z=>z.id))];
 const interiorZoneIds=[...new Set(profile.zones.filter(z=>z.type==="general"&&(z.personRoleHint==="customer"||z.personRoleHint==="shared")&&!accessZoneIds.includes(z.id)).map(z=>z.id))];
 return accessZoneIds.length&&interiorZoneIds.length?{accessZoneIds,interiorZoneIds}:null;
}
export type MarketGestureScope={organizationId:string;cameraId:string;startedAt:string;frames:readonly {capturedAt:string}[];profile?:MarketVisualProfile};
export function guardDreamsMarketConcealment(event:AnalyzedEvent,scope:MarketGestureScope):AnalyzedEvent{
 if(!resolveMarketVisualScope(scope.organizationId,scope.cameraId,scope.profile))return event;
 const candidate=event.tags.includes("market_concealment_candidate");
 if(!candidate)return event;
 const start=Date.parse(scope.startedAt);
 const offsets=[...new Set(scope.frames.map(f=>(Date.parse(f.capturedAt)-start)/1000).filter(Number.isFinite))].sort((a,b)=>a-b);
 const near=(seconds:number)=>offsets.some(t=>Math.abs(t-seconds)<=1.5);
 const good=(s:string)=>goods.test(norm(s))&&!personal.test(norm(s))&&!uncertainty.test(norm(s));
 const persons=event.people.filter(p=>p.localTrackId&&p.confidence>=.75);
 const objects=event.objects.filter(o=>o.localTrackId&&o.confidence>=.75&&!personal.test(norm(o.label)));
 const relations=event.entityRelations.filter(r=>r.subjectType==="person"&&r.objectType==="object"&&r.confidence>=.8&&near(r.offsetSeconds)&&persons.some(p=>p.localTrackId===r.subjectTrackId)&&objects.some(o=>o.localTrackId===r.objectTrackId)&&good(r.description));
 const action=offsets.length>=3?relations.find(r=>r.relationType==="places"&&container.test(norm(r.description))&&placement.test(norm(r.description))&&relations.some(p=>["removes","carries"].includes(p.relationType)&&p.subjectTrackId===r.subjectTrackId&&p.objectTrackId===r.objectTrackId&&r.offsetSeconds-p.offsetSeconds>=2)&&event.observations.some(o=>o.confidence>=.8&&near(o.offsetSeconds)&&Math.abs(o.offsetSeconds-r.offsetSeconds)<=1.5&&good(o.description)&&container.test(norm(o.description))&&placement.test(norm(o.description)))):undefined;
 const tags=event.tags.filter(t=>t!=="market_concealment_candidate");
 if(!action){
  // The prompt's candidate is not evidence. Do not invent a theft or erase
  // other structured observations; keep an explicitly inconclusive record.
  return {...event,primaryEventType:"scene_change",headline:"Movimentação de produto não confirmada",summary:"As imagens não permitem confirmar a transferência de mercadoria para um recipiente pessoal. Confira as evidências disponíveis; não há conclusão sobre pagamento.",requiresReview:true,confidence:Math.min(event.confidence,.49),tags:[...new Set([...tags,"market_gesture_unverified"])],reviewReasons:[...new Set([...event.reviewReasons,"market_gesture_insufficient_evidence"])]};
 }
 return {...event,primaryEventType:"unusual_activity",headline:"Possível colocação de produto em bolso ou bolsa",summary:action.description+" A sequência visual sugere manuseio de mercadoria; confira o vídeo e o registro de pagamento. Isso não comprova furto.",requiresReview:true,tags:[...new Set([...tags,"market_concealment_review"])],reviewReasons:[...new Set([...event.reviewReasons,"market_concealment_requires_review"])]};
}

// Zone 6 is both the access reference and an exterior exclusion region.
// Never count occupancy there alone. Require a visible traversal with an
// interior position for the same temporary track, on distinct captured frames.
export const IDEAL_ACCESS_ZONE="db430466-c87b-4e12-9fde-651ad0506d5e";
export const IDEAL_INTERIOR_ZONES=["56ec5efa-9347-4630-b4b6-28bbdcc9dc7c","85508045-7bf1-42f1-9502-f93efe265593","77209478-4f47-4d28-b953-3836f710ca8f"] as const;
export function guardDreamsMarketAccess(event:AnalyzedEvent,scope:MarketGestureScope):AnalyzedEvent{
 const configuration=resolveMarketVisualScope(scope.organizationId,scope.cameraId,scope.profile);
 if(!configuration)return event;
 const tags=event.tags.filter(t=>!["market_access_entry_observed","market_access_exit_observed","market_access_roundtrip_observed"].includes(t));
 const start=Date.parse(scope.startedAt);
 const frames=[...new Set(scope.frames.map(f=>(Date.parse(f.capturedAt)-start)/1000).filter(Number.isFinite))];
 const near=(t:number)=>Number.isFinite(t)&&frames.some(x=>Math.abs(x-t)<=1.5);
 const trackIds=new Set(event.people.filter(p=>p.localTrackId&&p.confidence>=.75).map(p=>p.localTrackId));
 const relations=event.entityRelations.filter(r=>r.subjectType==="person"&&r.objectType==="zone"&&r.confidence>=.8&&trackIds.has(r.subjectTrackId)&&near(r.offsetSeconds)&&!uncertainty.test(norm(r.description))&&r.objectTrackId&&r.zoneIds.includes(r.objectTrackId));
 const inside=relations.filter(r=>r.relationType==="occupies"&&configuration.interiorZoneIds.some(z=>z===r.objectTrackId));
 const entry=relations.filter(r=>r.relationType==="enters"&&configuration.accessZoneIds.some(z=>z===r.objectTrackId)&&inside.some(i=>i.subjectTrackId===r.subjectTrackId&&i.offsetSeconds-r.offsetSeconds>=2&&frames.some(a=>Math.abs(a-r.offsetSeconds)<=1.5&&frames.some(b=>b>a&&Math.abs(b-i.offsetSeconds)<=1.5))));
 const exit=relations.filter(r=>r.relationType==="exits"&&configuration.accessZoneIds.some(z=>z===r.objectTrackId)&&inside.some(i=>i.subjectTrackId===r.subjectTrackId&&r.offsetSeconds-i.offsetSeconds>=2&&frames.some(a=>Math.abs(a-i.offsetSeconds)<=1.5&&frames.some(b=>b>a&&Math.abs(b-r.offsetSeconds)<=1.5))));
 const roundtrip=entry.some(e=>exit.some(x=>e.subjectTrackId===x.subjectTrackId&&x.offsetSeconds-e.offsetSeconds>=4&&inside.some(i=>i.subjectTrackId===e.subjectTrackId&&i.offsetSeconds>=e.offsetSeconds+2&&i.offsetSeconds<=x.offsetSeconds-2)&&frames.length>=3));
 if(entry.length)tags.push("market_access_entry_observed");
 if(exit.length)tags.push("market_access_exit_observed");
 if(roundtrip)tags.push("market_access_roundtrip_observed");
 // Do not suppress unrelated normal events or replace the merchandise review.
 // Never publish an access classification merely because the model proposed it.
 if(!entry.length&&!exit.length&&(event.primaryEventType==="person_entered"||event.primaryEventType==="person_exited")){
  return {...event,tags,primaryEventType:"scene_change",headline:"Deslocamento próximo ao acesso",summary:"Movimentação observada, sem sequência suficiente para confirmar entrada ou saída da loja."};
 }
 if((entry.length||exit.length)&&event.primaryEventType==="no_relevant_change"){
  return {...event,tags,primaryEventType:roundtrip?"other":entry.length?"person_entered":"person_exited",headline:roundtrip?"Passagem pelo acesso e interior observada":entry.length?"Possível entrada na loja":"Possível saída da loja",summary:"Sequência entre o acesso lateral e a circulação interna observada nos quadros. A jornada e o contexto fiscal precisam de conferência."};
 }
 return {...event,tags};
}

// Only the authenticated local ordinary bridge may certify this provenance.
// Worker tags are claims, not trusted publication decisions.
export function qualifyLocalMarketEvent(event:AnalyzedEvent,scope:MarketGestureScope&{
 resolution:"local"|"background"|"qwen"|"inconclusive";
 gaps:readonly string[];
 anchors:readonly {frameId:string;capturedAt:string;sha256:string}[];
}):AnalyzedEvent{
 if(!resolveMarketVisualScope(scope.organizationId,scope.cameraId,scope.profile))return event;
 const candidate=event.tags.includes("market_concealment_candidate");
 const tags=event.tags.filter(t=>!t.startsWith("market_access_")&&!["market_concealment_candidate","market_concealment_review","market_gesture_unverified","market_local_evidence"].includes(t));
 const clean={...event,tags};
 if(scope.resolution==="background"||scope.resolution==="inconclusive"||scope.gaps.length)return clean;
 const anchors=scope.anchors.filter(a=>Number.isFinite(Date.parse(a.capturedAt)));
 if(new Set(anchors.map(a=>a.frameId)).size!==anchors.length||new Set(anchors.map(a=>a.sha256)).size!==anchors.length||new Set(anchors.map(a=>Date.parse(a.capturedAt))).size!==anchors.length||anchors.length<2)return clean;
 const evidenceScope={...scope,frames:anchors};
 let result=guardDreamsMarketAccess(clean,evidenceScope);
 if(candidate&&scope.resolution==="qwen"&&anchors.length>=3){
  result=guardDreamsMarketConcealment({...result,tags:[...result.tags,"market_concealment_candidate"]},evidenceScope);
 }
 return {...result,tags:[...new Set([...result.tags,"market_local_evidence"])]};
}
