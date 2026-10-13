import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isQaPreviewValid } from "../src/vip/qa-preview-validation";

const issued = new Date("2026-10-13T16:00:00.000Z").getTime();
const base = {
  mode: "read_only", invoiceNumber: "MON-2026-000011",
  issuedAt: new Date(issued).toISOString(),
  expiresAt: new Date(issued + 86400000).toISOString(),
};
test("grant de prévia QA só vale 24h e expira sem cron", () => {
  assert.equal(isQaPreviewValid(base, issued + 3000), true);
  assert.equal(isQaPreviewValid(base, issued + 86400000), false);
  assert.equal(isQaPreviewValid({ ...base, expiresAt: new Date(issued + 86400001 + 5000).toISOString() }, issued + 5000), false);
  assert.equal(isQaPreviewValid({ ...base, issuedAt: "2026-11-13T16:00:00Z" }, issued), false);
  assert.equal(isQaPreviewValid({ ...base, mode: "paid" }, issued), false);
  assert.equal(isQaPreviewValid({ ...base, invoiceNumber: "XYZ" }, issued), false);
  assert.equal(isQaPreviewValid({ ...base, expiresAt: "not-a-date" }, issued), false);
});

test("prévia usa dados protegidos e mantém cobrança não paga", async () => {
  const [preview, closing, layout, dashboard, qaDashboard, actions, projectPage, beta] = await Promise.all([
    readFile(new URL("../src/vip/qa-preview.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/closing/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/dashboard/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/vip/dashboard.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/vip/qa-dashboard.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/dashboard/projects/[projectId]/actions.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/dashboard/projects/[projectId]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/vip/dashboard/beta/page.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(preview, /import "server-only"/);
  assert.match(preview, /getVipQaPreviewForOrganization/);
  assert.match(preview, /\.eq\("organization_id", organizationId\)/);
  assert.match(preview, /\.eq\("status", "payment_pending"\)/);
  assert.match(preview, /\.eq\("status", "awaiting_payment"\)/);
  assert.match(preview, /invoice\?\.status !== "open"/);
  assert.match(preview, /invoice\.invoice_number !== grant\.invoiceNumber/);
  assert.match(layout, /\["owner", "admin"\]/);
  assert.match(layout, /!count && !eligiblePreview/);
  assert.match(closing, /ETAPA 9 · ATIVAÇÃO EM MODO DE TESTE/);
  assert.match(dashboard, /getVipQaDashboardForOrganization/);
  assert.match(qaDashboard, /preview: true/);
  assert.match(projectPage, /&& !workspace\.preview/);
  assert.match(beta, /&& !workspace\.preview/);
  assert.match(actions, /\.eq\("status", "active"\)/);
  assert.doesNotMatch(qaDashboard, /update\(|insert\(|upsert\(|delete\(/i);
  assert.doesNotMatch(preview, /update\(|insert\(|upsert\(|delete\(/i);
});
