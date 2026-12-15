// Presentation only: an authenticated, locally qualified visual review is
// not a fiscal mismatch, a human verdict, or a finding of theft.
export function marketEventPresentation(event:{
 tags:readonly string[];eventType:string;requiresReview:boolean;
 humanVerdict:string|null;confidence:number;
},options:{processing?:boolean;checkoutActivity?:boolean;linkedSale?:boolean}={}){
 if(options.processing||options.checkoutActivity||options.linkedSale||
    event.humanVerdict!==null||!event.requiresReview||!Number.isFinite(event.confidence)||event.confidence<=0||
    event.eventType!=="unusual_activity"||!event.tags.includes("market_local_evidence")||
    !event.tags.includes("market_concealment_review")||
    event.tags.includes("market_gesture_unverified")||event.tags.includes("market_concealment_candidate"))return null;
 return {title:"Situação adversa",status:"Divergência visual · revisar",
  note:"Possível movimentação de mercadoria para recipiente pessoal. Confira as evidências e o contexto fiscal. Não comprova furto nem falta de pagamento."} as const;
}
