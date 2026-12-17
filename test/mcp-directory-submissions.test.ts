import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { MCP_PUBLIC_TOOL_NAMES } from "../src/mcp/constants";

const ROOT = "submissions";
const OPENAI = join(ROOT, "openai");
const plugin = JSON.parse(readFileSync(join(OPENAI, "source/.codex-plugin/plugin.json"), "utf8"));
const mcp = JSON.parse(readFileSync(join(OPENAI, "source/.mcp.json"), "utf8"));
const cases = JSON.parse(readFileSync(join(OPENAI, "review/test-cases.json"), "utf8"));
const listing = readFileSync(join(ROOT, "claude/LISTING.md"), "utf8");
const tools = new Set<string>(MCP_PUBLIC_TOOL_NAMES);

function fenced(tag: string) {
  const match = listing.match(new RegExp("```text " + tag + "\\n([\\s\\S]*?)\\n```"));
  assert.ok(match, `bloco ${tag} ausente em LISTING.md`);
  return match[1].trim();
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("cópia do ZIP 1.0.2 aprovado permanece íntegra", () => {
  const [digest, name] = readFileSync(join(OPENAI, "original/SHA256SUMS"), "utf8").trim().split(/\s+/);
  const zip = readFileSync(join(OPENAI, "original", name));
  assert.equal(createHash("sha256").update(zip).digest("hex"), digest);
  assert.equal(digest, "b38bcd68219ff35069bfce74e4b7c5b6738b398d020a13fb2a13cae6f9403d14");
});

test("pacote OpenAI preserva a identidade aprovada e restaura um único MCP", () => {
  assert.equal(plugin.name, "app-6a7212127dd881919903838689b8156b");
  const [major, minor, patch] = String(plugin.version).split(".").map(Number);
  assert.ok(major > 1 || minor > 0 || patch > 2, "versão deve ser maior que 1.0.2");
  assert.equal(plugin.mcpServers, "./.mcp.json");
  assert.equal(plugin.$schema, undefined, "não misturar formato portátil");
  const servers = Object.values(mcp.mcpServers) as any[];
  assert.equal(servers.length, 1);
  assert.equal(servers[0].url, "https://monitoria.cam/mcp");
  assert.equal(servers[0].headers, undefined);
  // .mcp.json Codex: "http" (orientação do suporte) ou ausente; "streamable-http" é do formato portátil.
  assert.equal(servers[0].type, "http");
});

test("autenticação OpenAI corresponde ao contrato real: oauth + DCR, nunca none/mixed", () => {
  const auth = (Object.values(mcp.mcpServers)[0] as any).extensions["com.openai"].auth;
  assert.equal(auth.type, "oauth");
  assert.deepEqual(auth.client, { mode: "dcr" });
  const base = "https://xwejfayeackbrilipgrj.supabase.co/auth/v1/";
  assert.equal(auth.authorizationUrl, `${base}oauth/authorize`);
  assert.equal(auth.tokenUrl, `${base}oauth/token`);
  assert.equal(auth.registrationUrl, `${base}oauth/clients/register`);
  assert.equal(auth.resource, "https://monitoria.cam/mcp");
});

test("listagem OpenAI respeita limites e URLs oficiais", () => {
  const i = plugin.interface;
  assert.ok(i.displayName.length <= 30 && i.shortDescription.length <= 30);
  assert.ok(i.longDescription.length <= 4000 && i.developerName.length <= 80);
  assert.deepEqual(i.capabilities, [], "preserva o valor aprovado no 1.0.2");
  assert.equal(i.developerName, "Bigcorps Tecnologia LTA");
  assert.equal(i.privacyPolicyURL, "https://monitoria.cam/integrations/monitoria-mcp/privacy");
  assert.equal(i.termsOfServiceURL, "https://monitoria.cam/integrations/monitoria-mcp/terms");
  assert.equal(i.supportURL, "https://monitoria.cam/integrations/monitoria-mcp/support");
  assert.ok(i.defaultPrompt.length <= 3 && i.defaultPrompt.every((p: string) => p.length <= 128));
  assert.match(i.longDescription, /informar as pessoas sobre o monitoramento/);
  for (const key of ["apps", "hooks", "skills", "test_credentials", "reviewer_instructions"]) {
    assert.equal(JSON.stringify(plugin).includes(`"${key}"`), false, key);
  }
});

test("casos de revisão OpenAI citam somente ferramentas existentes", () => {
  assert.ok(cases.positive.length >= 5 && cases.negative.length >= 3);
  for (const item of cases.positive) {
    for (const tool of item.tools_triggered) assert.ok(tools.has(tool), tool);
  }
});

test("ZIPs OpenAI correspondem ao SHA256SUMS, ao inventário e são reprodutíveis", () => {
  const sums = readFileSync(join(OPENAI, "artifacts/SHA256SUMS"), "utf8").trim().split("\n").map((line) => line.split(/\s+/));
  const inventory = JSON.parse(readFileSync(join(OPENAI, "artifacts/INVENTORY.json"), "utf8"));
  assert.equal(inventory.review_embedded, false);
  assert.equal(inventory.original.sha256, "b38bcd68219ff35069bfce74e4b7c5b6738b398d020a13fb2a13cae6f9403d14");
  const expected: Record<string, { type: string | null; fields: string[] }> = {
    "monitoria-openai-plugin-1.0.3-minimal-http.zip": { type: "http", fields: ["mcpServers", "version"] },
    "monitoria-openai-plugin-1.0.3-transparency-http.zip": {
      type: "http",
      fields: ["extensions.com.openai.publication.release_notes", "interface.longDescription", "mcpServers", "version"],
    },
    "monitoria-openai-plugin-1.0.3-minimal-notype.zip": { type: null, fields: ["mcpServers", "version"] },
  };
  assert.deepEqual(sums.map(([, name]) => name).sort(), Object.keys(expected).sort());
  for (const [digest, name] of sums) {
    const zip = readFileSync(join(OPENAI, "artifacts", name));
    assert.equal(createHash("sha256").update(zip).digest("hex"), digest, name);
    const variant = inventory.variants.find((v: any) => v.zip === name);
    assert.ok(variant, `${name} ausente no inventário`);
    assert.equal(variant.sha256, digest);
    assert.equal(variant.transport_type, expected[name].type);
    assert.deepEqual(variant.original_vs_updated.map((row: any) => row.field), expected[name].fields, name);
    assert.deepEqual(variant.entries.map((e: any) => e.path), [".codex-plugin/plugin.json", ".mcp.json", "assets/monitoria-icon.svg"]);
    const icon = variant.entries.find((e: any) => e.path === "assets/monitoria-icon.svg");
    assert.equal(icon.sha256, inventory.original_icon_sha256, "ícone aprovado byte a byte");
  }
  let python = true;
  try { execFileSync("python3", ["--version"]); } catch { python = false; }
  if (python) {
    const output = execFileSync("python3", ["-I", join(ROOT, "scripts/build_openai_package.py"), "--check-only"], { encoding: "utf8" });
    for (const [digest, name] of sums) assert.match(output, new RegExp(`OK ${name.replace(/\./g, "\\.")} sha256=${digest}`));
  }
});

test("validador aceita type http ou ausente e recusa transportes do formato portátil", (t) => {
  try { execFileSync("python3", ["--version"]); } catch { t.skip("python3 indisponível"); return; }
  const probe = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('b', sys.argv[1]); b = importlib.util.module_from_spec(spec); spec.loader.exec_module(b)",
    "plugin = json.load(open(sys.argv[2])); out = {}",
    "for t in ['http', None, 'streamable-http', 'sse']:",
    "    mcp = json.load(open(sys.argv[3])); server = mcp['mcpServers']['monitoria']; server.pop('type', None)",
    "    if t: server['type'] = t",
    "    r = b.Report(); b.validate_manifest(plugin, mcp, {'assets/monitoria-icon.svg': b''}, r)",
    "    out[str(t)] = [e for e in r.errors if 'type' in e]",
    "print(json.dumps(out))",
  ].join("\n");
  const result = JSON.parse(execFileSync("python3", ["-I", "-c", probe,
    join(ROOT, "scripts/build_openai_package.py"),
    join(OPENAI, "source/.codex-plugin/plugin.json"),
    join(OPENAI, "source/.mcp.json")], { encoding: "utf8" }));
  assert.deepEqual(result.http, []);
  assert.deepEqual(result.None, []);
  assert.equal(result["streamable-http"].length, 1);
  assert.equal(result.sse.length, 1);
});

