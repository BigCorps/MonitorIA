import assert from "node:assert/strict";
import test from "node:test";
import { candidatePlanFeatures, quoteCandidate, quoteCandidateCount } from "../src/billing/catalog-v2";
import { candidateCatalog, parseCandidateCatalog } from "../src/billing/catalog-v2-default";
import { historicalAssetPath, historicalEngine, historySelection, replayMatches, replayReport, type HistoryCase } from "../src/inference-lab/contract";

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

test("historical engine and imported result must be unambiguous and belong to the export", () => {
  assert.equal(historicalEngine("openai", "gpt-6-luna"), "Luna");
  assert.equal(historicalEngine("deepinfra", "inclusionAI/Ling-3.0-flash-VL"), "Ling");
  assert.equal(historicalEngine("openai", "inclusionAI/Ling-3.0-flash-VL"), null);
  const org = "7b8ad6f1-d113-445a-8211-5c51f6acca5d";
  const eventId = "63fbbb24-cc1b-4a01-a56a-07a4510c8963";
  const cameraId = "abff4034-2e75-462f-a985-098f1c734e7f";
  const manifestSha256 = "a".repeat(64);
  const report = replayReport.parse({ schemaVersion: "monitoria-replay/1", externalAiCalls: 0, organizationId: org,
    manifestSha256, cases: [{ eventId, cameraId, status: "completed" }] });
  const original = { organizationId: org, cases: [{ eventId, cameraId } as HistoryCase] };
  assert.equal(replayMatches(report, original, manifestSha256), true);
  assert.equal(replayMatches(report, original, "b".repeat(64)), false);
  assert.equal(replayMatches(report, { ...original, organizationId: cameraId }, manifestSha256), false);
  assert.equal(historySelection.safeParse({ eventIds: [eventId, eventId] }).success, false);
});

test("historical storage paths stay inside the event camera namespace", () => {
  assert.equal(historicalAssetPath("org/camera/day/clip.mp4", "org", "camera"), true);
  assert.equal(historicalAssetPath("org/camera/../other/clip.mp4", "org", "camera"), false);
  assert.equal(historicalAssetPath("org/camera/%2e%2e/clip.mp4", "org", "camera"), false);
  assert.equal(historicalAssetPath("org/other/day/clip.mp4", "org", "camera"), false);
});


test("commercial feature preview never serializes candidate monetary values", () => {
  const plans = candidatePlanFeatures(candidateCatalog);
  assert.equal(plans.length, 3);
  for (const plan of plans) {
    assert.deepEqual(Object.keys(plan).sort(), ["cloudEvidenceDays", "code", "displayName", "features", "localEvidenceDays", "metadataRetentionDays"]);
  }
  assert.equal(plans[2].features.includes("avisos"), true);
});
