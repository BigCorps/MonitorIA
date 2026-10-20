import assert from "node:assert/strict";
import test from "node:test";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createMonitoriaMcpServer } from "../src/mcp/server.js";

function rpc(method: string, id: number, params: unknown = {}) {
  return new Request("https://monitoria.cam/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
}

async function readRpc(response: Response) {
  const raw = await response.text();
  const sse = raw.split(/\r?\n/).find((line) => line.startsWith("data:"));
  return JSON.parse(sse ? sse.slice(5).trim() : raw);
}

test("MCP stateless responde initialize e tools/list sem autenticar", async () => {
  const handler = createMcpHandler(() => createMonitoriaMcpServer(null), {
    legacy: "stateless",
  });
  const initialize = await handler.fetch(rpc("initialize", 1, {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "monitoria-security-test", version: "1.0.0" },
  }));
  assert.equal(initialize.status, 200);
  const initialized = await readRpc(initialize);
  assert.equal(initialized.result.serverInfo.name, "MonitorIA");

  const listing = await handler.fetch(rpc("tools/list", 2));
  assert.equal(listing.status, 200);
  const tools = (await readRpc(listing)).result.tools as Array<{
    name: string;
    _meta?: { securitySchemes?: Array<{ type: string }> };
  }>;
  assert.equal(tools.length, 17);
  for (const tool of tools) {
    assert.deepEqual(tool._meta?.securitySchemes, [{ type: "oauth2", scopes: [] }], tool.name);
  }
});

test("MCP handler sem contexto autenticado não executa chamada de ferramenta", async () => {
  const handler = createMcpHandler(() => createMonitoriaMcpServer(null), {
    legacy: "stateless",
  });
  const response = await handler.fetch(rpc("tools/call", 3, {
    name: "get_monitoria_capabilities", arguments: {},
  }));
  // HTTP middleware rejects this before it reaches the handler in production.
  // This asserts defence in depth even if the middleware were bypassed.
  assert.equal(response.status, 200);
  const body = await readRpc(response);
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /Autenticação OAuth necessária/);
  assert.ok(body.result._meta?.["mcp/www_authenticate"]);
});
