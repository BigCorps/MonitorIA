import assert from "node:assert/strict";
import test from "node:test";
import { buildVisionStableContext, buildVisionEventContext } from "../src/vision/prompt.js";

const organizationId = "a9916a63-3476-42c9-b2a0-082e8ef87e63";
const cameraId = "c927eeda-ba4f-4ab7-9a60-d5a96f73227a";
const otherCamera = "0a9a26c1-4c81-4596-a104-959ce305e355";
function input(camera = cameraId, org = organizationId) {
  return {
    organizationId: org,
    eventId: "test",
    startedAt: "2026-12-04T11:00:00Z",
    endedAt: "2026-12-04T11:00:10Z",
    localMetrics: {},
    frames: [],
    profile: {
      cameraId: camera,
      profileVersion: 5,
      environmentDescription: "Via pública",
      monitoringGoals: [],
      ignoreInstructions: [],
      timezone: "America/Sao_Paulo",
      zones: [{
        id: "zone", name: "Calçada", type: "general",
        personRoleHint: "none", description: "",
        polygon: [{ x: 0.2, y: 0.8 }, { x: 0.6, y: 0.4 }, { x: 0.7, y: 0.6 }],
      }],
      staffProfiles: [],
      visualEntities: [],
      intelligence: { mode: "auto", sceneDensity: "normal" },
    },
    recentOperationalContext: [
      { startedAt: "2026-12-04T10:00:00Z", endedAt: "2026-12-04T10:00:01Z", primaryEventType: "zone_intrusion", headline: "Veículo burgundy invade calçada", summary: "Possível entrada" },
      { startedAt: "2026-12-04T10:01:00Z", endedAt: "2026-12-04T10:01:01Z", primaryEventType: "zone_intrusion", headline: "Veículo cor de vinho", summary: "Possível invasão" },
      { startedAt: "2026-12-04T10:02:00Z", endedAt: "2026-12-04T10:02:01Z", primaryEventType: "person_present", headline: "Pessoa com mochila na calçada", summary: "Pessoa presente" },
      { startedAt: "2026-12-04T10:03:00Z", endedAt: "2026-12-04T10:03:01Z", primaryEventType: "vehicle_entered", headline: "Veículo cor de vinho entra no posto", summary: "Entrada" }
    ],
  } as unknown as Parameters<typeof buildVisionStableContext>[0];
}
test("Posto: geometria e orientação temporal para não confundir estacionamento com intrusão", () => {
  const p = JSON.parse(buildVisionStableContext(input())).cameraProfile;
  assert.equal(p.zones[0].polygon[0].x, 0.2);
  assert.match(p.streetMotionInstructions.join(" "), /dois momentos reais/);
  assert.match(p.streetMotionInstructions.join(" "), /roupas e acessórios/);
  assert.match(p.streetMotionInstructions.join(" "), /no_relevant_change/);
});
test("Posto: histórico repetido de intrusão não é reenviado, mas pedestre e entrada legítima permanecem", () => {
  const events = JSON.parse(buildVisionEventContext(input())).recentOperationalContext;
  assert.deepEqual(events.map((e: { primaryEventType: string }) => e.primaryEventType), ["person_present", "vehicle_entered"]);
});
test("Outras câmeras conservam o contexto original", () => {
  const value = input(otherCamera);
  const p = JSON.parse(buildVisionStableContext(value)).cameraProfile;
  assert.equal(p.zones[0].polygon, undefined);
  assert.equal(p.streetMotionInstructions, undefined);
  assert.equal(JSON.parse(buildVisionEventContext(value)).recentOperationalContext.length, 4);
  assert.equal(JSON.parse(buildVisionEventContext(input(cameraId, "other"))).recentOperationalContext.length, 4);
});
