import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { decryptPdvCredentials, encryptPdvCredentials } from "../src/pdv-legal/credentials";
const orgA = "00000000-0000-4000-8000-000000000001";
const orgB = "00000000-0000-4000-8000-000000000002";
test("PDV Legal: cifra autenticada não revela segredo e vincula à organização", () => {
  const key = randomBytes(32).toString("base64");
  const payload = { code: "CODIGO", apiToken: "SEGREDO-API", clientId: "CLIENTE-ID" };
  const encoded = encryptPdvCredentials(orgA, payload, key);
  assert.doesNotMatch(encoded, /SEGREDO|CODIGO/);
  assert.deepEqual(decryptPdvCredentials(orgA, encoded, key), payload);
  assert.throws(() => decryptPdvCredentials(orgB, encoded, key));
  assert.notEqual(encryptPdvCredentials(orgA, payload, key), encoded);
});
test("PDV Legal: não aceita material de chave inválido", () => {
  assert.throws(() => encryptPdvCredentials(orgA, { code: "a", apiToken: "b", clientId: "c" }, "not-base64"));
});
