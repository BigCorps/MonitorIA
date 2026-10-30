import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

test("timeouts and camera metadata failures cannot become empty successful storage totals", async () => {
  const output = ts.transpileModule(readFileSync(new URL("../src/lib/retention-data.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const failure of ["usage", "camera"]) {
    const exports: Record<string, any> = {};
    const db = {
      rpc: async () => ({ data: failure === "usage" ? null : [], error: failure === "usage" ? { message: "statement timeout" } : null }),
      from() { return { select() { return this; }, eq() { return Promise.resolve({ data: [], error: failure === "camera" ? { message: "unavailable" } : null }); } }; },
    };
    runInNewContext(output, { exports, console: { error() {} }, require: () => ({ createClient: async () => db }) });
    await assert.rejects(exports.getOrganizationRetentionUsage("org"), /storage_usage_unavailable/);
  }
});
