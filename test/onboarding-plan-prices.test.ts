import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");
const page = read("app/dashboard/plans/page.tsx");
const selector = read("app/dashboard/plans/plan-selector.tsx");

test("only the standard onboarding replaces plan prices with Consultar", () => {
  assert.match(page, /getStandardOnboardingState\(organization\.id\)/);
  assert.match(page, /const hidePrices = standardState\.required;/);
  assert.match(page, /hidePrices=\{hidePrices\}/);
  assert.match(selector, /hidePrices = false/);
  for (const source of [page, selector]) {
    assert.match(source, /hidePrices \? "Consultar" : formatBrl\(amountCents\)/);
    assert.equal((source.match(/formatBrl\(/g) ?? []).length, 1);
  }
});

test("all catalog, camera, cloud, monthly estimate and draft amounts use the visual label", () => {
  assert.equal((selector.match(/displayPrice\(plan\.amountCents\)/g) ?? []).length, 2);
  for (const amount of [
    "item.totalAmountCents",
    "3990",
    "pricing.subtotalCents + cloudVmCents",
    "pricing.discountCents",
    "pricing.totalCents + cloudVmCents",
  ]) {
    assert.ok(selector.includes("displayPrice(" + amount + ")"), amount);
  }
  for (const amount of ["totalCents", "discountCents"]) {
    assert.match(page, new RegExp("displayPrice\\(\\s*commercial\\.draftInvoice\\." + amount));
  }
  assert.ok(page.includes("displayPrice(item.totalAmountCents)"));
  assert.match(selector, /!hidePrices \? <small>\/fonte a cada 30 dias<\/small> : null/);
});

test("visual concealment preserves plan selection, invoice creation and exact payable amounts", () => {
  assert.match(selector, /action=\{createDraftInvoiceAction\}/);
  assert.match(selector, /name="camera_plans"\s+value=\{JSON\.stringify\(payload\)\}/);
  assert.match(selector, /calculateVolumePricing\(/);
  assert.ok(page.includes("/dashboard/billing?invoice="));
  const billing = read("app/dashboard/billing/page.tsx");
  assert.match(billing, /formatBrl\(/);
  assert.doesNotMatch(billing, /hidePrices/);
});
