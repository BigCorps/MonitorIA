import assert from "node:assert/strict";
import test from "node:test";
import { buildVisionStableContext } from "../src/vision/prompt.js";

const viaNorteCameraId = "9237b444-7901-47ba-bbce-05b519cec44f";
const otherCameraId = "0a9a26c1-4c81-4596-a104-959ce305e355";

function contextForCamera(cameraId: string) {
  const input = {
    profile: {
      cameraId,
      profileVersion: 4,
      environmentDescription: "Supermercado com balcão",
      monitoringGoals: ["Monitorar consumo e ocultação de mercadorias"],
      ignoreInstructions: ["Ignorar exposição estática de produtos"],
      timezone: "America/Sao_Paulo",
      zones: [{
        id: "556793b8-19a1-40b9-921d-5b5682cb06d7",
        name: "Expositor fixo",
        type: "general" as const,
        personRoleHint: "none" as const,
        description: "Produtos expostos são referência estática.",
        polygon: [
          { x: 0.2, y: 0.8 },
          { x: 0.6, y: 0.4 },
          { x: 0.7, y: 0.6 },
        ],
      }],
      staffProfiles: [],
      visualEntities: [],
      intelligence: { mode: "auto", sceneDensity: "normal" },
    },
    analysisMode: "balanced",
  } as unknown as Parameters<typeof buildVisionStableContext>[0];
  return JSON.parse(buildVisionStableContext(input)) as {
    cameraProfile: { zones: Array<{ polygon?: Array<{ x: number; y: number }> }>; zoneGeometryInstructions?: string };
  };
}

test("Via Norte: prompt recebe polígonos normalizados das zonas", () => {
  const context = contextForCamera(viaNorteCameraId);
  assert.equal(context.cameraProfile.zones[0]?.polygon?.[0]?.x, 0.2);
  assert.match(context.cameraProfile.zoneGeometryInstructions ?? "", /x=0 esquerda/);
  assert.match(context.cameraProfile.zoneGeometryInstructions ?? "", /não são áreas restritas/i);
});

test("Outros clientes mantêm prompt e consumo sem geometria adicional", () => {
  const context = contextForCamera(otherCameraId);
  assert.equal(context.cameraProfile.zones[0]?.polygon, undefined);
  assert.equal(context.cameraProfile.zoneGeometryInstructions, undefined);
});
