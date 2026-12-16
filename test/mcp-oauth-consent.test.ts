import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const read = (name: string) => readFile(new URL(`../${name}`, import.meta.url), "utf8");

test("OAuth consent jamais consome autorização durante Server Component render", async () => {
  const server = await read("app/oauth/consent/page.tsx");
  const client = await read("app/oauth/consent/oauth-consent-client.tsx");
  assert.doesNotMatch(server, /supabase\.auth\.oauth\.getAuthorizationDetails\s*\(/);
  assert.match(server, /<OAuthConsentClient/);
  assert.match(client, /^"use client";/);
  assert.match(client, /request\.current\s*=\s*createClient\(\)\.auth\.oauth\.getAuthorizationDetails\(authorizationId\)/);
  assert.match(client, /if \(!request\.current\)/);
  assert.match(client, /window\.location\.replace\(data\.redirect_url\)/);
  assert.doesNotMatch(client, /window\.location\.(?:assign|replace)\(authorizationId\)/);
});

test("se autorização foi consumida, a interface não tenta recriar código nem liberar token", async () => {
  const source = await read("app/oauth/consent/oauth-consent-client.tsx");
  assert.match(source, /state === "unavailable"/);
  assert.match(source, /Volte ao aplicativo em\s+que iniciou a conexão/);
  assert.doesNotMatch(source, /(?:Volte ao|continuar no) ChatGPT/);
  assert.doesNotMatch(source, /service_role|MCP_STATIC_TEST_TOKEN/);
});

test("controle de organizações preservado no consentimento, inclusive VIP com associação regular", async () => {
  const server = await read("app/oauth/consent/page.tsx");
  const client = await read("app/oauth/consent/oauth-consent-client.tsx");
  assert.match(server, /\.from\("organization_members"\)/);
  assert.match(client, /name="organization_ids"/);
  assert.match(client, /disabled=\{!organizations\.length\}/);
  const decision = await read("app/api/oauth/decision/route.ts");
  assert.match(decision, /\.in\("organization_id", requestedOrganizations\)/);
  assert.match(decision, /supabase\.auth\.oauth\.approveAuthorization\(authorizationId\)/);
});
