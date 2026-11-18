import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeBrazilWhatsapp, WHATSAPP_E164_PATTERN } from "../src/cloud-assisted/whatsapp-contact";
import { contactUpdateSchema, requestSchema } from "../src/cloud-assisted/contract";

const request = {
  siteId: "00000000-0000-4000-8000-000000000001",
  mode: "cloud_assisted" as const, protocol: "other" as const,
};
test("normaliza celular/telefone brasileiro e rejeita valores inválidos", () => {
  assert.equal(normalizeBrazilWhatsapp("(11) 99999-8888"), "+5511999998888");
  assert.equal(normalizeBrazilWhatsapp("+55 (55) 99999-8888"), "+5555999998888");
  assert.equal(normalizeBrazilWhatsapp("11 3333-4444"), "+551133334444");
  for (const invalid of ["", "123", "+1 202 555 0101", "1199999999999999999", "http://example.com"]) {
    assert.equal(normalizeBrazilWhatsapp(invalid), null);
  }
});
test("pedido só aceita telefone junto com consentimento explícito", () => {
  const phone = "+5511999998888";
  assert.equal(WHATSAPP_E164_PATTERN.test(phone), true);
  assert.equal(requestSchema.safeParse({ ...request, contactWhatsapp: phone, contactConsent: true }).success, true);
  assert.equal(requestSchema.safeParse({ ...request, contactWhatsapp: phone }).success, false);
  assert.equal(requestSchema.safeParse({ ...request, contactWhatsapp: phone, contactConsent: false }).success, false);
  assert.equal(requestSchema.safeParse(request).success, true); // compatibilidade com clientes já existentes
  assert.equal(contactUpdateSchema.safeParse({ requestId: request.siteId, contactWhatsapp: phone, contactConsent: true }).success, true);
  assert.equal(contactUpdateSchema.safeParse({ requestId: request.siteId, contactWhatsapp: "123", contactConsent: true }).success, false);
});