test("listagem Claude respeita limites do portal", () => {
  assert.ok(fenced("name").length <= 100);
  assert.ok(fenced("one-liner").length <= 200);
  assert.ok(fenced("description").length <= 2000);
});

test("listagem Claude só cita ferramentas reais e é transparente sobre pessoas", () => {
  for (const [, tool] of listing.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
    assert.ok(tools.has(tool), `ferramenta inexistente citada: ${tool}`);
  }
  const description = fenced("description");
  assert.match(description, /must inform employees, customers and visitors/);
  assert.match(description, /consent where the law requires/);
  assert.match(description, /does not perform facial recognition/);
  assert.match(description, /A person must review/);
  assert.match(description, /\[CURRENT SCOPE\]/, "não omitir a continuidade de pessoas enquanto existir");
  assert.match(description, /cannot verify/);
});

test("materiais não prometem conformidade não comprovada nem contêm segredos", () => {
  const all = files(ROOT).filter((path) => /\.(md|json|py)$/.test(path));
  assert.ok(all.length > 10);
  for (const path of all) {
    const text = readFileSync(path, "utf8");
    // Os scripts de validação contêm os próprios padrões de detecção.
    if (path.startsWith(join(ROOT, "scripts"))) continue;
    assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, `${path}: JWT`);
    assert.doesNotMatch(text, /sb_secret_|sk-[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY/, `${path}: segredo`);
    assert.doesNotMatch(text, /\b(?:o|do|no|pelo|ao) MonitorIA\b/, `${path}: gênero`);
    assert.doesNotMatch(text, /all customers (?:have )?(?:consented|been informed)|everyone is informed/i, `${path}: promessa`);
  }
  assert.ok(existsSync(join(ROOT, "shared/FRONTEND-CHANGES-REQUIRED.md")));
});
