import assert from "node:assert/strict";
import test from "node:test";
import { vipCommercialCopyEnabled, vipCommercialLandingCopy, vipHero, vipProof, vipFaq, vipSolutionProfiles } from "../src/lib/vip-landing-content";

test("commercial landing changes require an explicit flag on preview, never production", () => {
  assert.equal(vipCommercialCopyEnabled({}), false);
  assert.equal(vipCommercialCopyEnabled({ VERCEL_ENV: "production", MONITORIA_COMMERCIAL_PREVIEW_ENABLED: "1" }), false);
  assert.equal(vipCommercialCopyEnabled({ VERCEL_ENV: "preview", MONITORIA_COMMERCIAL_PREVIEW_ENABLED: "1" }), true);
  const legacy = vipCommercialLandingCopy(false);
  assert.equal(legacy.hero, vipHero);
  assert.equal(legacy.proof, vipProof);
  assert.equal(legacy.faq, vipFaq);
  assert.equal(legacy.profiles, vipSolutionProfiles);
  assert.equal(legacy.minimumCameras, 10);
});
test("candidate preserves the visual structure and does not introduce price claims", () => {
  const copy = vipCommercialLandingCopy(true);
  assert.equal(copy.hero.titleFirst, vipHero.titleFirst);
  assert.equal(copy.hero.titleSecond, vipHero.titleSecond);
  assert.equal(copy.proof.length, vipProof.length);
  assert.equal(copy.profiles.length, vipSolutionProfiles.length);
  assert.equal(copy.faq.length, vipFaq.length);
  assert.equal(copy.minimumCameras, 1);
  assert.doesNotMatch(JSON.stringify(copy), /R\$|\d+[,.]\d{2}\s*(?:por câmera|mensais)/i);
});
