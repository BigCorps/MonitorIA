import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { GET } from "../app/api/agent/inference-profile/route";
import { fetchOrdinaryInferenceProfile } from "../agent/src/api";
import { OrdinaryProfileSync } from "../agent/src/ordinary-profile-sync";
import type { RemoteCamera } from "../agent/src/types";
import { setInstallationSigner } from "../agent/src/v104/signer-state";
import { generateInstallationIdentity } from "../src/lib/agent-installation-proof";
import { hashAgentToken } from "../src/lib/agent-security";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [org, site, agent, camera, profile, zone, foreignOrg, otherSite, foreignCamera, otherCamera, newer] =
  Array.from({ length: 11 }, (_, index) => id(index + 1)) as string[];
const token = "mta_ordinary_profile_test";
const base = "http://127.0.0.1:9971";
const database = "http://127.0.0.1:9972";
type Row = Record<string, unknown>;

test("signed ordinary-profile API and Agent cache honor live scope and profile revisions", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "ordinary-profile-api-"));
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };
  const identity = generateInstallationIdentity();
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: database,
    SUPABASE_SERVICE_ROLE_KEY: "ordinary-local-test-only",
    MONITORIA_AGENT_SECRET: "ordinary-local-auth-test-secret-32-chars",
    MONITORIA_CONFIG_DIR: root,
  });
  delete process.env.MONITORIA_ORDINARY_PROFILE_SYNC;
  t.after(async () => {
    setInstallationSigner(null);
    globalThis.fetch = originalFetch;
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    await rm(root, { recursive: true, force: true });
  });

  const agentRow = {
    id: agent, organization_id: org, site_id: site, status: "online", platform: "linux",
    agent_token_hash: hashAgentToken(token),
  };
  const links = [camera, foreignCamera, otherCamera].map(camera_id =>
    ({ agent_id: agent, camera_id, enabled: true, encrypted_rtsp_config: "disposable-local-fixture" }));
  const entitlement = { camera_id: camera, organization_id: org, monitoring_allowed: true };
  const cameraRow = { id: camera, organization_id: org, site_id: site };
  const activeProfile = {
    id: profile, organization_id: org, camera_id: camera, version: 1, is_active: true,
    environment_description: "Recepção", monitoring_goals: ["Observar circulação"],
    ignore_instructions: [], profile_metadata: { operationalContext: "entrance", private: "fixture-private" },
  };
  const region = {
    id: zone, organization_id: org, camera_profile_id: profile, name: "Balcão", zone_type: "ignore",
    polygon: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }],
  };
  const rows: Record<string, Row[]> = {
    agents: [agentRow],
    agent_installation_keys: [{ agent_id: agent, key_id: identity.keyId, public_key_pem: identity.publicKeyPem }],
    agent_cameras: links,
    cameras: [cameraRow, { id: foreignCamera, organization_id: foreignOrg, site_id: site },
      { id: otherCamera, organization_id: org, site_id: otherSite }],
    sites: [{ id: site, organization_id: org, timezone: "America/Sao_Paulo" }],
    camera_entitlements: [entitlement, ...[foreignCamera, otherCamera].map(camera_id =>
      ({ ...entitlement, camera_id }))],
    camera_profiles: [activeProfile, ...[foreignCamera, otherCamera].map(camera_id =>
      ({ ...activeProfile, id: id(camera_id === foreignCamera ? 51 : 52), camera_id }))],
    camera_zones: [region, { ...region, id: id(53), organization_id: foreignOrg, name: "Zona alheia" }],
  };
  const nonces = new Set<string>();
  let databaseError: string | undefined;
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === base) return GET(new NextRequest(request));
    assert.equal(url.origin, database);
    const table = url.pathname.split("/").at(-1)!;
    if (table === databaseError) return Response.json({ message: "fixture error" }, { status: 500 });
    if (table === "agent_installation_nonces" && request.method === "POST") {
      const value = await request.json() as { agent_id: string; nonce: string };
      assert.equal(value.agent_id, agent);
      if (nonces.has(value.nonce)) return Response.json({ code: "23505" }, { status: 409 });
      nonces.add(value.nonce);
      return new Response(null, { status: 201 });
    }
    assert.equal(request.method, "GET");
    assert.ok(rows[table], `unexpected table ${table}`);
    const filtered = rows[table].filter(row => Array.from(url.searchParams).every(([key, value]) => {
      if (key === "select" || key === "order") return true;
      const [operator, expected] = value.split(".", 2);
      assert.ok(operator === "eq" || operator === "neq", `unexpected filter ${value}`);
      return (String(row[key]) === expected) === (operator === "eq");
    }));
    if (!request.headers.get("accept")?.includes("vnd.pgrst.object")) return Response.json(filtered);
    if (filtered.length === 1) return Response.json(filtered[0]);
    return Response.json({
      code: "PGRST116", details: `The result contains ${filtered.length} rows`, message: "Expected one row",
    }, { status: 406 });
  };

  const endpoint = `${base}/api/agent/inference-profile?cameraId=${camera}`;
  assert.equal((await GET(new NextRequest(endpoint))).status, 404);
  process.env.MONITORIA_ORDINARY_PROFILE_SYNC = "1";
  assert.equal((await GET(new NextRequest(endpoint))).status, 401);
  const fetchProfile = (cameraId = camera, revision?: string) =>
    fetchOrdinaryInferenceProfile(base, token, cameraId, revision);
  const rejects = (status: number, cameraId = camera, revision?: string) =>
    assert.rejects(fetchProfile(cameraId, revision), { status });
  await rejects(401);
  setInstallationSigner({ agentId: agent, keyId: identity.keyId, privateKeyPem: identity.privateKeyPem });
  await rejects(400, camera, "invalid");
  await rejects(403, foreignCamera);
  await rejects(403, otherCamera);
  agentRow.platform = "windows";
  await rejects(403);
  agentRow.platform = "linux";

  const first = await fetchProfile();
  assert.equal(first.unchanged, false);
  if (first.unchanged) assert.fail();
  assert.equal(first.profile.profileId, profile);
  assert.deepEqual((first.profile.zones as Row[]).map(({ id, zone_type }) => ({ id, zone_type })),
    [{ id: zone, zone_type: "ignore" }]);
  assert.doesNotMatch(JSON.stringify(first), /fixture-private|disposable-local-fixture/);
  assert.deepEqual(await fetchProfile(camera, first.revision), { ok: true, unchanged: true, revision: first.revision });

  links[0]!.enabled = false;
  await rejects(403, camera, first.revision);
  links[0]!.enabled = true;
  entitlement.monitoring_allowed = false;
  await rejects(403, camera, first.revision);
  entitlement.monitoring_allowed = true;
  agentRow.status = "disabled";
  await rejects(401, camera, first.revision);
  agentRow.status = "online";
  databaseError = "camera_zones";
  await rejects(503, camera, first.revision);
  databaseError = undefined;

  const sync = new OrdinaryProfileSync();
  const file = path.join(root, "ordinary-profiles.json");
  async function refresh(profileId: string, version: number) {
    const configuredCamera = { id: camera, activeProfileId: profileId, activeProfileVersion: version,
      monitoringAllowed: true, monitoringEnabled: true } as RemoteCamera;
    sync.refresh(base, token, agent, [configuredCamera], () => true);
    await sync.settled();
    return JSON.parse(await readFile(file, "utf8"));
  }
  assert.equal((await refresh(profile, 1)).cameras[camera].revision, first.revision);
  assert.equal((await stat(file)).mode & 0o777, 0o600);

  region.name = "Balcão atualizado";
  const changedZone = await refresh(profile, 1);
  assert.notEqual(changedZone.cameras[camera].revision, first.revision);
  assert.equal(changedZone.cameras[camera].profile.zones[0].name, region.name);

  activeProfile.is_active = false;
  await rejects(409);
  rows.camera_profiles!.push({ ...activeProfile, id: newer, version: 2, is_active: true });
  rows.camera_zones!.push({ ...region, id: id(54), camera_profile_id: newer });
  const changedProfile = await refresh(newer, 2);
  assert.equal(changedProfile.cameras[camera].profile.version, 2);
  assert.equal(changedProfile.cameras[camera].profile.zones[0].id, id(54));
  entitlement.monitoring_allowed = false;
  assert.deepEqual((await refresh(newer, 2)).cameras, {});
  sync.clear();
  await sync.settled();
  await assert.rejects(stat(file), { code: "ENOENT" });
});
