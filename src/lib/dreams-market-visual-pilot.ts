import type {AnalyzedEvent} from "../contracts/analyzed-event";

// Pilot intentionally limited to the second, externally analyzed camera at Ideal Life.
// Fiscal processing and all existing local ordinary paths remain untouched.
export function isDreamsMarketVisualPilot(organizationId:string,cameraId:string){
 return organizationId==="551ce365-83ed-40b4-9b28-574e0adb228f"&&cameraId==="95e7288a-575b-4921-872e-8300837b93bf";
}
const norm=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const goods=/\b(produt\w*|mercador\w*|embalag\w*|pacot\w*|garraf\w*|lata\w*|biscoit\w*|chocolat\w*|refrigerant\w*|alimento\w*)\b/;
const personal=/\b(celular|telefone|cartao|chave|carteira|dinheiro|documento|oculos)\b/;
const container=/\b(bolso|bolsa|mochila|sacola pessoal|roupa)\b/;
const uncertainty=/\b(nao|sem|possivel|possivelmente|parece|talvez|provavel|incert\w*|oclu\w*|poderia|supost\w*)\b/;
const placement=/\b(coloca\w*|guarda\w*|insere\w*|introduz\w*|enfia\w*|transfere\w*)\b/;
export type MarketGestureScope={organizationId:string;cameraId:string;startedAt:string;frames:readonly {capturedAt:string}[]};
export function guardDreamsMarketConcealment(event:AnalyzedEvent,scope:MarketGestureScope):AnalyzedEvent{
 if(!isDreamsMarketVisualPilot(scope.organizationId,scope.cameraId))return event;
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
