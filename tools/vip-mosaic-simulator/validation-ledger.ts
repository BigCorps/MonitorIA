import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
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
import { mosaicFixtureRpc } from "../../test/support/vip-mosaic-rpc";

export function simulatorUuid(id: string) {
  const saved = createHash("sha256").update("monitoria-vip-simulator:" + id).digest("hex").slice(0, 32);
  return [saved.slice(0, 8), saved.slice(8, 12), "4" + saved.slice(13, 16), "8" + saved.slice(17, 20), saved.slice(20)].join("-");
}

export async function openValidationLedger(input: {
  layouts: readonly MosaicWindow[];
  cameraLimit: number;
  callCap: number;
  ledgerDirectory?: string;
  publication?: boolean;
  prepare?: Parameters<typeof receiveVipMosaicEvidence>[1]["prepare"];
}) {
  const db = new PGlite(input.ledgerDirectory);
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
  const lastGroupProof = new Map<string, string>();
  async function key(agentId: string) {
    const { rows: [row] } = await db.query<{ key_id: string; public_key_pem: string }>(
      "select key_id,public_key_pem from agent_installation_keys where agent_id=$1", [agentId]);
    return row ? { agentId, keyId: row.key_id, publicKeyPem: row.public_key_pem } : null;
  }
  let configurationProof = "";
  const evidence = { ...mosaicFixtureRpc(db), key, reserveMicrosUsd, prepare: input.prepare };
  let origin: string;
  type Asset = Parameters<Parameters<typeof publishVipMosaicMedia>[1]["ticket"]>[0];
  const objects = new Map<string, Buffer>();
  const tickets = new Map<string, Asset>();
  const uploadPrefix = "/fixture-upload/";
  let corruptNextPhoto = false;
  const publication = {
    ...mosaicFixtureRpc(db), key,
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
      const target = new URL(request.url ?? "", "http://127.0.0.1");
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
      const maximum = target.pathname === VIP_MOSAIC_EVIDENCE_PATH ? VIP_MOSAIC_EVIDENCE_MAX_REQUEST : 4096;
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maximum) { response.writeHead(413).end(); return; }
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      const proof = String(request.headers["x-monitoria-installation-proof"] ?? "");
      if (target.pathname === VIP_MOSAIC_GROUP_PATH) lastGroupProof.set(body.toString("utf8"), proof);
      if (target.pathname === VIP_MOSAIC_CONFIGURATION_PATH) configurationProof = proof;
      const incoming = new Request(target, {
        method: request.method ?? "POST", body: target.pathname === VIP_MOSAIC_CONFIGURATION_PATH ? null : body,
        headers: { "x-monitoria-installation-proof": proof },
      });
      const result = target.pathname === VIP_MOSAIC_PAIR_PATH
        ? await redeemVipMosaicPairing(incoming, async (params) => {
          const { rows: [row] } = await db.query<{ paired: boolean }>(
            "select public.pair_vip_mosaic_installation($1,$2,$3,$4) as paired",
            [params.p_code_hash, params.p_agent_id, params.p_key_id, params.p_public_key_pem]);
          return { data: row?.paired, error: null };
        })
        : target.pathname === VIP_MOSAIC_GROUP_PATH
          ? await registerVipMosaicGroup(incoming, {
            key,
            async register(params) {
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
    const standardSite = randomUUID();
    const standard = randomUUID();
    const code = randomBytes(32).toString("base64url");
    await db.transaction(async (t) => {
      await t.query("insert into organizations values ($1)", [organizationId]);
      await t.query("insert into vip_projects values ($1,$2,'trial_running')", [project, organizationId]);
      await t.query("insert into sites(id,organization_id) values ($1,$2),($3,$2)", [site, organizationId, standardSite]);
      await t.query("insert into trial_runs values ($1,$2,$3,'running',now()-interval '1 minute',now()+interval '1 hour')",
        [trial, organizationId, project]);
      await t.query("insert into agents(id,organization_id,site_id,status,platform) values ($1,$2,$3,'online','win32')",
        [standard, organizationId, standardSite]);
      await t.query(`insert into vip_mosaic_pilots values ($1,$2,true,$3,now()-interval '1 minute',
        now()+interval '1 hour',$4)`, [organizationId, project, input.cameraLimit, input.callCap * reserveMicrosUsd / 1_000_000]);
      // The signed enrollment is applied with the same SQL as the private API.
      await t.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [createHash("sha256").update(code).digest("hex"), organizationId, site]);
    });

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
          await t.query("insert into trial_run_cameras values ($1,$2,$3,'selected')", [trial, camera, organizationId]);
          await t.query("insert into camera_entitlements values ($1,$2,true,'intensive','trial',$3)", [camera, organizationId, trial]);
        }
      }
    });
    const configuration = await installation.configuration();
    assert.equal(configuration.cameraLimit, input.cameraLimit);
    assert.equal(configuration.cameras.length, input.layouts.reduce((total, layout) => total + layout.tiles.length, 0));
    assert.equal(configuration.groups.length, 0);
    const configurationReplay = await fetch(origin + VIP_MOSAIC_CONFIGURATION_PATH, {
      headers: { "x-monitoria-installation-proof": configurationProof },
    });
    assert.equal(configurationReplay.status, 403);
    await configurationReplay.body?.cancel();
    for (const layout of input.layouts) {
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
      await assert.rejects(installation.registerGroup({
        ...request, previousRevision: nextRevision, cameraIds: [...cameraIds].reverse(),
      }), /vip_request_denied/);
      revisions.set(groupId, nextRevision);
    }
    const groups = input.layouts.map((layout) => {
      const groupId = simulatorUuid(layout.groupId);
      return { groupId, revision: revisions.get(groupId)!, previousRevision: null,
        cameraIds: layout.tiles.map(({ cameraId }) => simulatorUuid(cameraId)) };
    });
    await db.query("update trial_runs set capture_ends_at=now()-interval '1 second' where id=$1", [trial]);
    await assert.rejects(installation.registerGroup(groups[0]!), /vip_request_denied/);
    assert.equal((await installation.configuration()).cameras.length, 0);
    await assert.rejects(readVipMosaicLayout(settings, installation, groups[0]!.groupId), /vip_request_denied/);
    await db.transaction(async (t) => {
      await t.query("update vip_projects set status='active' where id=$1", [project]);
      await t.query("update camera_entitlements set access_source='vip_contract',trial_run_id=null where organization_id=$1", [organizationId]);
    });
    for (const group of groups) await installation.registerGroup(group);
    for (const group of groups) {
      const restored = await readVipMosaicLayout(settings, installation, group.groupId);
      assert.equal(restored.revision, group.revision);
      assert.deepEqual(restored.tiles.map(({ cameraId }) => cameraId), group.cameraIds);
    }
    const restored = await installation.configuration();
    assert.equal(restored.cameras.length, input.layouts.reduce((total, layout) => total + layout.tiles.length, 0));
    assert.deepEqual(restored.groups.map(({ id, revision }) => [id, revision]).sort(), [...revisions].sort());
    return {
      organizationId,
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
      overview: async () => (await db.query<{ calls_recorded: number; held_usd: string; unknown_cost_calls: number }>(
        "select calls_recorded, held_usd, unknown_cost_calls from public.vip_mosaic_pilot_overview where organization_id=$1", [organizationId])).rows[0],
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
