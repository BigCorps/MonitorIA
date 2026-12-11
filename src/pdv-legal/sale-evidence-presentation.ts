import {pdvTemporalObservationSchema} from "./temporal-sequence";

/** Labels and descriptions are derived ONLY from the structured, stored
 * OpenAI observation. They are not an extra model call or a fiscal
 * reconciliation. Keep the persisted description under the DB 500-char cap. */
export const LEGACY_PDV_GENERIC_SUMMARY =
  "A câmera identificou possíveis movimentos de objetos durante esta venda. Confira a gravação antes de concluir.";

const categories:Record<string,string>={
  packaged_item:"embalagem",
  bottle_or_can:"garrafa ou lata",
  produce:"produto hortifrúti",
  other_object:"objeto",
  other_merchandise:"mercadoria de outro tipo",
  unknown:"objeto não identificado",
};
const actions:Record<string,string>={
  on_counter:"permaneceu visível sobre o balcão",
  presented:"foi aparentemente apresentado no balcão",
  bagged:"pareceu ser colocado na área de saída",
  returned:"pareceu ter sido devolvido",
  occluded:"ficou possivelmente encoberto",
};
const movementLabels:Record<string,string>={
  on_counter:"Produto possivelmente observado sobre o balcão",
  presented:"Objeto possivelmente apresentado no balcão",
  bagged:"Objeto possivelmente colocado na área de saída",
  returned:"Objeto possivelmente devolvido",
  occluded:"Objeto encoberto durante a movimentação",
};
const uncertaintyLabels:Record<string,string>={
  occlusion:"oclusões",
  fast_motion:"movimentos rápidos",
  unidentified_object:"objetos sem identificação",
  identity_ambiguous:"identificação incerta entre quadros",
  incomplete_trajectory:"trajetórias incompletas",
  insufficient_sequence:"amostragem limitada",
  camera_angle:"ângulo da câmera",
  lighting:"iluminação",
  other:"limitações das imagens",
};
export const OLD_PDV_NARRATIVE_PREFIX =
  "Em imagens amostradas desta venda, a IA sugeriu os seguintes movimentos:";

export function selectPdvRepresentativeFrames<T>(frames:readonly T[]):T[]{
  if(frames.length<=3)return [...frames];
  const last=frames.length-1;
  return [frames[0]!,frames[Math.floor(last/2)]!,frames[last]!];
}

/** Thumbnail only: prefer the intermediate evidence frame, not the clip preview
 * or the initial frame (which often shows an empty checkout). Preserve the
 * full first/middle/last gallery on the detailed sale page. For two frames,
 * use the second; with one, use the available frame. */
export function selectPdvSaleThumbnailFrame<T>(
  frames:readonly T[],
  fallback:T|null=null,
):T|null {
  return frames[Math.floor(frames.length/2)]??fallback;
}

