import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AVISO_KINDS, AvisoRuleInput, avisoMatches } from "../src/avisos/rule-catalog";
const root=process.cwd();
const read=(p:string)=>readFileSync(root+"/"+p,"utf8");

test("catalog uses real alert codes and source kinds, without invented event interpretation",()=>{
  assert.equal(AVISO_KINDS.length,17);
  assert.equal(AVISO_KINDS.find(a=>a.code==="vip_mosaic_recovered")?.source,"operational");
  assert.equal(AVISO_KINDS.find(a=>a.code==="pdv_item_difference")?.source,"intelligent");
  assert.equal(AVISO_KINDS.find(a=>a.code==="establishment_closed")?.source,"intelligent");
  assert.equal(AVISO_KINDS.find(a=>a.code==="probable_child")?.source,"intelligent");
  assert.equal(AVISO_KINDS.find(a=>a.code==="establishment_opened")?.source,"intelligent");
  assert.equal(AVISO_KINDS.find(a=>a.code==="restricted_access")?.source,"intelligent");
  assert.equal(AVISO_KINDS.find(a=>a.code==="camera_offline")?.source,"operational");
});
test("one channel only, push free, paid sends use purchased credits and allow no daily cap",()=>{
  const valid={name:"Acesso à entrada",alertCode:"restricted_access",cameraId:"all",channel:"push",cooldownMinutes:30,dailyLimit:3,monthlyCreditLimit:0};
  assert.ok(AvisoRuleInput.safeParse(valid).success);
  assert.ok(AvisoRuleInput.safeParse({...valid,channel:"sms",monthlyCreditLimit:10}).success);
  assert.ok(AvisoRuleInput.safeParse({...valid,channel:"whatsapp",monthlyCreditLimit:10}).success);
  assert.ok(AvisoRuleInput.safeParse({...valid,channel:"sms",dailyLimit:0,cooldownMinutes:0,monthlyCreditLimit:0}).success);
  const recovery={...valid,alertCode:"vip_mosaic_recovered"};
  assert.ok(AvisoRuleInput.safeParse(recovery).success);
  for (const channel of ["whatsapp","sms"])
    assert.ok(!AvisoRuleInput.safeParse({...recovery,channel}).success);
  assert.ok(!AvisoRuleInput.safeParse({...recovery,cameraId:"60e6e2e9-c8b5-429e-8b5f-2f1b517989cc"}).success);
  for (const bad of [{...valid,channel:["sms","whatsapp"]},{...valid,monthlyCreditLimit:12},{...valid,dailyLimit:-1},{...valid,alertCode:"face_identification"}])
    assert.ok(!AvisoRuleInput.safeParse(bad).success);
});
test("matching is tenant, camera, source and exact code isolated",()=>{
 const rule={organizationId:"org-a",sourceKind:"intelligent" as const,alertCode:"restricted_access",cameraId:"cam-1"};
 const item={...rule};
 assert.ok(avisoMatches(rule,item));
 for(const patch of [{organizationId:"org-b"},{sourceKind:"operational" as const},{alertCode:"camera_low_quality"},{cameraId:"cam-2"}])
  assert.ok(!avisoMatches(rule,{...item,...patch}));
 assert.ok(avisoMatches({...rule,cameraId:null},{...item,cameraId:"any"}));
});
test("schema is fail-closed: writes only drafts, dispatch never granted to browser",()=>{
 const m=read("supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql");
 assert.match(m,/status in \('draft','paused'\)/);
 assert.match(m,/alter table public\.aviso_rules enable row level security/);
 assert.match(m,/private\.has_org_role/);
 assert.match(m,/create table if not exists public\.aviso_push_bindings/);
 assert.match(m,/grant select on public\.aviso_dispatches to authenticated/);
 assert.doesNotMatch(m,/grant\s+(?:insert|update|delete|all)\s+on public\.aviso_dispatches to authenticated/i);
 const a=read("app/dashboard/avisos/actions.ts");
 assert.match(a,/MONITORIA_AVISOS_RULE_CONFIG_ENABLED !== "true"/);
 assert.match(a,/requirePushActor\(\)/);
 assert.match(a,/aviso_create_and_activate_self/);
 const create=read("supabase/migrations/20261021210000_aviso_create_and_activate_self.sql");
 assert.match(create,/INSERT INTO public\.aviso_rules/);
 assert.match(create,/status='active'/);
 assert.match(create,/private\.aviso_self_rule_actor/);
 const d=read("src/avisos/push-config.ts");
 assert.match(d,/AVISOS_DELIVERY_ENABLED = false/);
});

test("history survives rule deletion and sender idempotency cannot bypass nullable recipient",()=>{
 const m=read("supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql");
 assert.match(m,/rule_id uuid references public\.aviso_rules\(id\) on delete set null/);
 assert.match(m,/recipient_user_id uuid references auth\.users\(id\)/);
 assert.match(m,/aviso_rule_owner_immutable/);
 assert.match(m,/constraint aviso_dispatch_once unique/);
});

