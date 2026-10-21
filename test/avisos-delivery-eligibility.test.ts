import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAviso, type AvisoRuleForEvaluation, type AvisoCandidate, type AvisoEligibilityContext } from "../src/avisos/delivery-eligibility";
const now="2026-10-15T14:10:00-03:00";
const rule:AvisoRuleForEvaluation={
 id:"rule-1",organizationId:"org-a",sourceKind:"intelligent",alertCode:"restricted_access",
 cameraId:"camera-a",status:"active",channel:"whatsapp",createdAt:"2026-10-15T12:00:00-03:00",
 cooldownMinutes:30,dailyLimit:3,monthlyCreditLimit:10,
};
const event:AvisoCandidate={
 organizationId:"org-a",sourceKind:"intelligent",alertCode:"restricted_access",
 cameraId:"camera-a",sourceId:"event-1",observedAt:"2026-10-15T14:08:00-03:00",
};
const ctx:AvisoEligibilityContext={
 now,deliveryEnabled:true,recipientUserId:"user-a",membershipValidated:true,
 verifiedChannelConsent:true,verifiedDeviceBinding:true,authorizedEvidenceReady:true,
 approvedSenderReady:true,balanceEnforced:true,availableCredits:20,
 monthlyCreditsReservedOrUsed:2,organizationMonthlyCreditCapRemaining:15,
  organizationDailyPaidMessageCap:5,organizationDailyPaidMessagesReservedOrUsed:1,prior:[],
};
test("fails closed in current phase even with hypothetical sender readiness",()=>{
 assert.deepEqual(evaluateAviso({...rule,status:"draft"},event,ctx),{eligible:false,reason:"rule_not_active"});
 assert.deepEqual(evaluateAviso(rule,event,{...ctx,deliveryEnabled:false}),{eligible:false,reason:"delivery_off"});
});
test("tenant, camera, source, recipient, evidence and consent must match",()=>{
 for(const bad of [{organizationId:"org-b"},{cameraId:"camera-b"},{sourceKind:"operational" as const},{alertCode:"camera_low_quality"}])
   assert.equal(evaluateAviso(rule,{...event,...bad},ctx).reason,"source_mismatch");
 for(const [change,reason] of [
   [{membershipValidated:false},"recipient_not_authorized"],
   [{verifiedChannelConsent:false},"consent_missing"],
   [{authorizedEvidenceReady:false},"evidence_unavailable"],
   [{approvedSenderReady:false},"provider_not_ready"],
 ] as const) assert.equal(evaluateAviso(rule,event,{...ctx,...change}).reason,reason);
});
test("paid message requires real credit balance but not legacy volume caps",()=>{
 assert.deepEqual(evaluateAviso(rule,event,ctx),{eligible:true,reason:"eligible_for_future_reservation",cost:1});
 for(const [change,reason] of [
   [{balanceEnforced:false},"commercial_gate_off"],
   [{availableCredits:0},"credit_balance_insufficient"],
 ] as const) assert.equal(evaluateAviso(rule,event,{...ctx,...change}).reason,reason);
});
test("push is free but requires a verified device and never crosses orgs",()=>{
 const push={...rule,channel:"push" as const,monthlyCreditLimit:0};
 assert.deepEqual(evaluateAviso(push,event,{...ctx,availableCredits:0,balanceEnforced:false}),{
   eligible:true,reason:"eligible_for_future_reservation",cost:0,
 });
 assert.equal(evaluateAviso(push,event,{...ctx,verifiedDeviceBinding:false}).reason,"device_not_verified");
});
test("replay, fresh-rule and stale events are denied",()=>{
 const received={ruleId:rule.id,recipientUserId:"user-a",sourceId:event.sourceId,
   sourceKind:"intelligent" as const,channel:"whatsapp" as const,status:"failed" as const,createdAt:now};
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:[received]}).reason,"already_recorded");
 assert.equal(evaluateAviso(rule,{...event,observedAt:"2026-10-15T12:01:00-03:00"},ctx).reason,"stale_event");
 assert.equal(evaluateAviso({...rule,createdAt:"2026-10-15T14:09:00-03:00"},event,ctx).reason,"stale_event");
});
test("daily limit and cooldown include pending reservations, not only delivered",()=>{
 const pending={ruleId:rule.id,recipientUserId:"user-a",sourceKind:"intelligent" as const,
   sourceId:"other-event",channel:"whatsapp" as const,status:"pending" as const,
   createdAt:"2026-10-15T14:00:00-03:00"};
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:[pending]}).reason,"cooldown_active");
 const daily=Array.from({length:3},(_,i)=>({...pending,sourceId:`other-${i}`,createdAt:"2026-10-15T09:00:00-03:00"}));
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:daily}).reason,"daily_limit_reached");
});

test("daily limit and cooldown cover recipients across the SAME rule",()=>{
 const matchingDifferentRecipient={
   ruleId:rule.id,recipientUserId:"other-user",sourceId:"prior-event",
   sourceKind:"intelligent" as const,channel:"whatsapp" as const,
   status:"pending" as const,createdAt:"2026-10-15T14:05:00-03:00",
 };
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:[matchingDifferentRecipient]}).reason,"cooldown_active");
 assert.equal(evaluateAviso(rule,event,{...ctx,
   prior:Array.from({length:3},(_,i)=>({...matchingDifferentRecipient,
     sourceId:"previous-"+i,createdAt:"2026-10-15T09:05:00-03:00"}))
 }).reason,"daily_limit_reached");
});

test("rule daily limit and replay survive channel edits across recipients",()=>{
 const prior={ruleId:rule.id,recipientUserId:"other-user",sourceId:"previous-event",
   sourceKind:"intelligent" as const,channel:"sms" as const,status:"accepted" as const,
   createdAt:"2026-10-15T13:00:00-03:00"};
 assert.equal(evaluateAviso({...rule,dailyLimit:1},event,{...ctx,prior:[prior]}).reason,"daily_limit_reached");
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:[{...prior,recipientUserId:ctx.recipientUserId,sourceId:event.sourceId}]}).reason,"already_recorded");
 assert.equal(evaluateAviso(rule,event,{...ctx,prior:[{...prior,createdAt:now}]}).reason,"cooldown_active");
});

test("unlimited configured rule honors paid credit balance and safe controls",()=>{
 const unlimited={...rule,dailyLimit:0};
 const prior=Array.from({length:50},(_,i)=>({
  ruleId:rule.id,recipientUserId:"another",sourceId:"old-"+i,
  sourceKind:"intelligent" as const,channel:"whatsapp" as const,
  status:"accepted" as const,createdAt:"2026-10-15T09:00:00-03:00",
 }));
 assert.deepEqual(evaluateAviso(unlimited,event,{
   ...ctx,prior,organizationMonthlyCreditCapRemaining:0,
   organizationDailyPaidMessageCap:0,monthlyCreditsReservedOrUsed:200
 }),{eligible:true,reason:"eligible_for_future_reservation",cost:1});
 assert.equal(evaluateAviso(unlimited,event,{...ctx,availableCredits:0}).reason,"credit_balance_insufficient");
 assert.equal(evaluateAviso(unlimited,event,{...ctx,verifiedChannelConsent:false}).reason,"consent_missing");
});
