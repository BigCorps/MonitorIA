import {fiscalUnitsComparable} from "./fiscal-quantity";
import type {PdvMonitoringSale} from "./monitoring-sales";
import type {PdvSaleVisualInfo} from "./sale-visual-evidence";

export type SaleCardState="processing"|"compatible"|"difference"|"unverified"|"review_estimate";
export function saleCustomerPresentation(sale:Pick<PdvMonitoringSale,"registeredUnits"|"cancelledUnits"|"hasPaymentRecord"|"isReversed"|"receivedAt"|"fiscalDetails"|"localReceipt">,visual?:Pick<PdvSaleVisualInfo,"status"|"videoStatus"|"comparison"|"localPreview"|"reviewPending">,now=Date.now()){
 const comparable=fiscalUnitsComparable(sale.fiscalDetails);
 const sold=!comparable?null:sale.hasPaymentRecord===true&&!sale.isReversed?sale.registeredUnits:sale.hasPaymentRecord===false&&!sale.isReversed&&sale.registeredUnits===0?0:null;
 const onii=sale.localReceipt?.provider==="onii";
 const make=(state:SaleCardState,title:string,found:number|null,summary:string)=>({state,title:onii&&state==="difference"?"Possível divergência":onii&&state==="compatible"?"Estimativa compatível":title,sold,found,summary});
 const pending=make("processing","Processando",null,"Aguardando a conclusão da conferência das imagens.");
 const estimateReview=(found:number|null,summary:string)=>make("review_estimate","Revisar estimativa",found,summary);
 const ordinary=comparable&&sale.hasPaymentRecord===true&&!sale.isReversed&&sale.cancelledUnits===0;
 const unavailable=make("unverified","Não verificado",null,"As imagens não permitem confirmar a quantidade de produtos. Confira o vídeo quando disponível.");
 // A V2/V3 qualification report is diagnostic, not an official final comparison.
 // Do not surface its intermediate counts or promote a preliminary result.
 if(visual?.localPreview){
  if(visual.localPreview.status==="pending")return pending;
  const final=visual.localPreview.final;
  if(final&&visual.videoStatus==="ready"&&final.fiscal.registeredUnits===sale.registeredUnits&&final.fiscal.cancelledUnits===sale.cancelledUnits&&final.fiscal.hasPaymentRecord===sale.hasPaymentRecord&&final.fiscal.isReversed===(sale.isReversed===true)){
   if(final.state==="unverified"&&ordinary)return estimateReview(final.found,final.summary);
   const title=final.state==="compatible"?"Compatível":final.state==="difference"?"Divergência":final.found!==null?"Revisar estimativa":"Não verificado";
   return make(final.state,title,final.found,final.summary);
  }
  return make("unverified","Não verificado",null,visual.localPreview.status==="inconclusive"?visual.localPreview.description:unavailable.summary);
 }
 // Fiscal exceptions with available evidence are not ordinary unit-count reviews.
 if(visual?.videoStatus==="ready"&&sale.isReversed)return make("unverified","Estorno",null,"Venda estornada no caixa. Confira o vídeo se necessário.");
 if(visual?.videoStatus==="ready"&&!comparable&&!visual.reviewPending)return make("unverified","Medidas diferentes",visual.comparison?.possibleItems??null,"O caixa registra medidas comerciais diferentes; a câmera estima volumes físicos. Confira os itens e o vídeo, sem comparação direta de quantidades.");
 // Wait for every authorized review, including a terminal inconclusive result.
 if(visual?.reviewPending)return pending;
 if(visual?.videoStatus==="incomplete")return make("unverified","Não verificado",null,"A gravação do atendimento está incompleta.");
 if(!visual||visual.status==="pending"||visual.videoStatus==="pending")return now-Date.parse(sale.receivedAt)<86400000?pending:unavailable;
 if(sale.isReversed)return make("unverified","Estorno",null,"Venda estornada no caixa. Confira o vídeo se necessário.");
 // A recorded cancelled zero-unit operation with available visual evidence is
 // a review category, not proof of removal or of an unrecorded checkout visit.
 if(sold===0&&sale.hasPaymentRecord===false&&sale.cancelledUnits>0&&visual.videoStatus==="ready"){
  return make("difference","Divergência",visual.comparison?.possibleItems??null,"Operação cancelada sem compra registrada. Confira o atendimento no vídeo; isso não indica perda.");
 }
 const comparison=visual.comparison;
 if(!comparable&&visual.videoStatus==="ready")return make("unverified","Medidas diferentes",comparison?.possibleItems??null,"O caixa registra medidas comerciais diferentes; a câmera estima volumes físicos. Confira os itens e o vídeo, sem comparação direta de quantidades.");
 if(visual.videoStatus!=="ready"||sold===null)return unavailable;
 if(!comparison)return ordinary?estimateReview(null,unavailable.summary):unavailable;
 if(comparison.status==="possible_difference"&&comparison.possibleItems!==null)return make("difference","Divergência",comparison.possibleItems,comparison.summary);
 if(comparison.status==="no_clear_difference"&&comparison.possibleItems===sold)return make("compatible","Compatível",comparison.possibleItems,comparison.summary);
 return ordinary?estimateReview(comparison.possibleItems??null,comparison.summary||unavailable.summary):make("unverified","Não verificado",comparison.possibleItems??null,comparison.summary||unavailable.summary);
}
