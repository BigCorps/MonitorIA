/** Deterministic interpretation of persisted, receipt-scoped visual facts.
 * Never upgrades uncertain tracks into counted products or changes the original analysis.
 * No model call, external request or database mutation. */
export type SupplementaryReview=Readonly<{
 status:"partial"|"review"|"insufficient"|"unavailable";title:string;summary:string;
}>;
export type SupplementaryPart=Readonly<{
 status:string;analysis_state:string;analysis_summary?:string|null;
 analysis_movements?:unknown;analysis_uncertain_tracks?:number|null;
 analysis_probable_items?:number|null;analysis_counter_visible_items?:number|null;
}>;
export function interpretStoredSale(input:Readonly<{
 parts:readonly SupplementaryPart[];videoReady:boolean;registeredUnits:number;
 hasItemCancellation:boolean;cancelledUnits:number;possibleItems:number|null;
}>):SupplementaryReview|null{
 const {parts,videoReady,registeredUnits,hasItemCancellation,cancelledUnits,possibleItems}=input;
 if(possibleItems!==null&&possibleItems>0)return null; // existing comparison is canonical
 if(!videoReady)return {status:"unavailable",title:"Evidência visual incompleta",summary:"O registro fiscal está disponível, mas a gravação completa não está disponível para conferência. Não é possível concluir sobre os produtos."};
 const analyzed=parts.filter(p=>p.status==="ready"&&p.analysis_state==="analyzed");
 if(!parts.length||analyzed.length!==parts.length)return {status:"unavailable",title:"Análise visual não concluída",summary:"Há gravação da venda, mas a análise automática não foi concluída em todas as partes. Confira o vídeo; a quantidade visual permanece indisponível."};
 const movement=analyzed.some(p=>Array.isArray(p.analysis_movements)&&p.analysis_movements.some(m=>typeof m==="string"&&/produto possivelmente observado|objeto possivelmente apresentado|objeto encoberto|produto possivelmente/i.test(m)));
 const uncertain=analyzed.some(p=>typeof p.analysis_uncertain_tracks==="number"&&p.analysis_uncertain_tracks>0);
 const cancelled=hasItemCancellation||cancelledUnits>0;
 const fiscal=Number.isFinite(registeredUnits)?registeredUnits+" unidade(s) registrada(s) no caixa. ":"";
 if(cancelled&&(movement||uncertain))return {status:"review",title:"Revisar produto cancelado",summary:fiscal+"Há observações de possíveis objetos ou produtos, mas sem contagem segura. Não foi possível verificar se o item cancelado foi devolvido. Confira a gravação."};
 if(movement||uncertain)return {status:registeredUnits>1?"review":"partial",title:registeredUnits>1?"Revisão complementar recomendada":"Movimentação visual parcialmente identificada",summary:fiscal+"A análise registrou possíveis movimentos ou trajetórias de objetos, mas não conseguiu determinar a quantidade de mercadorias. "+(uncertain?"As trajetórias incertas não equivalem a produtos distintos. ":"")+"Não é possível confirmar correspondência com o cupom."};
 return {status:"insufficient",title:"Análise sem identificação de produtos",summary:fiscal+"A análise foi realizada, mas não identificou movimentos de mercadorias com clareza. Isso não significa ausência de produtos. Confira o vídeo se precisar esclarecer a compra."};
}
