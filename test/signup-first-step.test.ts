import assert from "node:assert/strict";
import test from "node:test";
import { signupFirstStepReady } from "../src/lib/signup-first-step";
import { normalizeIndustry } from "../src/lib/onboarding-intake";
import { readFileSync } from "node:fs";

test("cadastro deixa avançar com duas câmeras mesmo sem selecionar ramo", () => {
  assert.equal(signupFirstStepReady("2"), true);
  assert.equal(normalizeIndustry(""), "Outro");
});
test("cadastro limita quantidade de câmeras, sem aceitar fração ou valor vazio", () => {
  for (const invalid of ["", "0", "65", "1.5", "NaN", "-2", "1e2"]) {
    assert.equal(signupFirstStepReady(invalid), false, invalid);
  }
  for (const valid of ["1", "2", "64"]) {
    assert.equal(signupFirstStepReady(valid), true, valid);
  }
});
test("aviso de conta duplicada não interrompe o cadastro e o botão é acessível", () => {
  const page = readFileSync("app/login/page.tsx", "utf8");
  const wizard = readFileSync("app/login/signup-wizard.tsx", "utf8");
  const css = readFileSync("app/login/signup-wizard.module.css", "utf8");
  assert.doesNotMatch(page, /Já usou este e-mail no MonitorIA\?/);
  assert.match(wizard, /signupFirstStepReady\(draft\.cameraCount\)/);
  assert.match(wizard, /goToStep\(2\)/);
  assert.match(wizard, /aria-pressed/);
  assert.match(css, /position: sticky/);
});
