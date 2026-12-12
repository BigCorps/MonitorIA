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
  // A model track is a proposed trajectory, NOT a reliably unique item.
  // If two candidate tracks cite even one identical frame, the evidence alone
  // cannot establish that they are different objects. Treat such tracks as
  // one *conservative candidate group* (including transitive overlaps), not
  // two sale units. This may undercount simultaneous objects in one frame:
  // flag it as limited and leave the receipt and raw AI tracks untouched.
  const candidates:Array<ReadonlySet<string>>=[];
  const candidateIndex=new Map<string,number>();
  const qualifyingEvidence=new Map<string,ReadonlySet<string>>();
  let uncertainTracks=0;
  for(const t of o.tracks){
    const known=t.probableClass!==null&&t.probableClass!=="unknown"&&t.probableClass!=="other_object";
    const seen=t.movements.some(m=>(m.movement==="on_counter"||m.movement==="presented"||m.movement==="bagged")&&m.confidence>=0.5);
    if(known&&seen&&t.confidence>=0.6){
      candidateIndex.set(t.trackId,candidates.length);
      qualifyingEvidence.set(t.trackId,new Set(t.movements.filter(m=>
        (m.movement==="on_counter"||m.movement==="presented"||m.movement==="bagged")&&m.confidence>=0.5
      ).flatMap(m=>m.evidenceIds)));
      candidates.push(new Set(t.movements.flatMap(m=>m.evidenceIds)));
    }else uncertainTracks++;
  }
  const parents=candidates.map((_,i)=>i);
  const root=(index:number):number=>{
    while(parents[index]!==index){
      parents[index]=parents[parents[index]!]!;
      index=parents[index]!;
    }
    return index;
  };
  const firstByFrame=new Map<string,number>();
  for(let i=0;i<candidates.length;i++){
    for(const frame of candidates[i]!){
      const first=firstByFrame.get(frame);
      if(first===undefined)firstByFrame.set(frame,i);
      else parents[root(i)]=root(first);
    }
  }
  // Preserve the legacy deduplication for every observation without explicit
  // corroboration. For an attended checkout, a validated group can establish
  // that several tracks in ONE overlap component are different physical
  // objects. Use only the largest witnessed group in that component; never
  // add overlapping groups or substitute the independent snapshot count.
  const componentCounts=new Map<number,number>();
  for(let i=0;i<candidates.length;i++)componentCounts.set(root(i),1);
  if(o.sessionActivity==="checkout")for(const group of o.distinctTrackGroups??[]){
    const [a,b]=group.evidenceIds;
    if(group.confidence<0.85||!a||!b||a===b||
       new Set(group.trackIds).size!==group.trackIds.length)continue;
    const indices=group.trackIds.map(id=>candidateIndex.get(id));
    if(indices.some(i=>i===undefined)||!group.trackIds.every(id=>{
      const refs=qualifyingEvidence.get(id);
      return refs?.has(a)&&refs.has(b);
    }))continue;
    const component=root(indices[0]!);
    if(!indices.every(i=>root(i!)===component))continue;
    componentCounts.set(component,Math.max(componentCounts.get(component)??1,group.trackIds.length));
  }
  const trajectoryItems=[...componentCounts.values()].reduce((sum,count)=>sum+count,0);
  // A single-frame estimate is a lower-evidence candidate count. Never add
  // it to tracked products, other images, or the independent second count.
  const appearanceItems=o.sessionActivity==="checkout"?Math.max(0,...(o.possibleProductSnapshots??[]).filter(s=>s.confidence>=.75).map(s=>s.possibleItems)):0;
  const possibleItems=Math.max(trajectoryItems,appearanceItems);
  const overlappingTracks=candidates.length-trajectoryItems;
  uncertainTracks+=overlappingTracks;
  const limited=!coverage?.sessionComplete||coverage.maximumGapMs>500||
    o.sessionActivity!=="checkout"||o.uncertainties.length>0||uncertainTracks>0||appearanceItems>trajectoryItems;
  return {possibleItems,uncertainTracks,limited};
}

export type PdvVisualComparison=Readonly<{
  status:"possible_difference"|"no_clear_difference"|"inconclusive";
  title:string;summary:string;possibleItems:number|null;fiscalUnits:number|null;
  recommendVideo:boolean;
  /** The visual estimate is partial (coverage gaps, uncertain tracks). It never proves a difference. */
  partialEvidence?:boolean;
}>;

const unitsLabel=(n:number)=>n===1?"1 unidade registrada":n+" unidades registradas";
const itemsLabel=(n:number)=>n===1?"1 possível produto observado":n+" possíveis produtos observados";

/** A positive visual estimate differing from net fiscal units is a review
 * candidate in either direction. Cancelled items are context, not a tolerance:
 * their presence in the image does not establish that they were returned.
 * Missing/zero visual estimates are not proof of zero merchandise.
 */
export function pdvVisualEstimateDiffersFromFiscal(input:Readonly<{
  possibleItems:number|null|undefined;registeredUnits:number;cancelledUnits:number;
  hasItemCancellation?:boolean;
}>):boolean{
  const {possibleItems,registeredUnits,cancelledUnits}=input;
  if(typeof possibleItems!=="number"||!Number.isSafeInteger(possibleItems)||possibleItems<1||possibleItems>100)return false;
  if(!Number.isSafeInteger(registeredUnits)||registeredUnits<0||registeredUnits>1000)return false;
  if(!Number.isFinite(cancelledUnits)||cancelledUnits<0)return false;
  return possibleItems!==registeredUnits;
}

