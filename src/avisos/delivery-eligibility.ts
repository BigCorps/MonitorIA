import { avisoMatches } from "./rule-catalog";

/** Pure, fail-closed delivery eligibility evaluator. Does NOT persist, debit or dispatch.
 * The v1 database only admits draft/paused rules; simulated active is test-only
 * until a reviewed schema/worker gate authorizes real delivery. */
export type AvisoCandidate = {
  organizationId: string; sourceKind: "intelligent" | "operational";
  alertCode: string; cameraId: string | null; sourceId: string;
  observedAt: string;
};
export type AvisoRuleForEvaluation = {
  id: string; organizationId: string; sourceKind: "intelligent" | "operational";
  alertCode: string; cameraId: string | null; cameraScope?: "all"|"camera"; status: "draft" | "paused" | "active";
  channel: "push" | "sms" | "whatsapp"; createdAt: string;
  cooldownMinutes: number; dailyLimit: number; monthlyCreditLimit: number;
};
export type AvisoPriorReceipt = {
  ruleId: string; sourceId: string; recipientUserId: string;
  sourceKind: "intelligent" | "operational"; channel: "push" | "sms" | "whatsapp";
  status: "matched" | "blocked" | "pending" | "sending" | "accepted" | "delivered" | "failed" | "manual_review" | "refunded";
  createdAt: string;
};
export type AvisoEligibilityContext = {
  now: string; deliveryEnabled: boolean; recipientUserId: string;
  membershipValidated: boolean; verifiedChannelConsent: boolean;
  verifiedDeviceBinding: boolean; authorizedEvidenceReady: boolean;
  approvedSenderReady: boolean; balanceEnforced: boolean;
  availableCredits: number; monthlyCreditsReservedOrUsed: number;
  organizationMonthlyCreditCapRemaining: number;
  organizationDailyPaidMessageCap: number;
  organizationDailyPaidMessagesReservedOrUsed: number;
  prior: readonly AvisoPriorReceipt[];
};
export type AvisoDecision =
  | { eligible: false; reason:
    "delivery_off" | "rule_not_active" | "source_mismatch" | "stale_event" |
    "invalid_time" | "recipient_not_authorized" | "consent_missing" |
    "device_not_verified" | "evidence_unavailable" | "provider_not_ready" |
    "commercial_gate_off" | "credit_balance_insufficient" |
    "monthly_limit_reached" | "organization_limit_reached" | "organization_daily_limit_reached" |
    "already_recorded" | "daily_limit_reached" | "cooldown_active" }
  | { eligible: true; reason: "eligible_for_future_reservation"; cost: 0 | 1 };

function localKey(timestamp: string, period: "day"|"month"): string | null {
  const d = new Date(timestamp);
  if (!Number.isFinite(d.getTime())) return null;
  const parts=new Intl.DateTimeFormat("en-CA",{
    timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",
    ...(period==="day"?{day:"2-digit"}:{}),
  }).formatToParts(d);
  const year=parts.find(x=>x.type==="year")?.value;
  const month=parts.find(x=>x.type==="month")?.value;
  const day=period==="day"?parts.find(x=>x.type==="day")?.value:null;
  if(!year||!month||(period==="day"&&!day))return null;
  return [year,month,day].filter(Boolean).join("-");
}
const BUDGET_STATUSES=new Set(["matched","pending","sending","accepted","delivered","manual_review"]);

export function evaluateAviso(
  rule: AvisoRuleForEvaluation, event: AvisoCandidate, ctx: AvisoEligibilityContext
): AvisoDecision {
  if (!ctx.deliveryEnabled) return {eligible:false,reason:"delivery_off"};
  if (rule.status!=="active") return {eligible:false,reason:"rule_not_active"};
  if (!avisoMatches(rule,event)) return {eligible:false,reason:"source_mismatch"};
  const nowMs=Date.parse(ctx.now),eventMs=Date.parse(event.observedAt),ruleCreatedMs=Date.parse(rule.createdAt);
  if (![nowMs,eventMs,ruleCreatedMs].every(Number.isFinite)) return {eligible:false,reason:"invalid_time"};
  // Never replay historical alerts when enabling a new rule or restoring a worker.
  if (eventMs<ruleCreatedMs || eventMs>nowMs+60_000 || nowMs-eventMs>15*60_000)
    return {eligible:false,reason:"stale_event"};
  if(!ctx.recipientUserId || !ctx.membershipValidated)return {eligible:false,reason:"recipient_not_authorized"};
  if(!ctx.authorizedEvidenceReady)return {eligible:false,reason:"evidence_unavailable"};
  if(rule.channel==="push"&&!ctx.verifiedDeviceBinding)return {eligible:false,reason:"device_not_verified"};
  if(rule.channel!=="push"&&!ctx.verifiedChannelConsent)return {eligible:false,reason:"consent_missing"};
  if(rule.channel!=="push"&&!ctx.approvedSenderReady)return {eligible:false,reason:"provider_not_ready"};
  const currentDay=localKey(ctx.now,"day"),currentMonth=localKey(ctx.now,"month");
  if(!currentDay || !currentMonth)return {eligible:false,reason:"invalid_time"};
  const sameRule=ctx.prior.filter(p=>p.ruleId===rule.id && p.channel===rule.channel);
  if(sameRule.some(p=>p.recipientUserId===ctx.recipientUserId &&
    p.sourceKind===event.sourceKind&&p.sourceId===event.sourceId))
    return {eligible:false,reason:"already_recorded"};
  // Limits apply to the WHOLE rule, not once for each recipient.
  const active=sameRule.filter(p=>BUDGET_STATUSES.has(p.status));
  if(active.filter(p=>localKey(p.createdAt,"day")===currentDay).length>=rule.dailyLimit)
    return {eligible:false,reason:"daily_limit_reached"};
  if(active.some(p=>{
    const ms=Date.parse(p.createdAt);
    return Number.isFinite(ms)&&ms<=nowMs && nowMs-ms<rule.cooldownMinutes*60_000;
  }))return {eligible:false,reason:"cooldown_active"};
  if(rule.channel==="push")return {eligible:true,reason:"eligible_for_future_reservation",cost:0};
  if(!ctx.balanceEnforced)return {eligible:false,reason:"commercial_gate_off"};
  if(!Number.isSafeInteger(ctx.availableCredits)||ctx.availableCredits<1)
    return {eligible:false,reason:"credit_balance_insufficient"};
  if(!Number.isSafeInteger(ctx.monthlyCreditsReservedOrUsed)||
    ctx.monthlyCreditsReservedOrUsed<0 ||
    ctx.monthlyCreditsReservedOrUsed>=rule.monthlyCreditLimit)
    return {eligible:false,reason:"monthly_limit_reached"};
  if(!Number.isSafeInteger(ctx.organizationMonthlyCreditCapRemaining)||
    ctx.organizationMonthlyCreditCapRemaining<1)
    return {eligible:false,reason:"organization_limit_reached"};
  if(!Number.isSafeInteger(ctx.organizationDailyPaidMessageCap) ||
     !Number.isSafeInteger(ctx.organizationDailyPaidMessagesReservedOrUsed) ||
     ctx.organizationDailyPaidMessageCap<1 ||
     ctx.organizationDailyPaidMessagesReservedOrUsed<0 ||
     ctx.organizationDailyPaidMessagesReservedOrUsed>=ctx.organizationDailyPaidMessageCap)
     return {eligible:false,reason:"organization_daily_limit_reached"};
  return {eligible:true,reason:"eligible_for_future_reservation",cost:1};
}
