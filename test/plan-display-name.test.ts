import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { analysisPlanDisplayName } from "../src/lib/analysis-plans";

test("customer screens show 'Detalhado', never the technical code 'intensive'", () => {
  assert.equal(analysisPlanDisplayName("intensive"), "Detalhado");
  assert.equal(analysisPlanDisplayName(" INTENSIVE "), "Detalhado");
  assert.equal(analysisPlanDisplayName("standard"), "Equilibrado");
  assert.equal(analysisPlanDisplayName("basic"), "Econômico");
  assert.equal(analysisPlanDisplayName("vip_custom"), "Personalizado");
  assert.equal(analysisPlanDisplayName(null), "Personalizado");
  const profile = readFileSync("app/dashboard/profile/page.tsx", "utf8");
  assert.match(profile, /getManagedBilling\(profile\.organization\.id\)/);
  assert.match(profile, /Plano \{managed \? "Personalizado" : analysisPlanDisplayName\(profile\.organization\.planCode\)\}/);
  assert.doesNotMatch(profile, /Plano \{profile\.organization\.planCode\}/);
  const event = readFileSync("app/dashboard/events/[eventId]/page.tsx", "utf8");
  assert.match(event, /if \(key === "planCode"\) return analysisPlanDisplayName\(value\);/);
  for (const file of ["app/dashboard/page.tsx", "app/dashboard/cameras/[cameraId]/page.tsx", "app/dashboard/recordings/recordings-client.tsx"])
    assert.match(readFileSync(file, "utf8"), /intensive: "Detalhado"/, file);
});
