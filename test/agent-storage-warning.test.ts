import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { classifyAgentDiskWarning, AGENT_HEALTH_MAX_AGE_MS } from "../src/lib/agent-storage-status";

const GB = 1024 ** 3;
const NOW = Date.parse("2026-10-20T22:00:00Z");
const recent = new Date(NOW - 60_000).toISOString();

test("warning levels mirror the Agent 10/6/4 GiB thresholds", () => {
  assert.equal(classifyAgentDiskWarning(12 * GB, recent, NOW), null);
  assert.equal(classifyAgentDiskWarning(10 * GB, recent, NOW), null);
  assert.equal(classifyAgentDiskWarning(9 * GB, recent, NOW)?.level, "attention");
  assert.equal(classifyAgentDiskWarning(6 * GB, recent, NOW)?.level, "attention");
  assert.equal(classifyAgentDiskWarning(5 * GB, recent, NOW)?.level, "warning");
  assert.equal(classifyAgentDiskWarning(3 * GB, recent, NOW)?.level, "critical");
});

test("stale, missing and invalid health must not create false storage warnings", () => {
  assert.equal(classifyAgentDiskWarning(1 * GB, new Date(NOW - AGENT_HEALTH_MAX_AGE_MS - 1).toISOString(), NOW), null);
  assert.equal(classifyAgentDiskWarning(null, recent, NOW), null);
  assert.equal(classifyAgentDiskWarning(NaN, recent, NOW), null);
  assert.equal(classifyAgentDiskWarning(-1, recent, NOW), null);
  assert.equal(classifyAgentDiskWarning(1 * GB, null, NOW), null);
  assert.equal(classifyAgentDiskWarning(1 * GB, new Date(NOW + 120_000).toISOString(), NOW), null);
});

test("Overview and Events share organization-scoped warnings", async () => {
  const [home, events, data, warning] = await Promise.all([
    readFile(new URL("../app/dashboard/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/events/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/lib/agent-storage-health.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/dashboard/agent-storage-warning.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(home, /<AgentStorageWarning warnings=\{diskWarnings\}/);
  assert.match(events, /<AgentStorageWarning warnings=\{diskWarnings\}/);
  assert.match(data, /\.eq\("organization_id", organizationId\)/);
  assert.match(data, /\.eq\("agent_id", agent\.id\)/);
  assert.match(warning, /Não apague a pasta do MonitorIA/);
});
