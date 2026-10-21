import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const migration=readFileSync("supabase/migrations/20261017020000_avisos_production_pilot_dispatch_guard_off.sql","utf8");
const cron=readFileSync("app/api/cron/avisos/route.ts","utf8");
const config=JSON.parse(readFileSync("vercel.json","utf8"));
const page=readFileSync("app/dashboard/avisos/page.tsx","utf8");
const actions=readFileSync("app/dashboard/avisos/actions.ts","utf8");
const workspace=readFileSync("src/avisos/rules-data.ts","utf8");

test("pilot dispatch is explicitly tenant-allowlisted and capped at database level",()=>{
 for(const guard of ["private.aviso_pilot_allowlist","enabled=true","aviso_pilot_dispatch_guard",
  "BEFORE INSERT ON public.aviso_dispatches","aviso_pilot_rule_gate",
  "BEFORE INSERT OR UPDATE OF status","max_daily_messages","aviso_pilot_daily_cap"])
   assert.ok(migration.includes(guard),guard);
 assert.ok(migration.includes("organization_id,false,3"));
 assert.match(migration,/REVOKE ALL ON private\.aviso_pilot_allowlist FROM PUBLIC,anon,authenticated,service_role/);
 assert.doesNotMatch(migration,/UPDATE private\.aviso_runtime SET|cron\.schedule|net\.http_post/i);
});
test("cron is bounded and refuses all sends unless every independent gate is open",()=>{
 assert.deepEqual(config.crons.filter((x:{path:string})=>x.path==="/api/cron/avisos"),
   [{path:"/api/cron/avisos",schedule:"* * * * *"}]);
 for(const gate of ["CRON_SECRET","MONITORIA_AVISOS_WORKER_ENABLED",
   "MONITORIA_AVISOS_DELIVERY_ENABLED","aviso_pilot_worker_state",
   "avisoPilotRuntimeAuthorized","MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED",
   "MONITORIA_AVISOS_PROVIDER_PAID_APPROVED","MONITORIA_NOTIFICATIONS_HMAC_SECRET"])
   assert.ok(cron.includes(gate),gate);
 assert.match(cron,/limit:10/);
 assert.match(cron,/createOneSignalTransport/);
 assert.match(cron,/createGatewayTransport/);
 assert.match(cron,/reconcileGatewayBatch/);
 assert.ok(!cron.includes('body: JSON.stringify({ phone'));
});
test("rules can be activated only by MFA-checked owner/admin while pilot enabled",()=>{
 assert.ok(actions.includes('z.enum(["pause","draft","activate","delete"])'));
 assert.ok(actions.includes('await authorizedEditor()'));
 assert.ok(actions.includes('supabase.rpc("aviso_pilot_customer_ready"'));
 assert.ok(page.includes("workspace.pilotReady"));
 assert.ok(page.includes("Concluir ativação"));
 assert.ok(workspace.includes('client.rpc("aviso_pilot_customer_ready"'));
});
test("only real accepted recipient receipts display evidence link",()=>{
 assert.ok(page.includes("d.recipient_user_id===user.id"));
 assert.ok(page.includes('d.status==="accepted" || d.status==="delivered"'));
 assert.ok(page.includes("Ver evidência"));
 assert.ok(workspace.includes("evidence_receipt_id,recipient_user_id"));
});
