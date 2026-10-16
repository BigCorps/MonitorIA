import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const m=readFileSync("supabase/migrations/20261016235100_avisos_service_engine_rpcs_off.sql","utf8");
test("Avisos engine is only installed when disabled and after its private outbox",()=>{
 for(const needle of [
  "private.aviso_outbox","public.aviso_dispatches","public.aviso_evidence_receipt",
  "public.aviso_scan","public.aviso_enqueue","public.aviso_claim","public.aviso_begin_send",
  "public.aviso_reconcile","public.aviso_recover","public.aviso_gateway_prepare",
  "public.aviso_gateway_post_once","public.aviso_gateway_apply_result","public.aviso_gateway_authorize"
 ])assert.ok(m.includes(needle),needle);
 assert.match(m,/delivery_enabled OR paid_enabled OR global_daily_limit<>0/);
 assert.match(m,/delivery_enabled from private.aviso_runtime/);
 assert.match(m,/grant execute on function public\.aviso_gateway_authorize\(uuid,uuid,text\) to service_role/i);
 for(const publicRoutine of [
  'aviso_scan\(integer\)','aviso_claim\(\)','aviso_gateway_authorize\(uuid,uuid,text\)'
 ]) assert.match(m,new RegExp('revoke all on function public\\.'+publicRoutine+' from public,anon,authenticated','i'));
});
test("Installing the engine does not rewrite Pesquisa IA, existing push, or enable delivery",()=>{
 for(const name of [
  'private.reserve_assistant_interaction','private.assistant_balance_snapshot',
  'private.complete_assistant_interaction','private.release_assistant_interaction',
  'public.aviso_push_device','public.aviso_select_organization'
 ])assert.doesNotMatch(m,new RegExp('create or replace function '+name.replace('.','\\.'),'i'));
 assert.doesNotMatch(m,/update private\.aviso_runtime set|create (?:or replace )?(?:function|procedure) public\.aviso_evidence_receipt/i);
 assert.doesNotMatch(m,/http_post\(|net\.http_post\(|pg_cron|cron\.schedule/i);
});
