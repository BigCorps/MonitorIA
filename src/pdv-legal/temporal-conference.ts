import { deriveCrossingsFromFrames, type FrameCrossingSetup } from "./frame-crossings";
import { countCrossings } from "./visual-crossings";
import { compareCheckout, type CheckoutComparison } from "./reconciliation";
import { assessTemporalCoverage } from "./temporal-coverage";
import type { PdvLegalSale } from "./contract";

/** Ponte para rastreador validado; não extrai objetos dos pixels. */
export type TrackedConferenceInput = Readonly<{
  sequence:FrameCrossingSetup;
  branchId:string;
  terminalId:string;
  clockOffsetSeconds:number;
  maxGapMs:number;
  sales:readonly PdvLegalSale[];
  /** Único somente depois de conferir sessão-venda nos dois sentidos. */
  uniqueSessionForSale:boolean;
  /** Unidade do cadastro validada como embalagem comparável. */
  unitsComparable:boolean;
}>;
export type TrackedConferenceResult =
  | Readonly<{status:"inconclusive";reason:string}>
  | Readonly<{status:"waiting_sale"}>
  | Extract<CheckoutComparison,{status:"matched"|"review"}>;

export function evaluateTrackedConference(input:TrackedConferenceInput):TrackedConferenceResult {
  const coverage=assessTemporalCoverage({
    startedAt:input.sequence.startedAt,endedAt:input.sequence.endedAt,
    frameTimes:input.sequence.frames.map(frame=>frame.timestamp),maxGapMs:input.maxGapMs,
  });
  if(coverage.status!=="covered")return {status:"inconclusive",reason:"video_"+coverage.reason};
  let crossings;
  try {crossings=deriveCrossingsFromFrames(input.sequence);}
  catch {return {status:"inconclusive",reason:"invalid_sequence"};}
  const count=countCrossings({branchId:input.branchId,terminalId:input.terminalId,
    clockOffsetSeconds:input.clockOffsetSeconds,startedAt:input.sequence.startedAt,
    endedAt:input.sequence.endedAt,samples:crossings.samples});
  if(count.status!=="counted")return {status:"inconclusive",reason:"visual_"+count.reason};
  const comparison=compareCheckout(count.visual,input.sales);
  if(comparison.status==="inconclusive")return comparison.reason==="sale_missing"
    ? {status:"waiting_sale"} : comparison;
  if(!input.uniqueSessionForSale)return {status:"inconclusive",reason:"ambiguous_session"};
  if(!input.unitsComparable)return {status:"inconclusive",reason:"quantity_semantics"};
  return comparison;
}
