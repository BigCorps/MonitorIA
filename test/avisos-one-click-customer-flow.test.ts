import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read=(p:string)=>readFileSync(p,"utf8");
const db=read("supabase/migrations/20261021210000_aviso_create_and_activate_self.sql");
const actions=read("app/dashboard/avisos/actions.ts");
const page=read("app/dashboard/avisos/page.tsx");
const panel=read("app/dashboard/avisos/push-panel.tsx");
test("one customer click creates, self-authorizes and activates in one transaction",()=>{
 assert.match(actions,/supabase\.rpc\("aviso_create_and_activate_self"/);
 assert.match(db,/INSERT INTO public\.aviso_rules/);
 assert.match(db,/VALUES \([\s\S]*'draft',[\s\S]*\) RETURNING id INTO v_id/);
 assert.match(db,/IF v_status='active' THEN[\s\S]*public\.aviso_set_self_rule_recipient\(v_id,p_org,true\)/);
 assert.match(db,/UPDATE public\.aviso_rules SET status='active'/);
 assert.match(db,/RETURNS jsonb/);
 assert.match(db,/BEGIN;[\s\S]*COMMIT;/);
});
test("one-step creation cannot bypass consent, MFA, organization roles, delivery gate or paid channel checks",()=>{
 for(const item of [
   "private.aviso_self_rule_actor(p_org)","m.role IN ('owner','admin')",
   "public.aviso_pilot_customer_ready(p_org)","public.aviso_recipient_consents",
   "c.phone_verified_at IS NOT NULL","c.revoked_at IS NULL",
   "public.aviso_push_bindings","private.aviso_push_devices","auth.sessions",
   "private.user_effective_mfa_required(v_uid)","b.revoked_at IS NULL","pd.revoked_at IS NULL",
   "v_status:=CASE WHEN v_ready AND v_channel_ready THEN 'active' ELSE 'draft' END",
   "GRANT EXECUTE ON FUNCTION public.aviso_create_and_activate_self"
 ]) assert.ok(db.includes(item),item);
 assert.doesNotMatch(db,/reserve_assistant_interaction|update\s+private\.aviso_runtime|http_post|net\.http_post/);
 assert.match(actions,/if\(created\.status==="active"\)/);
 assert.match(actions,/Aviso salvo\. A entrega está temporariamente indisponível/);
});
test("first-time customer sees one primary action and optional advanced management",()=>{
 assert.match(page,/Criar aviso e ativar/);
 assert.match(page,/Gerenciar recebimento, editar ou desativar/);
 assert.match(page,/Aguardando ativação/);
 assert.match(page,/Ao criar, você autoriza o recebimento/);
 assert.match(page,/Concluir ativação/);
 assert.doesNotMatch(page,/Ative a regra e autorize o recebimento para avisar/);
});
test("restoring an already active device cannot flash a pending badge",()=>{
 assert.match(panel,/initialRestorePending/);
 assert.match(panel,/Verificando notificações deste aparelho/);
 assert.match(panel,/controller\.snapshot\.phase === "verified"/);
 assert.match(panel,/const restoreDeadline = window\.setTimeout/);
 assert.doesNotMatch(panel,/>Ativação de notificações pendente</);
 assert.match(panel,/if \(!available && !hasDevice && !protect\) return null/);
 assert.match(panel,/!verified && !initialRestorePending && !state\.failureCode/,
  "a pending confirmation must stay hidden during device restoration");
});
