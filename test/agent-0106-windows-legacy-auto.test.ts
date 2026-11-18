import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const setup = readFileSync("installer/monitoria.iss", "utf8");
const standardXml = readFileSync("installer/monitoria-service.xml", "utf8");
const legacyXml = readFileSync("installer/monitoria-service-node.xml", "utf8");
const ci = readFileSync(".github/workflows/build-agent-v106-windows-compat.yml", "utf8");

test("apenas o Windows 24/7 usa fallback Node para CPUs sem AVX", () => {
  assert.match(setup, /#ifdef WindowsLegacyCompat\s*#ifndef StoreBuild/);
  assert.match(setup, /IsProcessorFeaturePresent\(39\)/);
  assert.match(setup, /Check: not NeedsNodeLegacy/);
  assert.match(setup, /Check: NeedsNodeLegacy/);
  assert.match(setup, /monitoria-agent-node\.mjs/);
  assert.match(setup, /AgentExecArgs\('setup --file/);
  assert.match(setup, /AgentExecArgs\(Command\)/);
  assert.match(ci, /installer[\\/]monitoria-service-v103\.iss/);
  assert.doesNotMatch(ci, /monitoria-store-v103\.iss|Store-Setup\.exe/);
});

test("servico legado usa Node, mas o Windows moderno mantem Bun", () => {
  assert.match(standardXml, /<executable>%BASE%\\monitoria-agent\.exe<\/executable>/);
  assert.match(standardXml, /<arguments>service<\/arguments>/);
  assert.match(legacyXml, /<executable>%BASE%\\monitoria-agent-node\.exe<\/executable>/);
  assert.match(legacyXml, /<arguments>"%BASE%\\monitoria-agent-node\.mjs" service<\/arguments>/);
  assert.match(ci, /ForceLegacyCpu=1/);
  assert.match(ci, /Node\.js 22/);
  assert.match(ci, /ProgramData/);
});

test("release Windows tem tag nova e nao sobrescreve 1.0.6 nem Store", () => {
  assert.match(ci, /agent-v1\.0\.6-windows-compat1/);
  assert.match(ci, /MONITORIA_DOWNLOADS_PUBLISH_TOKEN/);
  assert.match(ci, /SignCommand/);
  assert.match(ci, /if: github\.event_name == 'push'/);
});