const excludedLabels={phone:"celular",payment_card:"cartão",keys:"chaves",wallet:"carteira",payment_terminal:"maquininha de cartão",receipt:"comprovante",personal_object:"objeto pessoal"} as const;
export function pdvExcludedObjectLabels(kinds:unknown):string[]{
 if(!Array.isArray(kinds))return [];
 return [...new Set(kinds.filter((k):k is keyof typeof excludedLabels=>typeof k==="string"&&Object.prototype.hasOwnProperty.call(excludedLabels,k)))].map(k=>excludedLabels[k]);
}
export function pdvExcludedObjectKinds(raw:unknown,allowedFrameIds?:readonly string[]):string[]{
 const parsed=pdvTemporalObservationSchema.safeParse(raw);if(!parsed.success)return [];
 const allowed=allowedFrameIds?new Set(allowedFrameIds):null;
 return [...new Set((parsed.data.excludedObjects??[]).filter(o=>o.confidence>=.8&&(!allowed||allowed.has(o.evidenceId))).map(o=>o.kind))];
}
export function summarizePdvTemporalObservation(raw:unknown):{
  description:string;movements:string[];
}|null{
  const parsed=pdvTemporalObservationSchema.safeParse(raw);
  if(!parsed.success)return null;
  const observation=parsed.data;
  const tracks=observation.tracks.filter(t=>t.probableClass!=="other_object");
  const movements=[...new Set(tracks.flatMap(track=>
    track.movements.map(movement=>movementLabels[movement.movement]??"Movimento visual incerto"),
  ))].slice(0,8);

  const excluded=pdvExcludedObjectLabels(pdvExcludedObjectKinds(raw));
  const excludedText=excluded.length?" Objetos não comerciais observados e excluídos da contagem: "+excluded.join(", ")+".":"";
  const appearance=observation.sessionActivity==="checkout"?Math.max(0,...(observation.possibleProductSnapshots??[]).map(s=>s.possibleItems)):0;
  const appearanceText=appearance?` Estimativa em um quadro: ${appearance} ${appearance===1?"possível produto visível":"possíveis produtos visíveis"}, sem exigir trajetória. Não é o total da venda.`:"";
  if(!tracks.length&&appearance){
    return {description:"A IA observou possíveis mercadorias pela aparência."+appearanceText+" Confira o vídeo."+excludedText,movements};
  }
  if(!tracks.length){
    return {description:"A IA examinou uma amostra de imagens deste atendimento, mas não encontrou trajetórias de objetos suficientemente claras. Contagem inconclusiva: quantidade não determinada; isso não significa ausência de produtos. Confira o vídeo."+excludedText,movements};
  }

  // Follow each proposed track in its model-provided order; repeated events
  // are presented as a repeated visual suggestion, never an item count.
  const observations=tracks.slice(0,3).map((track,index)=>{
    const category=categories[track.probableClass??"unknown"]??"objeto";
    const types=track.movements.map(m=>m.movement);
    const unique=types.filter((type,i)=>types.indexOf(type)===i);
    const sequence=unique.slice(0,3).map(type=>{
      const sentence=actions[type]??"teve movimentação incerta";
      const repeats=types.filter(t=>t===type).length;
      return repeats>1&&type==="presented"?
        "pareceu ser apresentado no balcão em mais de um momento":sentence;
    });
    const label=index===0?"uma possível trajetória de":index===1?"outra possível trajetória de":"mais uma possível trajetória de";
    return label+" "+category+", na qual o objeto "+sequence.join(" e ");
  });
  const uncertain=observation.uncertainties.slice(0,2)
    .map(u=>uncertaintyLabels[u]??"limitações das imagens");
  const caution=uncertain.length?
    " Há limitações como "+uncertain.join(" e ")+".":" A continuidade entre quadros não é garantida.";
  const intro="Nas imagens amostradas, a IA sugeriu estas observações de produtos e movimentos: ";
  const closing=appearanceText+excludedText+" Isso não confirma quais itens do cupom foram entregues; confira o vídeo.";
  // Never truncate a trajectory in mid-sentence. Keep the two or three full
  // observations which fit together with the mandatory uncertainty/receipt
  // disclaimer, and omit the remainder rather than storing broken prose.
  const selected:string[]=[];
  for(const observationText of observations){
    const next=[...selected,observationText].join("; ");
    if(intro.length+next.length+1+caution.length+closing.length>500)break;
    selected.push(observationText);
  }
  // A compact fallback retains concrete observations when the long narrative
  // would exhaust the 500-character snapshot budget. No additional inference.
  if(!selected.length){
    const kinds=[...new Set(tracks.map(t=>categories[t.probableClass??"unknown"]??"objeto"))];
    const verbs=[...new Set(tracks.flatMap(t=>t.movements.map(m=>({on_counter:"presença no balcão",presented:"apresentação",bagged:"movimento para saída",returned:"possível devolução",occluded:"encobrimento"} as const)[m.movement])))];
    const compact="A IA sugeriu: "+kinds.join(", ")+". Movimentos possíveis: "+verbs.join(", ")+".";
    const shortAppearance=appearance?" Estimativa em um quadro: "+appearance+(appearance===1?" possível produto visível.":" possíveis produtos visíveis."):"";
    const shortExcluded=excluded.length?" Objetos excluídos: "+excluded.join(", ")+".":"";
    const ending=" Confira o vídeo; não confirma o total nem a entrega.";
    const full=compact+shortAppearance+caution+shortExcluded+ending;
    if(full.length<=500)return {description:full,movements};
    const short="A IA sugeriu: "+kinds.join(", ")+". Movimentos possíveis: "+verbs.slice(0,3).join(", ")+".";
    return {description:short+shortAppearance+caution+ending,movements};
  }
  const tracksText=selected.join("; ")+".";
  const omitted=tracks.length-selected.length;
  const extra=omitted>0?" Há outras trajetórias não detalhadas aqui.":"";
  const suffix=intro.length+tracksText.length+caution.length+closing.length+extra.length<=500?extra:"";
  return {
    description:intro+tracksText+caution+suffix+closing,
    movements,
  };
}

/** Candidate-only local results: no model prose, internal labels, confidence percentages,
 * or claim of paid/handed-over items. The published-sale contract is still separate. */
export function describeLocalPdvCandidate(report:{engineRevision?:string;tracks:{candidateCount:number|null;excludedObjects?:unknown};snapshots:{candidateCount:number|null;excludedObjects?:unknown}}):string {
 const valid=(n:number|null)=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0&&n<=100?n:null;
 const first=valid(report.tracks.candidateCount),second=valid(report.snapshots.candidateCount);
 const products=(n:number)=>n===1?"1 possível produto":n+" possíveis produtos";
 const lines:string[]=[];
 if(first!==null)lines.push(report.engineRevision==="hybrid-v3"?"Em um trecho da venda, a análise identificou movimentação de "+products(first)+". A quantidade é parcial; não confirma produtos distintos em todo o vídeo.":"Ao longo da venda, a câmera identificou "+products(first)+".");
 else lines.push("Não foi possível determinar quantos produtos foram movimentados durante a venda.");
 if(second!==null)lines.push("Na segunda conferência, foram estimados "+products(second)+" visíveis ao mesmo tempo no balcão.");
 else lines.push("Não foi possível confirmar a quantidade de produtos visíveis ao mesmo tempo no balcão.");
 if(report.engineRevision==="hybrid-v3"){
  const names:Record<string,string>={phone:"celular",card:"cartão",keys:"chaves",wallet:"carteira",payment_terminal:"maquininha",receipt:"comprovante",personal_object:"objeto pessoal"};
  const excluded=new Set<string>();
  for(const list of [report.tracks.excludedObjects,report.snapshots.excludedObjects]){
   if(!Array.isArray(list))continue;
   for(const item of list)if(item&&typeof item==="object"&&typeof item.kind==="string"&&Object.hasOwn(names,item.kind))excluded.add(names[item.kind]!);
  }
  if(excluded.size)lines.push("A análise indicou objetos não comerciais excluídos: "+[...excluded].join(", ")+".");
 }
 if(first===null||second===null||first!==second||report.engineRevision==="hybrid-v3")lines.push("As imagens precisam de conferência complementar.");
 lines.push("Resultado preliminar. Confira o vídeo; a estimativa não confirma pagamento, entrega ou perda.");
 return lines.join(" ");
}