test("Avisos cannot implicitly attach first organization when account has multiple memberships",()=>{
 const page=read("app/dashboard/avisos/page.tsx");
 assert.match(page,/\.from\("organization_members"\)/);
 assert.match(page,/\.limit\(101\)/);
 assert.match(page,/aviso_select_organization/);
 assert.match(page,/if \(!selected \|\| !organization\)/);
 assert.match(page,/Selecione sua organização/);
});

test("dispatch identity is durable and tenant checks are enforced before provider use",()=>{
 const m=read("supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql");
 assert.match(m,/rule_ref_id uuid not null/);
 assert.match(m,/unique\(organization_id,rule_ref_id,source_kind,source_id,recipient_ref_id\)/);
 assert.match(m,/aviso_source_outside_rule/);
 assert.match(m,/aviso_rule_outside_organization/);
 assert.match(m,/aviso_recipient_outside_organization/);
 assert.match(m,/aviso_credit_identity_invalid/);
 assert.match(m,/aviso_dispatch_identity_immutable/);
 assert.match(m,/aviso_paid_accepted_reserved/);
 assert.match(m,/aviso_recipient_consents/);
 assert.match(m,/revoke all on public\.aviso_recipient_consents from public,anon,authenticated/);
 assert.match(m,/check\(channel in \('sms','whatsapp'\)\)/);
});

test("recent occurrences are read-only, tenant scoped, do not pretend to be sent alerts",()=>{
 const data=read("src/avisos/rules-data.ts");
 const page=read("app/dashboard/avisos/page.tsx");
 assert.match(data,/\.from\("intelligent_alerts"\)/);
 assert.match(data,/\.from\("operational_alerts"\)/);
 assert.match(data,/\.eq\("organization_id",organizationId\)/);
 assert.match(data,/\.gte\("last_observed_at",since\)/);
 assert.match(data,/recentCandidates/);
 assert.match(page,/Esta lista não representa mensagens enviadas e não consome créditos/);
 assert.match(page,/Nenhuma ocorrência compatível/);
 assert.doesNotMatch(data,/\.insert\(|\.update\(|\.rpc\("reserve_assistant_interaction"/);
});

test("organization budget is zero by default, editable only with MFA and owner/admin role",()=>{
 const schema=read("supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql");
 const actions=read("app/dashboard/avisos/actions.ts");
 const page=read("app/dashboard/avisos/page.tsx");
 assert.match(schema,/create table if not exists public\.aviso_organization_limits/);
 assert.match(schema,/monthly_credit_cap integer not null default 0/);
 assert.match(schema,/daily_paid_message_cap integer not null default 0/);
 assert.match(schema,/aviso_limits_admin_insert/);
 assert.match(schema,/aviso_limits_admin_update/);
 assert.match(schema,/current_session_meets_mfa_policy/);
 assert.match(actions,/saveAvisoLimitsAction/);
 assert.match(actions,/await authorizedEditor\(\)/);
 assert.match(actions,/organization_id:actor\.organizationId/);
 assert.doesNotMatch(page,/Orçamento mensal dos avisos/);
});

test("paid budget cannot be moved between organizations",()=>{
 const schema=read("supabase/migrations/20261015163000_avisos_phase2_rules_delivery_off.sql");
 assert.match(schema,/create trigger aviso_limits_immutable_org before update/);
 assert.match(schema,/aviso_budget_owner_immutable/);
});

test("inline action feedback, explicit deletion confirmation and paid-credit defaults",()=>{
 const client=read("app/dashboard/avisos/avisos-action-form.tsx");
 const actions=read("app/dashboard/avisos/actions.ts");
 const page=read("app/dashboard/avisos/page.tsx");
 assert.match(client,/useActionState/);
 assert.match(client,/window\.confirm/);
 assert.doesNotMatch(client,/creditInput\.value="1"/);
 assert.match(actions,/saveAvisoRuleFeedbackAction/);
 assert.match(actions,/saveAvisoLimitsFeedbackAction/);
 assert.match(page,/AvisosActionForm kind="rule"/);
 assert.doesNotMatch(page,/AvisosActionForm kind="limits"/);
 assert.match(page,/styles\.avisosScope/);
});

test("read failures degrade gracefully without falsely showing zero credits",()=>{
 const data=read("src/avisos/rules-data.ts");
 const page=read("app/dashboard/avisos/page.tsx");
 assert.match(data,/getAssistantBalance\(organizationId\)\.catch\(\(\)=>null\)/);
 assert.match(data,/available:balance!==null/);
 assert.match(data,/recentActivityAvailable/);
 assert.match(data,/cameraListAvailable/);
 const display=read("src/avisos/balance-display.ts");
 assert.match(display,/Indisponível/);
 assert.match(page,/avisosBalanceDisplay\(workspace\.balance\)/);
 assert.match(page,/canVisitCreditsAndAlerts/);
 assert.match(page,/getStandardOnboardingState/);
});
