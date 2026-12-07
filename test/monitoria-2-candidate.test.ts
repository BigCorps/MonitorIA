import assert from "node:assert/strict";
import test from "node:test";
import { candidatePlanFeatures, quoteCandidate, quoteCandidateCount } from "../src/billing/catalog-v2";
import { candidateCatalog, parseCandidateCatalog } from "../src/billing/catalog-v2-default";

test("fixed marginal amounts use only the corresponding position", () => {
  const quote = quoteCandidateCount(candidateCatalog, "basic", 25);
  const prices = quote.items.map(({ totalAmountCents }) => totalAmountCents);
  assert.deepEqual([0, 2, 4, 8, 16, 24].map((index) => prices[index]), [3990, 3590, 3190, 2790, 2390, 1990]);
  assert.equal(quote.totalCents, 71350);
  assert.equal(quote.discountCents, 28400);
});

test("mixed cameras keep existing high-to-low marginal position ordering", () => {
  const quote = quoteCandidate(candidateCatalog, [
    { cameraId: "x", cameraName: "X", planCode: "basic" },
    { cameraId: "y", cameraName: "Y", planCode: "standard" },
    { cameraId: "z", cameraName: "Z", planCode: "intensive" },
  ]);
  assert.deepEqual(quote.items.map(({ cameraId, totalAmountCents }) => [cameraId, totalAmountCents]), [
    ["z", 9990], ["y", 5990], ["x", 3590],
  ]);
  const invalid = structuredClone(candidateCatalog);
  invalid.bands[1].minimumPosition = 4;
  assert.throws(() => parseCandidateCatalog(JSON.stringify(invalid)));
});

test("commercial feature preview never serializes candidate monetary values", () => {
  const plans = candidatePlanFeatures(candidateCatalog);
  assert.equal(plans.length, 3);
  for (const plan of plans) {
    assert.deepEqual(Object.keys(plan).sort(), ["cloudEvidenceDays", "code", "displayName", "features", "localEvidenceDays", "metadataRetentionDays"]);
  }
  assert.equal(plans[2].features.includes("avisos"), true);
});
