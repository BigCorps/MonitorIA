import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { clarityLandingAllowed } from "../src/lib/clarity-policy";

test("Clarity permits only public production landings", () => {
  for (const path of ["/", "/protect", "/protect/"]) assert.equal(clarityLandingAllowed("monitoria.cam", path), true);
  assert.equal(clarityLandingAllowed("vip.monitoria.cam", "/"), true);
  for (const path of ["/protect/start", "/protect/central", "/dashboard/protect", "/dashboard/events", "/login", "/vip/onboarding"]) {
    for (const host of ["monitoria.cam", "vip.monitoria.cam"]) assert.equal(clarityLandingAllowed(host, path), false);
  }
  assert.equal(clarityLandingAllowed("preview.vercel.app", "/protect"), false);
});

test("Protect uses shared Clarity loader and consent banner, not a second project", async () => {
  const read = (path: string) => readFile(new URL("../" + path, import.meta.url), "utf8");
  const [loader, landing, standard, layout, consent, meta, analytics] = await Promise.all([
    read("src/components/analytics/clarity.tsx"), read("app/protect/page.tsx"), read("app/page.tsx"), read("app/layout.tsx"),
    read("src/components/analytics/cookie-consent.tsx"), read("src/lib/meta-ads.ts"), read("src/components/analytics/monitoria-analytics.tsx"),
  ]);
  assert.match(landing, /<ClarityScript \/>/);
  assert.match(standard, /<ClarityScript \/>/);
  assert.doesNotMatch(layout, /<ClarityScript/);
  assert.match(layout, /<CookieConsent \/>/);
  assert.match(loader, /if \(!granted\)[\s\S]*?return;[\s\S]*?document\.head\.appendChild\(script\)/);
  assert.match(loader, /NEXT_PUBLIC_CLARITY_PROJECT_ID/);
  assert.match(loader, /monitoria:measurement-consent/);
  assert.match(consent, /monitoria:measurement-consent/);
  assert.match(loader, /window\.location\.assign\(next\.href\)/);
  assert.match(meta, /if \(!analyticsConsentGranted\(\)\) return false;/);
  assert.match(analytics, /if \(!granted\) return;/);
});
