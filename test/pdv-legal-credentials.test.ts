import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { decryptPdvCredentials, encryptPdvCredentials,getOfficialPdvCredentials } from "../src/pdv-legal/credentials";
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

 test("branch-specific official credential stays encrypted and does not replace master access",()=>{
  const key=randomBytes(32).toString("base64");
  const legacy={code:"31142",apiToken:"SYNTHETIC_MASTER",clientId:"31142"};
  const envelope={...legacy,officialBranchCode:"37766",officialApiToken:"SYNTHETIC_BRANCH"};
  const encoded=encryptPdvCredentials(orgA,envelope,key);
  assert.doesNotMatch(encoded,/SYNTHETIC|37766/);
  const saved=decryptPdvCredentials(orgA,encoded,key);
  assert.equal(saved.apiToken,legacy.apiToken);
  assert.deepEqual(getOfficialPdvCredentials(saved,"37766"),{code:"37766",apiToken:"SYNTHETIC_BRANCH",clientId:"37766"});
  assert.equal(getOfficialPdvCredentials(legacy,"37766"),null);
  assert.throws(()=>getOfficialPdvCredentials(saved,"37651"),/scope_invalid/);
  assert.throws(()=>getOfficialPdvCredentials({...legacy,officialBranchCode:"37766"},"37766"),/scope_invalid/);
});
