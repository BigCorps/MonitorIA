import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cloudEmailContent } from "../src/lib/cloud-assisted-notification";

test("cloud assistance email shows customer and equipment without injecting HTML", () => {
  const mail = cloudEmailContent({
    id: "906b738b-58e3-49aa-8de8-2016e114e0c2",
    mode: "cloud_assisted",
    organization: "Cliente <Teste>",
    site: "Loja Central",
    requester: "contato@example.invalid",
    createdAt: "2026-11-16T12:00:00Z",
    equipment: { systemKind: "app_camera", brand: "Intelbras", model: "iM3 C",
      appName: "Mibo", cameraCount: 1, viewingPlace: "phone",
      notes: "SECRET_NEVER_TRANSMIT", credential: "secret" },
  });
  assert.match(mail.subject, /Cliente/);
  assert.match(mail.text, /Intelbras/);
  assert.match(mail.text, /iM3 C/);
  assert.match(mail.text, /contato@example.invalid/);
  assert.match(mail.html, /Cliente &lt;Teste&gt;/);
  assert.doesNotMatch(mail.html, /<Teste>/);
  assert.doesNotMatch(mail.text + mail.html, /SECRET_NEVER_TRANSMIT|credential: secret/i);
});

test("server and browser forbid credential fields in the request contract", () => {
  const schema = readFileSync("src/cloud-assisted/contract.ts", "utf8");
  const client = readFileSync("src/cloud-assisted/dual-route-gateway.ts", "utf8");
  assert.match(schema, /cloudEquipmentSchema/);
  assert.match(client, /cameraCount: intake\.cameraCount/);
  assert.doesNotMatch(client, /notes: intake\.notes/);
  assert.doesNotMatch(client, /password: intake\./);
});

test("assisted request is persisted even when mail delivery fails", () => {
  const route = readFileSync("app/api/onboarding/cloud-assisted/route.ts", "utf8");
  assert.match(route, /await deliverCloudAssistedAlert\(data\.id\)/);
  assert.match(route, /catch \{/);
  assert.match(route, /receipt: \{ id: data\.id, revision: data\.revision \}/);
});
