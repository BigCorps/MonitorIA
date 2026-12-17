import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { PassThrough } from "node:stream";
import { createRequire } from "node:module";
import React from "react";
import { renderToPipeableStream } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);

test("storage shows navigation and loading before slow metrics, then streams the result", async () => {
  let resolveUsage!: (value: unknown[]) => void;
  const usage = new Promise<unknown[]>(resolve => { resolveUsage = resolve; });
  const exports: Record<string, any> = {};
  const output = ts.transpileModule(readFileSync(new URL("../app/dashboard/storage/page.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  runInNewContext(output, { exports, require(name: string) {
    if (name === "react" || name === "react/jsx-runtime") return require(name);
    if (name === "next/link") return { default: "a", __esModule: true };
    if (name === "next/navigation") return { redirect() { throw Error("unexpected redirect"); } };
    if (name.endsWith("/auth")) return { requireAuthenticatedUser: async () => ({ id: "user", email: "test@example.com" }) };
    if (name.endsWith("/dashboard-data")) return { getCurrentOrganization: async () => ({ id: "org", name: "Example" }) };
    if (name.endsWith("/managed-billing")) return { getManagedBilling: async (organizationId: string) => {
      assert.equal(organizationId, "org");
      return null;
    } };
    if (name.endsWith("/retention-data")) return { getOrganizationRetentionUsage: () => usage, formatStorageBytes: () => "0 B" };
    if (name === "./storage-shell") return { StorageShell: ({children}: any) => React.createElement("main", null, React.createElement("nav", null, "Configurações"), children) };
    if (name.endsWith("/computer-storage")) return { getComputerStorage: async () => [] };
    if (name === "../dashboard-sidebar") return { DashboardSidebar: () => React.createElement("aside", null, "Menu") };
    if (name === "../dashboard-section-tabs") return { DashboardSectionTabs: () => React.createElement("nav", null, "Configurações") };
    if (name === "./storage-loading") return { StorageLoading: () => React.createElement("div", { role: "status" }, "Calculando os dados armazenados") };
    if (name.endsWith(".css")) return { default: {}, __esModule: true };
    throw Error(name);
  } });
  const page = await exports.default();
  const sink = new PassThrough();
  let html = "";
  let signalShell!: () => void;
  const shell = new Promise<void>(resolve => { signalShell = resolve; });
  const finished = new Promise<void>((resolve, reject) => { sink.on("end", resolve); sink.on("error", reject); });
  sink.on("data", chunk => { html += chunk.toString(); });
  const stream = renderToPipeableStream(page, { onShellReady() { stream.pipe(sink); signalShell(); } });
  try {
    await shell;
    assert.match(html, /Configurações/);
    assert.match(html, /Calculando os dados armazenados/);
    assert.doesNotMatch(html, /Nenhuma fonte disponível/);
    resolveUsage([]);
    await finished;
    assert.match(html, /Nenhuma fonte disponível/);
  } finally { stream.abort(); }
});
