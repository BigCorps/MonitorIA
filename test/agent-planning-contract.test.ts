import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("skills BigCorps de revisão estão instaladas no caminho de projeto", () => {
  const quick = ".agents/skills/grill-me/SKILL.md";
  const documented = ".agents/skills/grill-with-docs/SKILL.md";
  const protocol = "docs/agents/BIGCORPS-PLANNING.md";
  for (const path of [quick, documented, protocol]) {
    assert.ok(existsSync(path), `ausente: \${path}`);
  }
  assert.match(read(quick), /^name: grill-me$/m);
  assert.match(read(documented), /^name: grill-with-docs$/m);
  assert.match(read(quick), /^disable-model-invocation: true$/m);
  assert.match(read(documented), /^disable-model-invocation: true$/m);
});

test("revisão de requisitos respeita contratos, gates e proibição de publicação tácita", () => {
  const agents = read("AGENTS.md");
  const protocol = read("docs/agents/BIGCORPS-PLANNING.md");
  const quick = read(".agents/skills/grill-me/SKILL.md");
  const documented = read(".agents/skills/grill-with-docs/SKILL.md");

  assert.match(agents, /BIGCORPS-PLANNING\.md/);
  assert.match(agents, /nunca prevalecem sobre código\/testes\/migrations/i);
  assert.match(protocol, /sem merge na `main` sem autorização explícita/i);
  assert.match(protocol, /não são ferramentas de segurança infalíveis/i);
  assert.match(quick, /não autoriza push, merge, deploy/i);
  assert.match(documented, /não.*sobrepõem|nunca.*sobrepõem|nunca.*sobrepõem as fontes canônicas/i);
  assert.match(documented, /ADRs/i);
});
