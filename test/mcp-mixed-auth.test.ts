import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isPublicMcpDiscoveryRequest } from "../src/mcp/public-discovery.js";

const url = "https://monitoria.cam/mcp";
const req = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const message = (method: string, params: unknown = {}) =>
  ({ jsonrpc: "2.0", id: 1, method, params });

test("initialize, listagem e handshake são públicos", async () => {
  for (const method of ["initialize", "tools/list", "ping", "notifications/initialized", "server/discover"]) {
    assert.equal(await isPublicMcpDiscoveryRequest(req(message(method))), true, method);
  }
  assert.equal(await isPublicMcpDiscoveryRequest(new Request(url)), true, "GET legacy returns 405");
});

test("tools/call, métodos desconhecidos e lotes mistos nunca são públicos", async () => {
  for (const body of [
    message("tools/call", { name: "get_evidence" }),
    message("resources/read"),
    message("prompts/get"),
    message("notifications/unrecognized"),
    [message("tools/list"), message("tools/call", { name: "list_sites" })],
    [message("initialize"), { jsonrpc: "2.0", id: 2, result: {} }],
    { method: ["tools/list"] },
    null,
  ]) assert.equal(await isPublicMcpDiscoveryRequest(req(body)), false);
});

test("cargas inválidas ou excessivas não ultrapassam a descoberta pública", async () => {
  assert.equal(await isPublicMcpDiscoveryRequest(new Request(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad",
  })), false);
  assert.equal(await isPublicMcpDiscoveryRequest(req(message("tools/list"), {
    "Content-Type": "text/plain",
  })), false);
  assert.equal(await isPublicMcpDiscoveryRequest(req(message("tools/list", {
    cursor: "x".repeat(70 * 1024),
  }))), false);
  assert.equal(await isPublicMcpDiscoveryRequest(new Request(url, { method: "DELETE" })), false);
});

test("todas as ferramentas continuam atrás do gate OAuth e têm metadados", async () => {
  const server = await readFile(new URL("../src/mcp/server.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../app/mcp/route.ts", import.meta.url), "utf8");
  assert.equal((server.match(/server\.registerTool\(/g) ?? []).length, 17);
  assert.equal((server.match(/_meta: MCP_PROTECTED_TOOL_META,/g) ?? []).length, 17);
  assert.match(server, /securitySchemes:\s*\[\{ type: "oauth2", scopes: \[\] \}\]/);
  assert.match(server, /if \(!context\) \{/);
  assert.match(route, /if \(!publicDiscovery\) \{/);
  assert.match(route, /authenticateMcpRequest\(request\)/);
});
