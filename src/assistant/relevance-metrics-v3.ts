/** Ranking metrics keep every human-labelled relevant item in the full denominator. */
export type RankedRelevanceCase = { expected: string[]; selected: string[]; skipped?: boolean };
export function relevanceMetrics(cases: RankedRelevanceCase[], k: number) {
  if (!Number.isInteger(k) || k < 1) throw new Error("invalid_relevance_k");
  let hits=0,retrieved=0,goldEligible=0,goldAll=0,capacityEligible=0,capacityAll=0,emptyFalsePositives=0,skipped=0;
  const macro: number[]=[];
  for (const q of cases) {
    const expected=new Set(q.expected);
    goldAll+=expected.size;capacityAll+=Math.min(k,expected.size);
    if(q.skipped){skipped++;continue;}
    goldEligible+=expected.size;capacityEligible+=Math.min(k,expected.size);
    const selected=[...new Set(q.selected)].slice(0,k);
    const found=selected.filter(id=>expected.has(id)).length;
    hits+=found;retrieved+=selected.length;
    if(expected.size)macro.push(found/expected.size);else emptyFalsePositives+=selected.length;
  }
  return {k,evaluated:cases.length-skipped,skipped,truePositives:hits,retrieved,goldEligible,goldAll,
    precision:retrieved?hits/retrieved:null,recallEligible:goldEligible?hits/goldEligible:null,
    semanticRecallAll:goldAll?hits/goldAll:null,
    attainableRecallAtK:capacityEligible?hits/capacityEligible:null,
    capacityEligible,capacityAll,recallEligibleCeiling:goldEligible?capacityEligible/goldEligible:null,
    unavoidableTopKMisses:goldEligible-capacityEligible,
    macroRecallEligible:macro.length?macro.reduce((a,b)=>a+b,0)/macro.length:null,
    falsePositives:retrieved-hits,emptyFalsePositives};
}
