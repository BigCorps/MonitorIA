import {pdvTemporalObservationSchema} from "./temporal-sequence";

/** Probable visual *trajectories*, not certified merchandise or individual SKUs.
 * This function never issues an AI request or uses receipt item names.
 */
export type PdvCandidateCount=Readonly<{
  possibleItems:number;
  uncertainTracks:number;
  limited:boolean;
}>;
export function countProbablePdvItems(
  raw:unknown,
  coverage:{sessionComplete:boolean;maximumGapMs:number}|null|undefined,
):PdvCandidateCount|null {
  const parsed=pdvTemporalObservationSchema.safeParse(raw);
  if(!parsed.success)return null;
  const o=parsed.data;
  if(new Set(o.tracks.map(t=>t.trackId)).size!==o.tracks.length)return null;
  let possibleItems=0;
  let uncertainTracks=0;
  for(const t of o.tracks){
    // Count distinct visible items once per track, even when they stayed still.
    // A static observation requires 2 independent frame citations in the schema.
    // Unknown and low-confidence products remain excluded.
    const known=t.probableClass!==null&&t.probableClass!=="unknown"&&t.probableClass!=="other_object";
    const seen=t.movements.some(m=>(m.movement==="on_counter"||m.movement==="presented"||m.movement==="bagged")&&m.confidence>=0.5);
    if(known&&seen&&t.confidence>=0.6)possibleItems++;
    else uncertainTracks++;
  }
  const limited=!coverage?.sessionComplete||coverage.maximumGapMs>500||
    o.sessionActivity!=="checkout"||o.uncertainties.length>0||uncertainTracks>0;
  return {possibleItems,uncertainTracks,limited};
}

export type PdvVisualComparison=Readonly<{
  status:"possible_difference"|"no_clear_difference"|"inconclusive";
  title:string;summary:string;possibleItems:number|null;fiscalUnits:number|null;
  recommendVideo:boolean;
}>;
export function comparePdvSaleItems(input:{
  registeredUnits:number;cancelledUnits:number;possibleItems:number|null;
  limited:boolean;videoReady:boolean;isReversed?:boolean;hasPaymentRecord?:boolean;
}):PdvVisualComparison {
  // registeredUnits is already NET of cancelled item lines at ingestion; never subtract twice.
  const net=input.registeredUnits;
  const countValid=Number.isSafeInteger(net)&&net>=0&&net<=1000&&
    Number.isFinite(input.cancelledUnits)&&input.cancelledUnits>=0;
  const fiscalUnits=countValid?net:null;
  const base={possibleItems:input.possibleItems,fiscalUnits};
  if(input.possibleItems===null||!Number.isInteger(input.possibleItems)||input.possibleItems<0||
    !countValid||input.isReversed||input.hasPaymentRecord===false) {
    return {...base,status:"inconclusive",title:"Conferência ainda não disponível",
      summary:"O caixa tem o registro, mas a câmera não permitiu estimar os itens com segurança.",
      recommendVideo:false};
  }
  if(input.limited||!input.videoReady) {
    return {...base,status:"inconclusive",title:"Conferência visual parcial",
      summary:`Caixa: ${net} unidade(s). IA observou até ${input.possibleItems} possível(is) produto(s), mas as imagens não permitem comparar com segurança.`,
      recommendVideo:false};
  }
  if(input.possibleItems!==net){
    return {...base,status:"possible_difference",title:"Possível diferença — revisar",
      summary:`Caixa: ${net} unidade(s). IA: ${input.possibleItems} possível(is) produto(s). Confira o vídeo antes de concluir.`,
      recommendVideo:true};
  }
  return {...base,status:"no_clear_difference",title:"Sem diferença visual aparente",
    summary:`Caixa: ${net} unidade(s). IA: ${input.possibleItems} possível(is) produto(s). Comparação indicativa, não confirmação de entrega.`,
    recommendVideo:false};
}
