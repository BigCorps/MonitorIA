import assert from "node:assert/strict";
import test from "node:test";
import { normalizePersistedCameraInstructions } from "../src/lib/legacy-profile-instructions";
import { CameraProfileSchema } from "../src/contracts/camera-profile";

test("legado com objetivos e instrucoes acima de 300 caracteres continua analisavel sem perda de texto", () => {
  const goal = Array.from({length: 100}, (_, i) => `objetivo${i}`).join(" ");
  const ignore = Array.from({length: 90}, (_, i) => `ignorar${i}`).join(" ");
  const monitoringGoals = normalizePersistedCameraInstructions([goal]);
  const ignoreInstructions = normalizePersistedCameraInstructions([ignore]);

  assert.ok(monitoringGoals.length > 1);
  assert.ok(ignoreInstructions.length > 1);
  assert.equal(monitoringGoals.join(" "), goal);
  assert.equal(ignoreInstructions.join(" "), ignore);
  assert.ok([...monitoringGoals, ...ignoreInstructions].every(value => value.length <= 300));

  const profile = CameraProfileSchema.safeParse({
    cameraId: "0d161b00-3643-4908-a40b-e22f90f16c2e",
    profileVersion: 1,
    environmentDescription: "Caixa de loja com camera de PDV.",
    monitoringGoals,
    ignoreInstructions,
    zones: [],
    timezone: "America/Sao_Paulo",
  });
  assert.equal(profile.success, true);
});

test("limita quantidade, conserva textos validos e trata conteudo ausente", () => {
  assert.deepEqual(normalizePersistedCameraInstructions(null), []);
  assert.deepEqual(normalizePersistedCameraInstructions(["  meta simples  "]), ["meta simples"]);
  const enormous = "x".repeat(25_000);
  const result = normalizePersistedCameraInstructions([enormous]);
  assert.equal(result.length, 30);
  assert.ok(result.every(x => x.length <= 300 && x.length > 0));
});
