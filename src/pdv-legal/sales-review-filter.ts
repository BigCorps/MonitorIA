/**
 * Review filters operate ONLY on the bounded recent fiscal list already
 * authorized by loadPdvMonitoringSales. They never certify fraud or SKU identity.
 * The UI must never label these results as a period-wide audited count.
 */
export type PdvReviewFilter="all"|"difference"|"review"|"missing"|"apparently_ok"|"estimate_review";
export type PdvReviewEvidence=Readonly<{
  status?:"analyzed"|"pending"|"inconclusive";
  videoStatus?:"ready"|"pending"|"incomplete";
  comparison?:Readonly<{status:"possible_difference"|"no_clear_difference"|"inconclusive"}>;
}>;
export function filterRecentPdvSales<T extends {key:string}>(
  sales:readonly T[],visuals:ReadonlyMap<string,PdvReviewEvidence>,review:PdvReviewFilter,
):T[]{
  if(review==="all")return [...sales];
  return sales.filter(sale=>{
    const evidence=visuals.get(sale.key);
    if(review==="difference")return evidence?.comparison?.status==="possible_difference";
    if(review==="estimate_review")return evidence?.videoStatus==="ready"&&evidence.status!=="pending"&&evidence.comparison?.status==="inconclusive";
    if(review==="missing")return !evidence||evidence.videoStatus!=="ready";
    if(review==="apparently_ok")return evidence?.comparison?.status==="no_clear_difference";
    return !evidence||evidence.status!=="analyzed"||evidence.comparison?.status==="inconclusive";
  });
}

/**
 * Server-side "possible inconsistency" pages are already the authoritative
 * candidate set: never discard them again. Their displayed comparison is
 * derived from the SAME persisted estimate that qualified them.
 */
export function pdvServerReviewSales<T extends {key:string}>(sales:readonly T[]):T[]{
  return [...sales];
}
