import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { supportErrorCatalog } from "../src/lib/support-error-catalog.js";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

test("migration da Fase 12 protege alertas inteligentes e o gate", () => {
  const sql = read("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql");
  for (const table of ["intelligent_alert_settings", "intelligent_alerts", "release_evidence", "release_gate_runs"]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`, "i"));
  }
  assert.match(sql, /service role required/i);
  assert.match(sql, /evaluate_release_gate_v1/i);
});

test("alertas inteligentes reutilizam evidências sem nova chamada de modelo", () => {
  const sql = read("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql");
  assert.match(sql, /'additionalModelCalls', 0/i);
  assert.match(sql, /'kind', 'alert'/i);
  assert.match(sql, /insight_type, status, severity/i);
  assert.doesNotMatch(sql, /OPENAI_API_KEY|responses\.create|chat\.completions/i);
});

test("catálogo cobre os doze alertas inteligentes da Fase 12", () => {
  const codes = new Set(supportErrorCatalog.map((entry) => entry.code));
  assert.equal(codes.size, supportErrorCatalog.length, "support error codes must be unique");
  assert.equal(codes.size, 26);
  assert.ok(codes.has("pdv_sync_delayed"));
  for (const code of [
    "opening_late", "closing_missing", "reopened_activity", "restricted_access",
    "object_removed", "equipment_after_hours", "queue_excessive", "session_long",
    "camera_obstructed", "camera_drift", "camera_low_quality", "process_incomplete",
  ]) assert.ok(codes.has(code));
});

test("cron atualiza inteligência e registra o gate da release", () => {
  const cron = read("app/api/cron/operations/route.ts");
  assert.match(cron, /refresh_intelligent_alerts_v1/);
  assert.match(cron, /evaluate_release_gate_v1/);
  assert.match(cron, /additionalModelCalls/);
});

test("cadastro geral está aberto no lançamento público e gate possui tela interna", () => {
  const release = read("src/lib/release.ts");
  const page = read("app/dashboard/admin/launch/page.tsx");
  assert.match(release, /MonitorIA 1\.0\.3 é a versão final atualmente publicada/);
  assert.match(release, /generalSignupEnabled/);
  assert.match(release, /return true/);
  assert.match(page, /requireInternalOperator/);
});

test("valores comerciais sob consulta sem alterar tabela interna", () => {
  const landing = read("src/lib/landing-content.ts");
  const commerce = read("src/components/landing/commerce.tsx");
  const hero = read("src/components/landing/hero.tsx");
  const structured = read("src/components/seo/monitoria-structured-data.tsx");
  const social = read("src/components/seo/social-image.tsx");
  const compatibility = read("app/teste/page.tsx");
  const sql = read("supabase/migrations/20260808193000_phase12_launch_gate_intelligent_alerts.sql");
  assert.doesNotMatch(landing + commerce + hero + structured + social + compatibility, /39[,.]90|79[,.]90|149[,.]90|plan\.price|invoiceExample|discountTiers/);
  assert.match(landing, /appConfig\.whatsappNumber/);
  assert.match(commerce, /cta=\{commercialQuoteCta\}/);
  assert.match(compatibility, /commercialQuoteCta\.href/);
  for (const cents of ["3990", "7990", "14990"]) assert.match(sql, new RegExp(cents));
});
