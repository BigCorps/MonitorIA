import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createMosaicAutonomousMonitor } from "./autonomous-monitor.mjs";
import { validateSetupMapSource } from "../../agent/src/vip-mosaic/setup-map";
import { startFixedMosaicDesktop } from "../../agent/src/vip-mosaic/desktop-monitor";
import { encodeMosaicBgraJpeg } from "./local-capture.mjs";
import { createMosaicMapSync } from "./setup-map-sync.mjs";
import { receiveVipMosaicSetup } from "../../src/lib/vip-mosaic-setup-transport";
import { receiveVipMosaicSetupMap } from "../../src/lib/vip-mosaic-setup-map-transport";
import { serveVipMosaicOnboarding } from "../../src/lib/vip-mosaic-onboarding-transport";
import { VIP_MOSAIC_SETUP_PATH } from "../../agent/src/vip-mosaic/setup-contract";
import { VIP_MOSAIC_MAP_PATH } from "../../agent/src/vip-mosaic/setup-map-contract";
import type { MosaicOnboardingStatus } from "../../src/lib/vip-mosaic-onboarding-contract";
import { VipMosaicInstallation, type VipMosaicEvidenceBatch } from "../../agent/src/vip-mosaic/installation";
import { readVipMosaicLayout, registerVipMosaicLayout } from "../../agent/src/vip-mosaic/register-layout";
import { PGlite } from "@electric-sql/pglite";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";
import { receiveVipMosaicEvidence, VIP_MOSAIC_EVIDENCE_PATH, VIP_MOSAIC_EVIDENCE_MAX_REQUEST } from "../../src/lib/vip-mosaic-evidence";
import type { validateMosaicVisionResponse } from "../../src/vision/vip-mosaic";
import { installMosaicDatabaseFixture } from "../../test/support/vip-mosaic-database";
import { registerVipMosaicGroup, VIP_MOSAIC_GROUP_PATH } from "../../src/lib/vip-mosaic-groups";
import { redeemVipMosaicPairing, VIP_MOSAIC_PAIR_PATH } from "../../src/lib/vip-mosaic-pairing";
import { readVipMosaicConfiguration, VIP_MOSAIC_CONFIGURATION_PATH } from "../../src/lib/vip-mosaic-configuration";
import { publishVipMosaicMedia, VIP_MOSAIC_PUBLICATION_PATH } from "../../src/lib/vip-mosaic-publication";
import { installMosaicPublicationFixture } from "../../test/support/vip-mosaic-publication-db";
import { installMosaicCapacityFixture } from "../../test/support/vip-mosaic-capacity-db";
import { receiveVipMosaicDiagnostics, VIP_MOSAIC_DIAGNOSTICS_PATH } from "../../src/lib/vip-mosaic-diagnostics";
import { mosaicFixtureRpc } from "../../test/support/vip-mosaic-rpc";

function createHashForTile(tile: number,row: number,column: number) {
  const pattern = Math.imul(0x9e3779b9,tile+1) ^ Math.imul(row + 1,0x85ebca6b) ^ Math.imul(column + 1,0xc2b2ae35);
  return (Math.imul(pattern ^ (pattern>>>16),0x45d9f3b) >>> 18)&1;
}

export function simulatorUuid(id: string) {
  const saved = createHash("sha256").update("monitoria-vip-simulator:" + id).digest("hex").slice(0, 32);
  return [saved.slice(0, 8), saved.slice(8, 12), "4" + saved.slice(13, 16), "8" + saved.slice(17, 20), saved.slice(20)].join("-");
}

