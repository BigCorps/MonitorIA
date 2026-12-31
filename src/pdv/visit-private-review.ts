/** VM/backend entry point, with no public route. Supply fresh, authenticated
 * grants and already loaded fiscal results. No access to cameras or credentials,
 * no external calls, no publication or fiscal writes. Each batch must be
 * prepared under the plan's exact assessment key. */
import type {VisitComparison,VisitGrant} from "../lib/visit-comparison";
import {planVisitDay,type ActiveVisitDay} from "../lib/visit-day";
import {touchPayVisitSnapshot,linvixVisitSnapshot,moduleVisitSnapshot} from "./visit-report-adapters";
import {reviewFiscalVisits,visitFiscalRevision,type VisitFiscalSnapshot} from "./visit-reconciliation";

type Touch=Parameters<typeof touchPayVisitSnapshot>;
type Linvix=Parameters<typeof linvixVisitSnapshot>;
type Module=Parameters<typeof moduleVisitSnapshot>;
type Args=Parameters<typeof reviewFiscalVisits>;
type Report=
 | {kind:"touchpay"; binding:Touch[0]; read:Touch[1]}
 | {kind:"linvix"; binding:Linvix[0]; read:Linvix[1]}
 | {kind:"module"; binding:Module[0]; read:Module[1]}
 | {kind:"normalized"; snapshot:VisitFiscalSnapshot};
type Evidence={batch:Args[1];reviews:Args[2];settlement:Omit<Args[3],"snapshot">};

export function runPrivateVisitReview(config:VisitComparison|undefined,grants:readonly VisitGrant[],
  report:Report,evidence:(day:ActiveVisitDay)=>Evidence,nowMs=Date.now()) {
  if(config?.mode!=="compare")return {state:"off"} as const;
  const snapshot=report.kind==="touchpay"?touchPayVisitSnapshot(report.binding,report.read,nowMs):
    report.kind==="linvix"?linvixVisitSnapshot(report.binding,report.read,nowMs):
    report.kind==="module"?moduleVisitSnapshot(report.binding,report.read,nowMs):report.snapshot;
  if(report.kind==="module" && report.binding.cameraId!==config.checkout.cameraId)throw Error("visit_source_mismatch");
  if(snapshot.version!==1 || snapshot.organizationId!==config.organizationId || snapshot.siteId!==config.siteId ||
     snapshot.bindingRevision!==config.revision ||
     (["moduleId","provider","branchCode","terminalId","timeZone"] as const).some(k=>snapshot.source[k]!==config[k]))
    throw Error("visit_source_mismatch");
  const day=planVisitDay(config,grants,snapshot.day,visitFiscalRevision(snapshot),nowMs);
  if(day.mode!=="compare")return {state:"off"} as const;
  if(!day.closed || day.plan.window.fromMs!==day.day.fromMs || !Number.isSafeInteger(snapshot.validUntilMs) ||
     snapshot.validUntilMs<=nowMs || snapshot.completeLedger!==true || !snapshot.transactions.length)
    return {state:"hold",reason:"incomplete_fiscal_window"} as const;
  // No basket or payment data is exposed to the independent visual reviewer.
  const {batch,reviews,settlement}=evidence(day);
  return reviewFiscalVisits(day,batch,reviews,{...settlement,snapshot});
}