export function comparePdvSaleItems(input:{
  registeredUnits:number;cancelledUnits:number;possibleItems:number|null;
  limited:boolean;videoReady:boolean;isReversed?:boolean;hasPaymentRecord?:boolean;
  hasItemCancellation?:boolean;
  simultaneousItems?:number|null;
  comparableUnits?:boolean;
}):PdvVisualComparison {
  // registeredUnits is already NET of cancelled item lines at ingestion; never subtract twice.
  if(input.comparableUnits===false)return {status:"inconclusive",title:"Quantidades em medidas diferentes",summary:"O caixa registrou produtos em unidades de medida diferentes. A câmera estima volumes físicos, não metros, peso ou conteúdo de embalagens. Confira os itens e o vídeo; não há comparação direta de quantidades.",possibleItems:input.possibleItems&&input.possibleItems>0?input.possibleItems:null,fiscalUnits:null,recommendVideo:false,partialEvidence:true};
  const net=input.registeredUnits;
  const countValid=Number.isSafeInteger(net)&&net>=0&&net<=1000&&
    Number.isFinite(input.cancelledUnits)&&input.cancelledUnits>=0;
  const fiscalUnits=countValid?net:null;
  const base={possibleItems:input.possibleItems,fiscalUnits};
  if(input.possibleItems===null||!Number.isInteger(input.possibleItems)||input.possibleItems<1||input.possibleItems>100||
    !countValid||input.isReversed||input.hasPaymentRecord===false) {
    return {...base,status:"inconclusive",title:"Conferência ainda não disponível",
      summary:"O caixa tem o registro, mas a câmera não permitiu estimar os itens com segurança.",
      recommendVideo:false};
  }
  // Without the complete sale video a human cannot review the estimate.
  if(!input.videoReady){
    return {...base,status:"inconclusive",title:"Conferência visual parcial",
      summary:`Caixa: ${unitsLabel(net)}. IA: até ${itemsLabel(input.possibleItems)}, mas o vídeo completo da venda ainda não está disponível para revisão.`,
      recommendVideo:false,partialEvidence:true};
  }
  const cancelled=input.hasItemCancellation||input.cancelledUnits>0;
  if(pdvVisualEstimateDiffersFromFiscal({possibleItems:input.possibleItems,registeredUnits:net,
    cancelledUnits:input.cancelledUnits,hasItemCancellation:input.hasItemCancellation})){
    const caveat=input.limited
      ?"A estimativa visual é parcial e não comprova diferença."
      :"A estimativa visual é indicativa e não comprova diferença.";
    return {...base,status:"possible_difference",title:"Possível inconsistência — revisar vídeo",
      summary:`Caixa: ${unitsLabel(net)}. IA: até ${itemsLabel(input.possibleItems)}. ${caveat}`+
        (input.possibleItems<net?" A câmera pode não ter visto todos os itens; isso não indica perda por si só.":"")+
        (cancelled?" A venda tem item cancelado; confira se o produto foi devolvido.":""),
      recommendVideo:true,partialEvidence:input.limited};
  }
  if(!cancelled&&input.simultaneousItems===net&&input.possibleItems===net){
    return {...base,status:"no_clear_difference",title:"Quantidade visível compatível com o caixa",
      summary:`Caixa: ${unitsLabel(net)}. IA: ${itemsLabel(net)} simultaneamente. Sem inconsistência aparente na quantidade visível; não confirma entrega.`,
      recommendVideo:false,partialEvidence:true};
  }
  if(input.limited||input.possibleItems!==net){
    return {...base,status:"inconclusive",title:"Conferência visual parcial",
      summary:`Caixa: ${unitsLabel(net)}. IA: até ${itemsLabel(input.possibleItems)}. As imagens não permitem uma comparação completa.`,
      recommendVideo:false,partialEvidence:true};
  }
  return {...base,status:"no_clear_difference",title:"Sem diferença visual aparente",
    summary:`Caixa: ${unitsLabel(net)}. IA: ${itemsLabel(input.possibleItems)}. Comparação indicativa, não confirmação de entrega.`,
    recommendVideo:false};
}

/** Same estimate for receipt detail, review filter, assistant and daily report.
 * Do not sum parts. Multipart trajectory identities are not comparable; only
 * corroborated simultaneous inventory may contribute across different parts. */
export type PdvEstimatePart=Readonly<{part_index?:number;part_count:number;status:string;analysis_probable_items:number|null;analysis_counter_visible_items?:number|null;analysis_count_limited?:boolean|null}>;
export function pdvReceiptVisualEstimate(parts:readonly PdvEstimatePart[]):Readonly<{possibleItems:number;limited:boolean;simultaneousItems:number|null}>|null{
 const first=parts[0];if(!first||first.part_count<1||first.part_count>8||parts.length!==first.part_count)return null;
 if(parts.some(p=>p.part_count!==first.part_count||p.status!=="ready"))return null;
 const indices=parts.map(p=>p.part_index??(parts.length===1?0:-1));
 if(new Set(indices).size!==parts.length||indices.some(i=>!Number.isInteger(i)||i<0||i>=parts.length))return null;
 const valid=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=1&&n<=100;
 const snapshots=parts.map(p=>p.analysis_counter_visible_items).filter(valid);
 const simultaneousItems=snapshots.length?Math.max(...snapshots):null;
 const trajectory=parts.length===1&&valid(first.analysis_probable_items)?first.analysis_probable_items:null;
 const possibleItems=Math.max(simultaneousItems??0,trajectory??0);
 return possibleItems?{possibleItems,limited:simultaneousItems!==null||parts.length!==1||first.analysis_count_limited!==false,simultaneousItems}:null;
}