async function openLedgerDatabase(directory?: string) {
  const database = process.env.MONITORIA_VIP_GATE2_POSTGRES;
  if (!database) return new PGlite(directory);
  assert.equal(new URL(database).hostname, "127.0.0.1");
  const require = createRequire(import.meta.url);
  const { Client } = require(process.env.MONITORIA_VIP_GATE2_PG_MODULE || "pg");
  const client = new Client({ connectionString: database });
  await client.connect();
  return {
    exec: (sql: string) => client.query(sql),
    query: <T>(sql: string, values?: unknown[]) => client.query(sql, values) as Promise<{ rows: T[] }>,
    async transaction<T>(callback: (transaction: { query: typeof client.query }) => Promise<T>) {
      await client.query("begin");
      try {
        const value = await callback(client);
        await client.query("commit");
        return value;
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
    },
    close: () => client.end(),
  };
}

export async function openValidationLedger(input: {
  layouts: readonly MosaicWindow[];
  cameraLimit: number;
  callCap: number;
  ledgerDirectory?: string;
  publication?: boolean;
  managed?: boolean;
  homologation?: boolean;
  setupImage?: Buffer;
  autonomous?: boolean;
  legacy?: boolean;
  prepare?: Parameters<typeof receiveVipMosaicEvidence>[1]["prepare"];
}) {
  const db = await openLedgerDatabase(input.ledgerDirectory);
  const postgrest = process.env.MONITORIA_VIP_GATE2_POSTGREST;
  const rest = postgrest && createClient(postgrest, process.env.MONITORIA_VIP_GATE2_POSTGREST_SERVICE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const url = new URL(input.toString());
      assert.equal(url.hostname, "127.0.0.1");
      url.pathname = url.pathname.replace(/^\/rest\/v1\//, "/");
      return fetch(url, init);
    } },
  });
  const backendRpc = rest ? { rpc: (name: string, args: Record<string, unknown>) => rest.rpc(name,args) } : mosaicFixtureRpc(db);
  const organizationId = randomUUID();
  const site = randomUUID();
  const project = randomUUID();
  const trial = randomUUID();
  const revisions = new Map<string, string>();
  const reserveMicrosUsd = 10_000;
  const settings = await mkdtemp(path.join(tmpdir(), "vip-identity-"));
  const secrets = new Map<string, string>();
  const vault = {
    async protect(secret: string) {
      const reference = randomUUID();
      secrets.set(reference, secret);
      return reference;
    },
    async reveal(reference: string) {
      const secret = secrets.get(reference);
      if (!secret) throw new Error("mosaic_fixture_vault_missing");
      return secret;
    },
  };
  const onboardingPath = "/api/vip/mosaic/onboarding";
  const session = randomUUID();
  const foreignSession = randomUUID();
  const otherOrganization = randomUUID();
  let autoEvidence: { revision: string; group: string; recovered: boolean; observed: boolean; incident: boolean; edited: boolean; legacy: boolean; resumedPriorRevision: boolean } | null = null;
  let mapEvidence: { revision: string; tiles: number } | null = null;
  async function sqlResult<T>(sql: string, values: unknown[]) {
    try { return { data: (await db.query<{ value: T }>(sql, values)).rows[0]?.value ?? null, error: null }; }
    catch (error) { return { data: null, error }; }
  }
  const lastGroupProof = new Map<string, string>();
  async function key(agentId: string) {
    const { rows: [row] } = await db.query<{ key_id: string; public_key_pem: string }>(
      "select key_id,public_key_pem from agent_installation_keys where agent_id=$1", [agentId]);
    return row ? { agentId, keyId: row.key_id, publicKeyPem: row.public_key_pem } : null;
  }
  let configurationProof = "";
  const evidence = { ...backendRpc, key, reserveMicrosUsd, prepare: input.prepare };
  let origin: string;
  type Asset = Parameters<Parameters<typeof publishVipMosaicMedia>[1]["ticket"]>[0];
  const objects = new Map<string, Buffer>();
  const tickets = new Map<string, Asset>();
  const uploadPrefix = "/fixture-upload/";
  let corruptNextPhoto = false;
  let disconnectEvidence = false;
  let failMapBind = false;
  const publication = {
    ...backendRpc, key,
    async ticket(asset: Asset) {
      if (objects.has(asset.id)) return null;
      const token = randomUUID();
      tickets.set(token, asset);
      return origin + uploadPrefix + token;
    },
    async openAsset(asset: Asset) {
      const stored = objects.get(asset.id);
      if (!stored) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(stored), { headers: { "Content-Type": asset.mime } });
    },
  };
  const server = createServer(async (request, response) => {
    try {
      const target = new URL(request.url ?? "", origin);
      if (input.publication && target.pathname.startsWith(uploadPrefix) && request.method === "PUT") {
        const asset = tickets.get(target.pathname.slice(uploadPrefix.length));
        if (!asset || request.headers["content-type"] !== asset.mime) { response.writeHead(403).end(); return; }
        if (objects.has(asset.id)) { response.writeHead(409).end(); return; }
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          if (bytes > asset.bytes) { response.writeHead(413).end(); return; }
          chunks.push(chunk);
        }
        if (bytes !== asset.bytes) { response.writeHead(400).end(); return; }
        const media = Buffer.concat(chunks);
        if (corruptNextPhoto && asset.label === "peak") {
          corruptNextPhoto = false;
          media[Math.floor(bytes / 2)]! ^= 1;
        }
        objects.set(asset.id, media);
        response.writeHead(201).end();
        return;
      }
      if (disconnectEvidence && target.pathname === VIP_MOSAIC_EVIDENCE_PATH) {
        disconnectEvidence = false;
        request.destroy();
        return;
      }
      const maximum = target.pathname === VIP_MOSAIC_SETUP_PATH ? 352_000 : target.pathname === onboardingPath ? 96 * 1024 :
        target.pathname === VIP_MOSAIC_DIAGNOSTICS_PATH ? 40_960 : target.pathname === VIP_MOSAIC_EVIDENCE_PATH ? VIP_MOSAIC_EVIDENCE_MAX_REQUEST : 32_768;
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maximum) { response.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (failMapBind && target.pathname === VIP_MOSAIC_MAP_PATH && JSON.parse(body.toString()).action === "bind") {
        failMapBind = false;
        response.writeHead(503).end();
        return;
      }
      const proof = String(request.headers["x-monitoria-installation-proof"] ?? "");
      if (target.pathname === VIP_MOSAIC_GROUP_PATH) lastGroupProof.set(body.toString("utf8"), proof);
      if (target.pathname === VIP_MOSAIC_CONFIGURATION_PATH) configurationProof = proof;
      const incoming = new Request(target, {
        method: request.method ?? "POST", body: request.method === "GET" ? null : body,
        headers: { "x-monitoria-installation-proof": proof, "content-type": "application/json",
          cookie: request.headers.cookie ?? "", origin: request.headers.origin ?? "" },
      });
      const result = target.pathname === VIP_MOSAIC_PAIR_PATH
        ? await redeemVipMosaicPairing(incoming, async (params) => {
          if (rest) return rest.rpc("pair_vip_mosaic_installation", params);
          const { rows: [row] } = await db.query<{ paired: boolean }>(
            "select public.pair_vip_mosaic_installation($1,$2,$3,$4) as paired",
            [params.p_code_hash, params.p_agent_id, params.p_key_id, params.p_public_key_pem]);
          return { data: row?.paired, error: null };
        })
        : target.pathname === VIP_MOSAIC_GROUP_PATH
          ? await registerVipMosaicGroup(incoming, {
            key,
            async register(params) {
              if (rest) return rest.rpc("register_vip_mosaic_group", params);
              const { rows: [row] } = await db.query<{ ok: boolean }>(
                "select public.register_vip_mosaic_group($1,$2,$3,$4,$5,$6,$7,$8) as ok",
                [params.p_agent_id, params.p_key_id, params.p_nonce, params.p_timestamp_ms,
                  params.p_group_id, params.p_revision, params.p_previous_revision, params.p_camera_ids]);
              return { data: row?.ok, error: null };
            },
          })
          : target.pathname === VIP_MOSAIC_CONFIGURATION_PATH
            ? await readVipMosaicConfiguration(incoming, {
              key,
              async read(params) {
                if (rest) return rest.rpc("read_vip_mosaic_configuration", params);
                const { rows: [row] } = await db.query<{ configuration: unknown }>(
                  "select public.read_vip_mosaic_configuration($1,$2,$3,$4) as configuration",
                  [params.p_agent_id, params.p_key_id, params.p_nonce, params.p_timestamp_ms]);
                return { data: row?.configuration, error: null };
              },
            })
            : target.pathname === VIP_MOSAIC_EVIDENCE_PATH
              ? await receiveVipMosaicEvidence(incoming, evidence)
              : input.publication && target.pathname === VIP_MOSAIC_PUBLICATION_PATH
                ? await publishVipMosaicMedia(incoming, publication)
                : target.pathname === VIP_MOSAIC_DIAGNOSTICS_PATH && input.managed
                  ? await receiveVipMosaicDiagnostics(incoming, {
                    key,
                    async authorize(proof, groupId, revision) {
                      if (rest) {
                        const { data, error } = await rest.rpc("read_vip_mosaic_configuration", {
                          p_agent_id: proof.agentId, p_key_id: proof.keyId, p_nonce: proof.nonce, p_timestamp_ms: proof.timestampMs,
                        });
                        const group = !error && data?.groups?.find((item: {id: string; revision: string}) => item.id === groupId && item.revision === revision);
                        return group ? { organizationId, cameraIds: group.cameraIds } : null;
                      }
                      const { rows: [row] } = await db.query<{ configuration: { groups: {id: string; revision: string; cameraIds: string[]}[] } }>(
                        "select public.read_vip_mosaic_configuration($1,$2,$3,$4) as configuration",
                        [proof.agentId, proof.keyId, proof.nonce, proof.timestampMs]);
                      const group = row?.configuration?.groups.find((item) => item.id === groupId && item.revision === revision);
                      return group ? { organizationId, cameraIds: group.cameraIds } : null;
                    },
                    async record(org, report) {
                      await db.query(`insert into public.vip_mosaic_group_diagnostics(group_id,organization_id,revision,report)
                        values($1,$2,$3,$4) on conflict (group_id) do update set report=excluded.report`,
                      [report.groupId, org, report.revision, report]);
                      return true;
                    },
                  })
                  : target.pathname === VIP_MOSAIC_SETUP_PATH && input.setupImage
                    ? await receiveVipMosaicSetup(incoming, { key,
                      exchange: (p) => rest ? rest.rpc("exchange_vip_mosaic_setup", p) :
                        sqlResult("select public.exchange_vip_mosaic_setup($1,$2,$3,$4,$5,$6) value",
                          [p.p_agent,p.p_key,p.p_nonce,p.p_timestamp,p.p_report,p.p_preview]),
                      policy: (id) => rest ? rest.rpc("read_vip_mosaic_managed_policy", { p_agent: id }) :
                        sqlResult("select public.read_vip_mosaic_managed_policy($1) value",[id]),
                    })
                    : target.pathname === VIP_MOSAIC_MAP_PATH && input.setupImage
                      ? await receiveVipMosaicSetupMap(incoming, { key,
                        exchange: (p) => rest ? rest.rpc("exchange_vip_mosaic_setup_map", p) :
                          sqlResult("select public.exchange_vip_mosaic_setup_map($1,$2,$3,$4,$5) value",
                            [p.p_agent,p.p_key,p.p_nonce,p.p_timestamp,p.p_command]),
                      })
                      : target.pathname === onboardingPath && input.setupImage
                        ? await serveVipMosaicOnboarding(incoming, {
                          async session() {
                            const cookie = request.headers.cookie;
                            return cookie === session ? { organizationId, role: "owner" } :
                              cookie === foreignSession ? { organizationId: otherOrganization, role: "owner" } : null;
                          },
                          read: (org) => rest ? rest.rpc("read_vip_mosaic_onboarding", { p_org: org }) :
                            sqlResult<MosaicOnboardingStatus>("select public.read_vip_mosaic_onboarding($1) value",[org]),
                          image: (org, agent) => rest ? rest.rpc("read_vip_mosaic_setup", { p_agent: agent, p_org: org, p_request: false, p_image: true }) :
                            sqlResult<{ jpeg: string; previewId: string }>("select public.read_vip_mosaic_setup($1,$2,false,true) value",[agent,org]),
                          save: (org, p, dimensions) => rest ? rest.rpc("save_vip_mosaic_onboarding", { p_org: org, p_change: p, p_dimensions: dimensions }) :
                            sqlResult<boolean>("select public.save_vip_mosaic_onboarding($1,$2,$3) value",[org,p,dimensions]),
                          activate: (org, revision) => rest ? rest.rpc("request_vip_mosaic_operation", { p_org: org, p_revision: revision }) :
                            sqlResult<boolean>("select public.request_vip_mosaic_operation($1,$2) value",[org,revision]),
                          publish: (org, revision) => rest ? rest.rpc("publish_vip_mosaic_setup_map", { p_org: org, p_revision: revision }) :
                            sqlResult<boolean>("select public.publish_vip_mosaic_setup_map($1,$2) value",[org,revision]),
                        })
                        : new Response(null, { status: 404 });
      response.writeHead(result.status, { "Content-Type": "application/json" }).end(await result.text());
    } catch {
      response.writeHead(500).end();
    }
  });
  async function close() {
    try {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    } finally {
      await rm(settings, { recursive: true, force: true });
    }
  }
  try {
    await installMosaicDatabaseFixture(db);
    await installMosaicPublicationFixture(db);
    if (input.managed) {
      await installMosaicCapacityFixture(db, postgrest && process.env.MONITORIA_VIP_GATE7_LOCK_PROBE === "1"
        ? async (migration) => {
          const concurrent = await openLedgerDatabase();
          try {
            await concurrent.exec("begin; lock table public.operational_alerts in row exclusive mode");
            await assert.rejects(db.exec(migration), /lock timeout/);
            await db.exec("rollback");
            await concurrent.exec("rollback");
          } finally { await concurrent.close(); }
        } : undefined);
      assert.equal((await db.query<{ healthy: boolean }>("select private.vip_mosaic_health_cycle_fresh() healthy")).rows[0]?.healthy,false);
    }
    const standardSite = randomUUID();
    const standard = randomUUID();
    const code = randomBytes(32).toString("base64url");
    await db.transaction(async (t) => {
      await t.query("insert into organizations values ($1)", [organizationId]);
      await t.query("insert into vip_projects values ($1,$2,$3)", [project, organizationId, input.homologation ? "installing" : input.managed ? "active" : "trial_running"]);
      await t.query("insert into sites(id,organization_id) values ($1,$2),($3,$2)", [site, organizationId, standardSite]);
      if (!input.managed) await t.query("insert into trial_runs values ($1,$2,$3,'running',now()-interval '1 minute',now()+interval '1 hour')",
        [trial, organizationId, project]);
      await t.query("insert into agents(id,organization_id,site_id,status,platform) values ($1,$2,$3,'online','win32')",
        [standard, organizationId, standardSite]);
      await t.query(`insert into vip_mosaic_pilots values ($1,$2,true,$3,now()-interval '1 minute',
        now()+interval '1 hour',$4)`, [organizationId, project, (input.managed ? 64 : input.cameraLimit), input.callCap * reserveMicrosUsd / 1_000_000]);
      if (input.managed) await t.query("update vip_mosaic_pilots set setup_site_id=$1 where organization_id=$2", [site,organizationId]);
      // The signed enrollment is applied with the same SQL as the private API.
      await t.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [createHash("sha256").update(code).digest("hex"), organizationId, site]);
    });

    if (rest) {
      await db.exec("grant anon, authenticated, service_role to authenticator; notify pgrst, 'reload schema'");
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    await db.exec("set role service_role");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("mosaic_fixture_backend_not_listening");
    origin = `http://127.0.0.1:${address.port}`;
    const [first, second] = await Promise.all([
      VipMosaicInstallation.open(settings, origin, vault),
      VipMosaicInstallation.open(settings, origin, vault),
    ]);
    await first.pair(code);
    const installation = await VipMosaicInstallation.open(settings, origin, vault);
    if (installation.agentId !== first.agentId || installation.agentId !== second.agentId) {
      throw new Error("mosaic_fixture_identity_not_preserved");
    }
    await installation.pair(code);
    const currentStandard = (await db.query<{ status: string }>("select status from agents where id=$1", [standard])).rows[0]?.status;
    if (currentStandard !== "online") throw new Error("mosaic_fixture_standard_agent_changed");
    await db.transaction(async (t) => {
      for (const layout of input.layouts) {
        for (const { cameraId } of layout.tiles) {
          const camera = simulatorUuid(cameraId);
          await t.query("insert into cameras values ($1,$2,$3,'active')", [camera, organizationId, site]);
          if (input.publication) await t.query(
            "insert into camera_profiles(organization_id,camera_id,version,is_active) values($1,$2,1,true)", [organizationId,camera]);
          await t.query("insert into vip_project_cameras values ($1,$2,$3,'active')", [project, organizationId, camera]);
          if (!input.managed) await t.query("insert into trial_run_cameras values ($1,$2,$3,'selected')", [trial, camera, organizationId]);
          await t.query("insert into camera_entitlements values ($1,$2,true,'intensive',$3,$4)", [camera, organizationId, input.managed ? "vip_contract" : "trial", input.managed ? null : trial]);
        }
      }
    });
    let policyRevision: string | null = null;
    const policy = { mode: input.homologation ? "homologation" : "contract", state: "draft", agentId: installation.agentId,
      cameraLimit: Math.min(6, input.cameraLimit), groupCameraLimit: Math.min(6, input.cameraLimit), groupLimit: 1,
      durationMinutes: 60, budgetUsd: input.callCap * reserveMicrosUsd / 1_000_000,
      windowStart: new Date(Date.now() - 120_000).toISOString(), windowEnd: new Date(Date.now() + 3_600_000).toISOString(),
    };
    async function savePolicy(change: Partial<typeof policy>, expected = policyRevision) {
      const { rows: [row] } = await db.query<{ revision: string | null }>(
        "select public.save_vip_mosaic_managed_policy($1,$2,$3) as revision", [organizationId, expected, { ...policy, ...change }]);
      if (row?.revision) { policyRevision = row.revision; Object.assign(policy, change); }
      return row?.revision;
    }
    if (input.managed) {
      assert.ok(await savePolicy({}));
      assert.equal(await savePolicy({ groupLimit: 3 }, null), null);
      assert.equal((await installation.configuration()).fixedPilotApproved, false);
      const candidate = input.layouts[0]!;
      if (candidate.tiles.length > 6) await assert.rejects(installation.registerGroup({
        groupId: simulatorUuid(candidate.groupId), revision: randomUUID(), previousRevision: null,
        cameraIds: candidate.tiles.map(({ cameraId }) => simulatorUuid(cameraId)),
      }), /vip_request_denied/);
      assert.ok(await savePolicy({ cameraLimit: input.cameraLimit, groupCameraLimit: input.cameraLimit, groupLimit: input.layouts.length }));
    }
    if (input.setupImage) {
      const layout = input.layouts[0]!;
      const { width, height } = layout;
      const image = await sharp(input.setupImage).resize(width,height).jpeg({ quality: 75 }).toBuffer();
      const data = await sharp(image).ensureAlpha().raw().toBuffer();
      for (let i=0;i<data.length;i+=4) [data[i],data[i+2]]=[data[i+2]!,data[i]!];
      if (input.autonomous) {
        // Cameras have stable, distinct scene textures in this identity fixture.
        for (const [i,{ rect }] of layout.tiles.entries()) {
          const left=Math.ceil(rect.left*width), right=Math.floor(rect.right*width);
          const top=Math.ceil(rect.top*height), bottom=Math.floor(rect.bottom*height);
          for (let y=top;y<bottom;y++) for (let x=left;x<right;x++) {
            const column=Math.floor((x-left)*8/(right-left)), row=Math.floor((y-top)*8/(bottom-top));
            const code=createHashForTile(i,row,column);
            const pixel=code ? 203 : 55;
            data.fill(pixel,(y*width+x)*4,(y*width+x)*4+3);
          }
        }
      }
      const source = randomUUID();
      const preview = randomUUID();
      const signal = AbortSignal.timeout(15_000);
      const at = Date.now();
      const report = {
        version: "1.0.0-rc.7" as const, source, capture: "available" as const, captureIssue: null, delivery: "idle" as const,
        gpu: "unknown" as const, lastImageAtMs: at, lastInterruptionAtMs: null, recovery: false,
        operationalAuthorization: "unavailable" as const, startupIssue: null, requestedRevision: null, appliedRevision: null,
        framesReceived: 1, framesProcessed: 0, framesDropped: 0, segmentsStarted: 0, segmentsCompleted: 0,
        clipsRendered: 0, pendingBatches: 0, eventsDelivered: 0, lastDeliveryAtMs: null,
        errors: 0, cpuMicroseconds: 0, residentBytes: 0, freeDiskBytes: null,
      };
      const heartbeat = await installation.setupHeartbeat(report,signal);
      assert.equal(heartbeat.policy?.cameraLimit,input.cameraLimit);
      assert.equal(heartbeat.policy?.allowed,false);
      assert.equal((await installation.sendSetupPreview({ id: preview, source, requestId: null, capturedAtMs: at,
        jpeg: image.toString("base64"), sha256: createHash("sha256").update(image).digest("hex") },signal)).id,preview);
      const post = (body: object, cookie = session) => fetch(origin + onboardingPath, {
        method: "POST", headers: { "content-type": "application/json", origin, cookie }, body: JSON.stringify(body), signal,
      });
      let previousDraft: string|null=null;
      if(input.legacy) {
        const legacyGroup=simulatorUuid(layout.groupId);
        const legacyRevision=randomUUID();
        await registerVipMosaicLayout(settings,installation,{
          groupId:legacyGroup,revision:legacyRevision,previousRevision:null,width,height,
          tiles:layout.tiles.map(({cameraId,rect},i)=>({cameraId:simulatorUuid(cameraId),name:"Legado "+(i+1),originalName:null,rect})),
        });
        const current={data,width,height,generation:1,epoch:1,identity:{sequence:1,capturedAtMs:at}};
        const importer=createMosaicMapSync({
          state:()=>({width,height,generation:1,epoch:1,ready:true,gpu:"unknown",capturedAtMs:at,evidenceWidth:width,evidenceHeight:height,
            selecting:false,received:1,interruption:null,lastInterruptionAtMs:null,sequence:1}),
          authorizedSnapshot:async()=>current,confirmSnapshot:async()=>true,
        });
        await importer.exchange({ root:settings,installation,readLayout:(group:string)=>readVipMosaicLayout(settings,installation,group) },
          source,new Map([[preview,current]]),signal);
        assert.equal(importer.current(),null);
        const imported=await (await fetch(origin+onboardingPath,{headers:{cookie:session},signal})).json() as MosaicOnboardingStatus;
        assert.equal(imported.draft?.id,legacyGroup);
        assert.deepEqual(imported.draft?.tiles.map(({id})=>id),layout.tiles.map(({cameraId})=>simulatorUuid(cameraId)));
        assert.equal(imported.draft?.tiles[0]?.name,"Legado 1");
        previousDraft=imported.draft!.revision;
      }
      const selection = { action: "selection", imageId: preview, previousRevision: previousDraft,
        tiles: layout.tiles.map(({ cameraId, rect }) => ({ id: simulatorUuid(cameraId), rect })) };
      assert.equal((await post(selection, foreignSession)).status,404);
      if (input.cameraLimit>6) {
        assert.ok(await savePolicy({ cameraLimit: 6, groupCameraLimit: 6 }));
        assert.equal((await post(selection)).status,409);
        assert.ok(await savePolicy({ cameraLimit: input.cameraLimit, groupCameraLimit: input.cameraLimit }));
      }
      const selected = await post(selection);
      assert.equal(selected.status,200);
      const naming = await post({ action:"names", previousRevision: (await selected.json()).draft.revision,
        tiles: selection.tiles.map(({ id },index) => ({ id, name: "Câmera "+(index+1), context: "" })) });
      assert.equal(naming.status,200);
      const revision = (await naming.json()).draft.revision;
      if (input.autonomous) await db.query("update public.vip_mosaic_onboarding_maps set id=$1 where revision=$2",[simulatorUuid(layout.groupId),revision]);
      assert.equal((await post({ action:"publish", previousRevision: revision })).status,200);
      const frame = { data, generation: 1, epoch: 1, width, height, identity: { sequence: 1, capturedAtMs: at } };
      const sync = createMosaicMapSync({
        state: () => ({ ...frame, ready: true, selecting: false, gpu: "unknown" as const, capturedAtMs: at,
          received: 1, sequence: 1, lastInterruptionAtMs: null, interruption: null }), authorizedSnapshot: async () => frame, confirmSnapshot: async () => true,
      });
      await sync.exchange({ root: settings, installation },source,new Map([[preview,frame]]),signal);
      assert.equal(sync.current()?.revision,revision);
      assert.deepEqual(sync.current()?.tiles.map(({ id,rect }: { id: string; rect: unknown }) => ({ id,rect })),selection.tiles);
      const { rows: [ack] } = await db.query<{result: string}>("select result from public.vip_mosaic_setup_map_revisions where revision=$1",[revision]);
      assert.equal(ack?.result,"applied");
      assert.equal((await db.query("select id from public.usage_events")).rows.length,0);
      mapEvidence = { revision, tiles: selection.tiles.length };
      if (input.autonomous) {
        assert.equal((await post({ action: "activate", previousRevision: revision })).status, 409);
        assert.ok(await savePolicy({ state: "active" }));
        await db.query("update public.vip_mosaic_managed_policies set activated_at=window_start where organization_id=$1",[organizationId]);
        assert.equal((await post({ action: "activate", previousRevision: revision }, foreignSession)).status,404);
        assert.equal((await post({ action: "activate", previousRevision: revision })).status,200);
        const group = simulatorUuid(layout.groupId);
        let receive: Awaited<ReturnType<typeof startFixedMosaicDesktop>> | null = null;
        let available = true;
        const nativeState = () => ({ ...frame, ready: available, selecting: false, gpu: "unknown" as const, capturedAtMs: Date.now(),
          received: 1, sequence: 1, lastInterruptionAtMs: null, interruption: null });
        const capture = { state: nativeState, authorizedSnapshot: async () => available ? frame : null,
          confirmSnapshot: async () => available,
          attach(_generation: number, monitor: NonNullable<typeof receive>) { receive=monitor;return available; },
          detach() { receive=null; },
        };
        const restored = createMosaicMapSync(capture);
        const local = { root: settings, installation };
        const desktop = { liveMonitor: null, operational: { issue: null, authorization: "unknown", requestedRevision: null, appliedRevision: null } };
        const reconcile = createMosaicAutonomousMonitor({ capture, mapSync: restored, session: desktop,
          verify: async (map, reference, current, verifySignal) => !await validateSetupMapSource(map,reference,current,null,verifySignal),
          start: async (_local, map, reference, previousRevision, permission) => startFixedMosaicDesktop({
            draft: { groupId: group, revision: map.revision, previousRevision, width, height,
              tiles: map.tiles.map(({id,name,rect}: {id:string;name:string;rect: MosaicWindow["tiles"][0]["rect"]}) => ({cameraId:id,name,rect,originalName:null})) },
            root: settings, installation, generation: 1, reference, ffmpeg: "ffmpeg", ffprobe: "ffprobe", h264Encoder: "libx264",
            ownerApproved: true, pilotApproved: true, authorizationDeadline: permission.authorizationDeadline, env: process.env, encode: encodeMosaicBgraJpeg,
          }),
        });
        await restored.exchange(local,source,new Map(),signal);
        await reconcile(local,signal);
        assert.equal(desktop.operational.appliedRevision,revision);
        function getMonitor(): Awaited<ReturnType<typeof startFixedMosaicDesktop>> { assert.ok(receive);return receive; }
        const watcher = getMonitor();
        watcher.offer({ ...frame, sequence: 1, capturedAtMs: Date.now(), authorize: async () => available });
        for (let i=0;i<30 && !watcher.status().observing;i++) await new Promise((resolve) => setTimeout(resolve,50));
        assert.equal(watcher.status().observing,true,JSON.stringify(watcher.status()));
        available=false;
        watcher.interrupt();
        assert.equal(watcher.status().observing,false);
        available=true;
        watcher.offer({ ...frame, sequence: 2, capturedAtMs: Date.now(), authorize: async () => available });
        for (let i=0;i<30 && !watcher.status().observing;i++) await new Promise((resolve) => setTimeout(resolve,50));
        assert.equal(watcher.status().observing,true,JSON.stringify(watcher.status()));
        const edited = await post({ action: "names", previousRevision: revision,
          tiles: selection.tiles.map(({ id },i) => ({ id, name: `Câmera ${i+1} revisada`, context: "" })) });
        assert.equal(edited.status,200);
        const nextRevision = (await edited.json()).draft.revision;
        assert.equal((await post({ action:"publish", previousRevision:nextRevision })).status,200);
        await restored.exchange(local,source,new Map([[preview,frame]]),signal);
        const bindFailure=process.env.MONITORIA_VIP_GATE6_BIND_FAILURE==="1";
        if (bindFailure) {
          failMapBind=true;
          await reconcile(local,signal);
          assert.equal(desktop.operational.appliedRevision,revision);
          assert.equal(watcher.status().revoked,false);
          await new Promise((resolve)=>setTimeout(resolve,150));
          watcher.offer({ ...frame, sequence:3,capturedAtMs:Date.now(),authorize:async()=>available });
          for(let i=0;i<30&&!watcher.status().observing;i++) await new Promise((resolve)=>setTimeout(resolve,50));
          assert.equal(watcher.status().observing,true);
          await new Promise((resolve)=>setTimeout(resolve,2100));
        }
        await reconcile(local,signal);
        assert.equal(desktop.operational.appliedRevision,nextRevision);
        const newMonitor=getMonitor();
        assert.notEqual(newMonitor,watcher);
        assert.equal(watcher.status().revoked,true);
        const editedGroup=(await installation.configuration()).groups.find(({ id })=>id===group);
        assert.deepEqual(editedGroup?.cameraIds,selection.tiles.map(({ id })=>id));
        assert.equal(editedGroup?.revision,nextRevision);
        await newMonitor.revoke();
        const evaluate = async () => Number((await db.query<{ opened: number }>("select public.evaluate_vip_mosaic_health() opened")).rows[0]?.opened);
        const shift = async (seconds: number) => db.query("update public.vip_mosaic_operation_requests set issue_since=now()-make_interval(secs=>$2) where agent_id=$1",[installation.agentId,seconds]);
        await db.query("update public.vip_mosaic_setup_transport set last_contact_at=now()-interval '3 minutes' where agent_id=$1",[installation.agentId]);
        assert.equal(await evaluate(),0);
        assert.equal((await db.query<{healthy: boolean}>("select private.vip_mosaic_health_cycle_fresh() healthy")).rows[0]?.healthy,true);
        await db.exec("update public.vip_mosaic_health_cycle set evaluated_at=now()-interval '4 minutes'");
        assert.equal((await db.query<{healthy: boolean}>("select private.vip_mosaic_health_cycle_fresh() healthy")).rows[0]?.healthy,false);
        await shift(65);
        assert.equal(await evaluate(),1);
        assert.equal(await evaluate(),0);
        assert.equal((await db.query("select id from public.operational_alerts where organization_id=$1 and status='open'",[organizationId])).rows.length,1);
        await installation.setupHeartbeat({ ...report,lastImageAtMs:Date.now(), appliedRevision: nextRevision, operationalAuthorization:"allowed" },signal);
        await db.query(`insert into public.vip_mosaic_group_diagnostics(group_id,organization_id,revision,report)
          values($1,$2,$3,'{"observing":true,"cameraSamples":[]}'::jsonb)`,[group,organizationId,nextRevision]);
        assert.equal(await evaluate(),0);
        await shift(35);
        assert.equal(await evaluate(),1);
        assert.equal((await db.query("select id from public.operational_alerts where organization_id=$1 and status='resolved' and resolution_reason='mosaic_recovered'",[organizationId])).rows.length,1);
        assert.equal((await db.query("select id from public.operational_alerts where organization_id=$1 and alert_code='vip_mosaic_recovered' and status='open'",[organizationId])).rows.length,1);
        autoEvidence={ revision: nextRevision,group,recovered:true,observed:true,incident:true,edited:true,legacy:input.legacy===true,resumedPriorRevision:bindFailure };
        revisions.set(group,nextRevision);
      }
    }
    const configuration = await installation.configuration();
    if (input.autonomous) assert.ok(configuration.groups.some(({ id, revision }) => id === autoEvidence?.group && revision === autoEvidence.revision));
    assert.equal(configuration.cameraLimit, input.cameraLimit);
    assert.equal(configuration.cameras.length, input.layouts.reduce((total, layout) => total + layout.tiles.length, 0));
    assert.equal(configuration.groups.length, input.autonomous ? 1 : 0);
    const configurationReplay = await fetch(origin + VIP_MOSAIC_CONFIGURATION_PATH, {
      headers: { "x-monitoria-installation-proof": configurationProof },
    });
    assert.equal(configurationReplay.status, 403);
    await configurationReplay.body?.cancel();
    for (const layout of input.autonomous ? [] : input.layouts) {
      const groupId = simulatorUuid(layout.groupId);
      const revision = randomUUID();
      const cameraIds = layout.tiles.map(({ cameraId }) => simulatorUuid(cameraId));
      const request = { groupId, revision, previousRevision: null, cameraIds };
      const draft = { groupId, revision, previousRevision: null, width: layout.width, height: layout.height,
        tiles: layout.tiles.map(({ cameraId, rect }, index) => ({
          cameraId: simulatorUuid(cameraId), name: `Câmera ${index + 1}`, originalName: null, rect,
        })),
      };
      await registerVipMosaicLayout(settings, installation, draft);
      const saved = JSON.parse(await readFile(path.join(settings, "layouts", groupId, revision + ".json"), "utf8"));
      assert.deepEqual(saved.tiles.map(({ cameraId }: { cameraId: string }) => cameraId), cameraIds);
      assert.ok(saved.tiles.every((tile: Record<string, unknown>) => !("sourceId" in tile)));
      await assert.rejects(registerVipMosaicLayout(settings, installation, { ...draft,
        tiles: draft.tiles.map((tile) => ({ ...tile, name: "Outro nome" })),
      }), /vip_layout_conflict/);
      const body = JSON.stringify(request);
      const replay = await fetch(origin + VIP_MOSAIC_GROUP_PATH, { method: "POST", body, headers: {
        "x-monitoria-installation-proof": lastGroupProof.get(body)!,
      } });
      assert.equal(replay.status, 403);
      await replay.body?.cancel();
      await installation.registerGroup(request);
      await assert.rejects(installation.registerGroup({ ...request, revision: randomUUID() }), /vip_request_denied/);
      await assert.rejects(installation.registerGroup({
        ...request, previousRevision: revision, revision: randomUUID(), cameraIds: [...cameraIds.slice(1), randomUUID()],
      }), /vip_request_denied/);
      const nextRevision = randomUUID();
      await registerVipMosaicLayout(settings, installation, { ...draft, revision: nextRevision, previousRevision: revision });
      if (cameraIds.length > 1) await assert.rejects(installation.registerGroup({
        ...request, previousRevision: nextRevision, cameraIds: [...cameraIds].reverse(),
      }), /vip_request_denied/);
      revisions.set(groupId, nextRevision);
    }
    const groups = input.layouts.map((layout) => {
      const groupId = simulatorUuid(layout.groupId);
      return { groupId, revision: revisions.get(groupId)!, previousRevision: null,
        cameraIds: layout.tiles.map(({ cameraId }) => simulatorUuid(cameraId)) };
    });
    if (input.autonomous) {
      assert.equal((await installation.configuration()).fixedPilotApproved, true);
    } else if (input.managed) {
      assert.equal((await installation.configuration()).fixedPilotApproved, false);
      const otherAgent = randomUUID();
      assert.equal(await savePolicy({ agentId: otherAgent }), null);
      assert.ok(await savePolicy({ state: "active" }));
      // The browser frames in this fixture were produced before starting the HTTP server.
      await db.query("update public.vip_mosaic_managed_policies set activated_at=window_start where organization_id=$1", [organizationId]);
      assert.equal((await installation.configuration()).fixedPilotApproved, true);
      if (input.cameraLimit > 1) {
        assert.ok(await savePolicy({ cameraLimit: 1, groupCameraLimit: 1 }));
        const reduced = await installation.configuration();
        assert.equal(reduced.fixedPilotApproved, false);
        assert.equal(reduced.groups.reduce((total, group) => total+group.cameraIds.length,0), input.cameraLimit);
        assert.ok(await savePolicy({ cameraLimit: input.cameraLimit, groupCameraLimit: input.cameraLimit }));
      }
      assert.ok(await savePolicy({ state: "paused" }));
      assert.equal((await installation.configuration()).fixedPilotApproved, false);
      assert.ok(await savePolicy({ state: "active" }));
      assert.equal((await installation.configuration()).fixedPilotApproved, true);
    } else {
    await db.query("update trial_runs set capture_ends_at=now()-interval '1 second' where id=$1", [trial]);
    await assert.rejects(installation.registerGroup(groups[0]!), /vip_request_denied/);
    assert.equal((await installation.configuration()).cameras.length, 0);
    await assert.rejects(readVipMosaicLayout(settings, installation, groups[0]!.groupId), /vip_request_denied/);
    await db.transaction(async (t) => {
      await t.query("update vip_projects set status='active' where id=$1", [project]);
      await t.query("update camera_entitlements set access_source='vip_contract',trial_run_id=null where organization_id=$1", [organizationId]);
    });
    }
    for (const group of groups) await installation.registerGroup(group);
    for (const group of input.autonomous ? [] : groups) {
      const restored = await readVipMosaicLayout(settings, installation, group.groupId);
      assert.equal(restored.revision, group.revision);
      assert.deepEqual(restored.tiles.map(({ cameraId }) => cameraId), group.cameraIds);
    }
    const restored = await installation.configuration();
    assert.equal(restored.cameras.length, input.layouts.reduce((total, layout) => total + layout.tiles.length, 0));
    assert.deepEqual(restored.groups.map(({ id, revision }) => [id, revision]).sort(), [...revisions].sort());
    return {
      organizationId,
      mapEvidence, autoEvidence,
      disconnectNextEvidence: () => { disconnectEvidence = true; },
      diagnosticSize: async (group: string) => (await db.query<{ bytes: number; samples: number }>(
        "select octet_length(report::text) bytes,jsonb_array_length(report->'cameraSamples') samples from vip_mosaic_group_diagnostics where group_id=$1", [group])).rows[0],
      limitBudget: (budgetUsd: number) => savePolicy({ budgetUsd }),
      setPolicyState: (state: string) => savePolicy({ state }),
      revision: (groupId: string) => revisions.get(groupId)!,
      installation,
      corruptNextPhoto: () => { corruptNextPhoto = true; },
      submit: (batch: VipMosaicEvidenceBatch) => installation.submitEvidence(batch),
      results: async (id: string) => (await db.query<{ results: ReturnType<typeof validateMosaicVisionResponse> | null }>(
        "select results from public.vip_mosaic_submissions where id=$1 and organization_id=$2", [id, organizationId])).rows[0]?.results,
      setCameraMonitoring: (cameraId: string, allowed: boolean) => db.query(
        "update public.camera_entitlements set monitoring_allowed=$1 where organization_id=$2 and camera_id=$3",
        [allowed, organizationId, cameraId]),
      ageReservation: (batchId: string) => db.query(
        "update public.vip_mosaic_batches set created_at=now()-interval '4 minutes' where id=$1 and organization_id=$2",
        [batchId, organizationId]),
      expireAnalysis: async (id: string) => {
        await db.query("update public.vip_mosaic_submissions set completed_at=now()-interval '25 hours' where id=$1 and completed_at is not null", [id]);
        return (await db.query<{ retention: { resultsCleared: number } }>(
          "select public.purge_vip_mosaic_submission_drafts() as retention")).rows[0]?.retention;
      },
      submissionOverview: async () => (await db.query<{ analyzed: number; needs_review: number }>(
        "select analyzed,needs_review from public.vip_mosaic_submission_overview where organization_id=$1", [organizationId])).rows[0],
      delivered: async () => (await db.query<{ events: number; photos: number; clips: number; receipts: number; operational_pending: number }>(`
        select (select count(*) from events where organization_id=$1) as events,
        (select count(*) from vip_mosaic_operational_delivery q join events e on e.id=q.event_id
          where e.organization_id=$1 and q.completed_at is null) as operational_pending,
        (select count(*) from storage_assets where organization_id=$1 and status='ready' and event_id is not null and bucket='event-keyframes' and retention_class='long_term') as photos,
        (select count(*) from storage_assets where organization_id=$1 and status='ready' and event_id is not null and bucket='event-clips' and retention_class='clip') as clips,
        (select count(*) from usage_events where organization_id=$1) as receipts`, [organizationId])).rows[0],
      transferBytes: () => [...objects.values()].reduce((sum, object) => sum + object.length, 0),
      overview: async () => (await db.query<{ calls_recorded: number; held_usd: string; unknown_cost_calls: number }>(
        "select calls_recorded, held_usd, unknown_cost_calls from public.vip_mosaic_pilot_overview where organization_id=$1", [organizationId])).rows[0],
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
