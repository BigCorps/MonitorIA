import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
const read=(path:string)=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
test("ledger idempotente e sem acesso público",()=>{
 const sql=read("supabase/migrations/20261023153000_marketing_conversion_crm_outbox.sql");
 for(const name of ["Lead","StartTrial","InvoiceIssued","Purchase","InvoiceCancelled"])assert.ok(sql.includes("'"+name+"'"));
 assert.match(sql,/event_key text not null unique/);
 assert.match(sql,/on conflict \(event_key\) do nothing/);
 assert.match(sql,/marketing_conversion_outbox enable row level security/);
 assert.match(sql,/marketing_attribution_links enable row level security/);
 assert.match(sql,/revoke all on public\.marketing_conversion_outbox from anon, authenticated/);
 assert.match(sql,/new\.status::text='paid'/);
});
test("integrações inativas sem autorização ou credenciais, preview bloqueado",()=>{
 const s=read("src/lib/marketing-conversion-sync.ts");
 const c=read("app/api/cron/marketing-conversions/route.ts");
 for(const x of ["MONITORIA_MARKETING_SYNC_ENABLED","MONITORIA_META_CAPI_ENABLED","META_CAPI_ACCESS_TOKEN","MONITORIA_GROWX_CRM_ENDPOINT","MONITORIA_GROWX_CRM_TOKEN","Idempotency-Key","hash(lead.email)"])assert.ok(s.includes(x));
 assert.match(s,/!lead\?\.consent/);
 assert.match(c,/CRON_SECRET/);
 assert.match(c,/VERCEL_ENV!=="production"/);
});
test("IDs Pixel e CAPI e vínculo só com dono verificado",()=>{
 const p=read("src/lib/meta-ads.ts"),action=read("app/dashboard/trial/actions.ts"),a=read("src/lib/marketing-attribution.ts");
 for(const x of ["eventID:eventId","lead:standard_lead:","lead:vip_lead:"])assert.ok(p.includes(x));
 assert.match(action,/destination\.set\("trial_id",result\.trialId\)/);
 assert.match(a,/email_confirmed_at/);
 assert.match(a,/org\?\.created_by !== account\.id/);
 assert.match(a,/ignoreDuplicates: true/);
 assert.match(read("app/api/compatibilidade/route.ts"),/measurement_consent:input\.measurementConsent/);
});
test("documentação e painel restrito preparados",()=>{
 assert.match(read("docs/marketing/GROWX-META-CAPI-CRM-READY.md"),/CRM externo é contratual/);
 assert.match(read("app/dashboard/admin/customers/marketing-sync/page.tsx"),/requireInternalOperator/);
});
