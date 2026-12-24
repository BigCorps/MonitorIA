import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../app/api/agent/", import.meta.url));
async function routesIn(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...await routesIn(fullPath));
    else if (entry.name === "route.ts") result.push(fullPath);
  }
  return result;
}

// Each VIP Mosaic entry point delegates to a concrete signed protocol with its
// own database scoping and nonce claim. Keep this inventory explicit.
const mosaicProtocols: ReadonlyMap<string, readonly [
  method: string, handler: string, module: string, rpc: string,
]> = new Map([
  ["vip-mosaic/configuration", ["GET", "readVipMosaicConfiguration", "vip-mosaic-configuration", "read_vip_mosaic_configuration"]],
  ["vip-mosaic/diagnostics", ["POST", "receiveVipMosaicDiagnostics", "vip-mosaic-diagnostics", "read_vip_mosaic_configuration"]],
  ["vip-mosaic/evidence", ["POST", "receiveVipMosaicEvidence", "vip-mosaic-evidence", "stage_vip_mosaic_submission_with_frames"]],
  ["vip-mosaic/groups", ["POST", "registerVipMosaicGroup", "vip-mosaic-groups", "register_vip_mosaic_group"]],
  ["vip-mosaic/pair", ["POST", "redeemVipMosaicPairing", "vip-mosaic-pairing", "pair_vip_mosaic_installation"]],
  ["vip-mosaic/publication", ["POST", "publishVipMosaicMedia", "vip-mosaic-publication", "prepare_vip_mosaic_publication"]],
  ["vip-mosaic/setup", ["POST", "receiveVipMosaicSetup", "vip-mosaic-setup-transport", "exchange_vip_mosaic_setup"]],
  ["vip-mosaic/setup-map", ["POST", "receiveVipMosaicSetupMap", "vip-mosaic-setup-map-transport", "exchange_vip_mosaic_setup_map"]],
] as const);

test("all Agent API endpoints enforce PoP, with explicit enrollment and VIP Mosaic protocols", async () => {
  const paths = await routesIn(root);
  assert.ok(paths.length >= 19, "Agent API inventory unexpectedly shrank");
  const exceptions = new Map([
    ["pair", /consume_agent_pairing_code/],
    ["android/pair", /verifyAndroidPairProof\(input\)/],
    ["installation/enroll", /authenticateAgent\(request\)/],
    ["installation/recover", /verifyInstallationHttpRequest\(/],
  ]);
  const delegates = new Map([
    ["android/conventional/pair", /import\s*\{\s*POST as pairAndroid\s*\}\s*from "\.\.\/\.\.\/pair\/route"[\s\S]*return pairAndroid\(request\)/],
    ["android/config", /import\s*\{\s*GET as sharedConfig\s*\}\s*from "\.\.\/\.\.\/config\/route"[\s\S]*return sharedConfig\(request\)/],
    ["android/cameras/[cameraId]/events", /import\s*\{\s*POST as ingest\s*\}\s*from "\.\.\/\.\.\/\.\.\/\.\.\/v2\/cameras\/\[cameraId\]\/events\/route"[\s\S]*await ingest\(request, context\)/],
    ["android/cameras/[cameraId]/pdv/sequences", /import\s*\{\s*POST as ingest\s*\}\s*from ['"]@\/app\/api\/agent\/pdv\/sequences\/route['"][\s\S]*return ingest\(request\)/],
  ]);
  let checked = 0;
  for (const file of paths) {
    const relative = path.relative(root, path.dirname(file)).split(path.sep).join("/");
    const source = await readFile(file, "utf8");
    assert.match(source, /export async function (POST|GET|PATCH|PUT|DELETE)/,
      `Route without HTTP handler: ${relative}`);
    const mosaic = mosaicProtocols.get(relative);
    if (mosaic) {
      const [method, handler, module, rpc] = mosaic;
      const methods = [...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)\b/g)].map(match => match[1]);
      assert.deepEqual(methods, [method], `Unexpected VIP Mosaic methods: ${relative}`);
      assert.ok(source.includes(`import { ${handler} } from "@/src/lib/${module}";`), relative);
      assert.ok(source.includes(`return ${handler}(request,`), relative);
      const transport = await readFile(new URL(`../src/lib/${module}.ts`, import.meta.url), "utf8");
      assert.match(transport, /verifyInstallationSignature\(\{/, relative);
      assert.ok(source.includes(`"${rpc}"`) || transport.includes(`"${rpc}"`), relative);
      checked += 1;
      continue;
    }
    if (relative === "vip-mosaic/pairing-status") {
      assert.deepEqual([...source.matchAll(/export async function (GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)\b/g)]
        .map(match => match[1]), ["GET"]);
      assert.match(source, /verifyInstallationHttpRequest\(request,/);
      assert.match(source, /from\("agent_installation_nonces"\)\.insert/);
      assert.match(source, /from\("vip_mosaic_pairing_codes"\)[\s\S]*?\.eq\("redeemed_agent_id", proof.agentId\)/);
      checked += 1;
      continue;
    }
    if (/await authenticateAgent(?:Camera)?\(/.test(source)) {
      assert.match(source, /const (\w+)\s*=\s*await authenticateAgent(?:Camera)?\([^;]+?\)\.catch\(agentAuthFailure\);\s*if \(\1 instanceof Response\) return \1;/,
        `Agent route must return temporary auth errors before interpreting a denial: ${relative}`);
    }
    const exception = exceptions.get(relative) ?? delegates.get(relative);
    if (exception) {
      assert.match(source, exception, `Security exception changed: ${relative}`);
      checked += 1;
      continue;
    }
    assert.match(source, /authenticateAgent\(|authenticateAgentCamera\(/,
      `Agent route bypassed central PoP-enabled authentication: ${relative}`);
    checked += 1;
  }
  assert.equal(checked, paths.length);
  const cameraAuth = await readFile(new URL("../src/lib/agent-camera.ts", import.meta.url), "utf8");
  assert.match(cameraAuth, /await authenticateAgent\(request\)/,
    "Camera auth must delegate to central PoP enforcement");
  const core = await readFile(new URL("../src/lib/agent-auth.ts", import.meta.url), "utf8");
  assert.match(core, /from\("agent_installation_keys"\)/);
  assert.match(core, /if \(installation\) \{/);
  assert.match(core, /verifyInstallationHttpRequest\(/);
  assert.match(core, /if \(!allowed\) return null/);
  const recovery = await readFile(new URL("../app/api/agent/installation/recover/route.ts", import.meta.url), "utf8");
  assert.match(recovery, /AGENT_V104_INSTALLATION_RECOVERY_ENABLED/);
  assert.match(recovery, /agent_installation_recovery_grants/);
  assert.match(recovery, /rotate_agent_installation_key/);
});
