import assert from "node:assert/strict";
import { execFileSync, type spawn } from "node:child_process";
import { createClient } from "@supabase/supabase-js";
import { createRequire } from "node:module";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";
import { VipMosaicInstallation } from "../agent/src/vip-mosaic/installation";
import { VIP_MOSAIC_SETUP_PATH, type SetupReport, type StartupIssue } from "../agent/src/vip-mosaic/setup-contract";
import { decodeInstallationProofHeader, verifyInstallationHttpRequest } from "../src/lib/agent-proof-request";
import { readVipMosaicConfiguration, VIP_MOSAIC_CONFIGURATION_PATH } from "../src/lib/vip-mosaic-configuration";
import { redeemVipMosaicPairing, VIP_MOSAIC_PAIR_PATH } from "../src/lib/vip-mosaic-pairing";
import { receiveVipMosaicSetup, serveVipMosaicSetup } from "../src/lib/vip-mosaic-setup-transport";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";
import { VIP_MOSAIC_MAP_PATH, type VipMosaicSetupMap } from "../agent/src/vip-mosaic/setup-map-contract";
import { cropAppliedSetupTile } from "../agent/src/vip-mosaic/setup-map";
import { receiveVipMosaicSetupMap } from "../src/lib/vip-mosaic-setup-map-transport";
import { createMosaicMapSync } from "../tools/vip-mosaic-simulator/setup-map-sync.mjs";
import { createMosaicSetupRuntime } from "../tools/vip-mosaic-simulator/setup-runtime.mjs";
import { createMosaicLocalCapture, encodeMosaicSetupJpeg } from "../tools/vip-mosaic-simulator/local-capture.mjs";
import { createVipMosaicPairingCode } from "../src/lib/vip-mosaic-pairing-code";
import { serveVipMosaicOnboarding } from "../src/lib/vip-mosaic-onboarding-transport";
import { mosaicOnboardingBrowserAssets, verifyMosaicOnboardingInBrowser } from "./support/vip-mosaic-onboarding-browser";
import { installMosaicDatabaseFixture } from "./support/vip-mosaic-database";

const sitePath = "/api/vip/mosaic/setup";
const gate4 = process.env.MONITORIA_VIP_GATE4 === "1";
const width = gate4 ? 960 : 360;
const height = gate4 ? 540 : 240;
const frameBytes = width * height * 4;
const postgrest = process.env.MONITORIA_VIP_GATE2_POSTGREST;
const postgres = process.env.MONITORIA_VIP_GATE2_POSTGRES;
const gate3 = !!process.env.MONITORIA_VIP_GATE3_EVIDENCE;

async function openDatabase(): Promise<Pick<PGlite, "exec" | "query" | "close">> {
  if (!postgres) return new PGlite();
  // Optional native lab uses a caller-provided pg client. The default harness
  // remains dependency-free beyond the repository's existing PGlite.
  const require = createRequire(import.meta.url);
  const { Client } = require(process.env.MONITORIA_VIP_GATE2_PG_MODULE || "pg");
  const parsed = new URL(postgres);
  assert.equal(parsed.hostname, "127.0.0.1");
  const client = new Client({ connectionString: postgres });
  await client.connect();
  return {
    exec: (sql) => client.query(sql),
    async query<T>(sql: string, values?: unknown[]) {
      const result = await client.query(sql, values);
      return { ...result, affectedRows: result.rowCount } as Awaited<ReturnType<PGlite["query"]>> & { rows: T[] };
    },
    close: () => client.end(),
  };
}

async function eventually<T>(check: () => Promise<T | false>, step: string): Promise<T> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(40);
  }
  throw new Error(`Gate 2 timed out: ${step}`);
}

function source() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(),
    stderr: new PassThrough(), kill() {} });
  let sequence = 0;
  let revoked = 0;
  child.stdin.on("data", (request: Buffer) => {
    const reply = Buffer.from(request);
    if (reply.readUInt32LE(4) <= revoked) reply.writeUInt32LE(0, 4);
    child.stderr.write(reply);
  });
  const launch = (() => { queueMicrotask(() => child.emit("spawn")); return child; }) as unknown as typeof spawn;
  const capture = createMosaicLocalCapture(path.resolve("lab-capture.exe"), { NODE_ENV: "test" }, launch);
  return {
    capture,
    async start() {
      await capture.start({ writeHead(code: number) { assert.equal(code, 202); return { end() {} }; } });
      child.stderr.write(Buffer.alloc(8));
    },
    frame(data: Buffer, frameWidth = width, frameHeight = height) {
      const header = Buffer.alloc(24);
      header.write("MVP3");
      header.writeUInt32LE(frameWidth, 4);
      header.writeUInt32LE(frameHeight, 8);
      header.writeUInt32LE(++sequence, 12);
      header.writeBigUInt64LE(BigInt(Date.now()), 16);
      child.stdout.write(Buffer.concat([header, data]));
    },
    interrupt(temporary: boolean, reason?: number) {
      revoked = sequence;
      if (reason) {
        const notice = Buffer.alloc(8);
        notice.writeUInt32LE(reason, 4);
        child.stderr.write(notice);
      }
      child.stdout.write(Buffer.concat([Buffer.from(temporary ? "MVP4" : "MVP1"), Buffer.alloc(8)]));
    },
  };
}

function movingFrames() {
    const pixels = execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
      "-i", `testsrc2=size=${width}x${height}:rate=5`, "-vf", `drawgrid=w=${width / 3}:h=${height / 2}:t=2:c=black${gate4 ? ",drawbox=x=0:y=0:w=iw:h=ih:t=14:c=black,drawtext=text=01:x=210:y=145:fontsize=35:fontcolor=white,drawtext=text=02:x=740:y=140:fontsize=35:fontcolor=white,drawtext=text=03:x=750:y=365:fontsize=35:fontcolor=white" : ""}`,
      "-frames:v", "8", "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "bgra", "pipe:1"],
      { maxBuffer: 20 * 1024 * 1024 });
    return (n: number) => pixels.subarray(n * frameBytes, (n + 1) * frameBytes);
}

test(gate4 ? "Gate 4 browser gestures, signed revision application and native-grid crop pixels" : gate3 ? "Gate 3 browser onboarding transitions and persists over the real Gate 2 backend" :
  "Gate 2 uses signed HTTP, decoded moving video and real VIP PostgreSQL procedures before trial", { timeout: 120_000 }, async () => {
  const browserAssets = gate3 ? await mosaicOnboardingBrowserAssets() : null;
  const root = await mkdtemp(path.join(tmpdir(), "monitoria-rc7-gate2-"));
  const db = await openDatabase();
  const rest = postgrest ? createClient(postgrest, process.env.MONITORIA_VIP_GATE2_POSTGREST_SERVICE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const url = new URL(input.toString());
      assert.equal(url.hostname, "127.0.0.1");
      url.pathname = url.pathname.replace(/^\/rest\/v1\//, "/");
      return fetch(url, init);
    } },
  }) : null;
  const [org, pilot, location, otherOrg, otherProject, otherSite] = Array.from({ length: 6 }, randomUUID);
  const logins = new Map<string, { organizationId: string; role: string }>([[randomUUID(), { organizationId: org!, role: "owner" }],
    [randomUUID(), { organizationId: otherOrg!, role: "admin" }], [randomUUID(), { organizationId: org!, role: "member" }]]);
  const [owner, outsider, viewer] = [...logins.keys()];
  const capture = source();
  const mapSync = gate4 ? createMosaicMapSync(capture.capture) : undefined;
  let exactFrame: Buffer | undefined;
  let squareFrame: Buffer | undefined;
  let lostMapAck = false;
  let browserTimer: ReturnType<typeof setInterval> | undefined;
  let unavailable = false;
  let dropReceipt = true;
  let capturedPost: { body: Buffer; proof: string } | undefined;
  let unauthorizedOperationCalls = 0;
  const approvals = { authorization: "unknown" as "unknown" | "allowed" | "unavailable", issue: null as StartupIssue | null,
    requestedRevision: null as string | null, appliedRevision: null, processed: 0, dropped: 0,
    segmentsStarted: 0, segmentsCompleted: 0, clipsRendered: 0, pendingBatches: 0, eventsDelivered: 0, lastDeliveryAtMs: null, errors: 0 };
  const key = async (id: string) => {
    if (rest) {
      const { data, error } = await rest.from("agent_installation_keys").select("key_id,public_key_pem").eq("agent_id", id).maybeSingle();
      if (error) throw error;
      return data && { agentId: id, keyId: String(data.key_id), publicKeyPem: String(data.public_key_pem) };
    }
    const { rows } = await db.query<{ key_id: string; public_key_pem: string }>(
      "select key_id, public_key_pem from agent_installation_keys where agent_id=$1", [id]);
    return rows[0] ? { agentId: id, keyId: rows[0].key_id, publicKeyPem: rows[0].public_key_pem } : null;
  };
  async function rpc(name: string, args: unknown[]) {
    try {
      const placeholders = args.map((_, i) => `$${i + 1}`).join(",");
      const { rows } = await db.query<{ result: any }>(`select public.${name}(${placeholders}) as result`, args);
      return { data: rows[0]?.result ?? null, error: null };
    } catch (error) { return { data: null, error }; }
  }

  const getSession = (request: Request) => logins.get(request.headers.get("cookie")?.split("=")[1] ?? "") ?? null;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url!, `http://${incoming.headers.host}`);
      const isPost = incoming.method === "POST";
      const request = new Request(url, { method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(isPost ? { body: Readable.toWeb(incoming), duplex: "half" } : {}) } as RequestInit);
      let response: Response;
      const asset = isPost ? null : browserAssets?.get(url.pathname);
      if (asset) {
        response = new Response(asset[1], { headers: { "Content-Type": asset[0], "Cache-Control": "no-store" } });
      } else if (gate3 && url.pathname === "/lab/pairing-code" && isPost && getSession(request)?.organizationId === org) {
        const code = await createVipMosaicPairingCode(new Date(Date.now() + 3_600_000).toISOString(), async (hash, expiresAt) => {
          await db.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values($1,$2,$3,$4)",
            [hash, org, location, expiresAt]);
          return { error: null };
        });
        response = Response.json(code, { headers: { "Cache-Control": "no-store" } });
      } else if (gate3 && url.pathname === "/api/vip/mosaic/onboarding") {
        response = await serveVipMosaicOnboarding(request, {
          async session() { return getSession(request); },
          async read(organization) {
            const args = { p_org: organization };
            const result = rest ? await rest.rpc("read_vip_mosaic_onboarding", args) : await rpc("read_vip_mosaic_onboarding", [organization]);
            if (!gate4 || !result.data || result.error) return result;
            const sync = await rest!.rpc("read_vip_mosaic_setup_map_status", args);
            return { data: { ...result.data, synchronization: sync.data }, error: sync.error };
          },
          publish: gate4 ? (organization, revision) => rest!.rpc("publish_vip_mosaic_setup_map", { p_org: organization, p_revision: revision }) : undefined,
          image: (organization, agent) => rest ? rest.rpc("read_vip_mosaic_setup", {
            p_org: organization, p_agent: agent, p_request: false, p_image: true,
          }) : rpc("read_vip_mosaic_setup", [agent, organization, false, true]),
          save: (organization, mutation, dimensions) => rest ? rest.rpc("save_vip_mosaic_onboarding", {
            p_org: organization, p_change: mutation, p_dimensions: dimensions,
          }) : rpc("save_vip_mosaic_onboarding", [organization, mutation, dimensions]),
        });
      } else if (gate4 && url.pathname === VIP_MOSAIC_MAP_PATH) {
        const command = await request.clone().json();
        response = await receiveVipMosaicSetupMap(request, { key,
          exchange: (p) => rest!.rpc("exchange_vip_mosaic_setup_map", p),
        });
        if (command.result === "applied" && response.ok && !lostMapAck) {
          lostMapAck = true;
          outgoing.destroy();
          return;
        }
      } else if (url.pathname === VIP_MOSAIC_PAIR_PATH) {
        response = await redeemVipMosaicPairing(request, (p) => rest ? rest.rpc("pair_vip_mosaic_installation", p) : rpc("pair_vip_mosaic_installation",
          [p.p_code_hash, p.p_agent_id, p.p_key_id, p.p_public_key_pem]));
      } else if (url.pathname === "/api/agent/vip-mosaic/pairing-status") {
        const proof = decodeInstallationProofHeader(request.headers.get("x-monitoria-installation-proof"));
        const installed = proof && await key(proof.agentId);
        const paired = !!installed && await verifyInstallationHttpRequest(request, installed, async (agent, nonce, time) => {
          const result = await db.query("insert into agent_installation_nonces values($1,$2,$3) on conflict do nothing", [agent, nonce, time]);
          return result.affectedRows === 1;
        }, { maxBodyBytes: 0 });
        response = Response.json({ ok: true, paired });
      } else if (url.pathname === VIP_MOSAIC_CONFIGURATION_PATH) {
        response = await readVipMosaicConfiguration(request, { key, fixedPilotApproved: () => true,
          read: (p) => rest ? rest.rpc("read_vip_mosaic_configuration", p) : rpc("read_vip_mosaic_configuration",
            [p.p_agent_id, p.p_key_id, p.p_nonce, p.p_timestamp_ms]),
        });
      } else if (url.pathname === VIP_MOSAIC_SETUP_PATH) {
        if (unavailable) { outgoing.destroy(); return; }
        const body = Buffer.from(await request.clone().arrayBuffer());
        const isImage = !!JSON.parse(body.toString()).preview;
        if (isImage && !capturedPost) capturedPost = { body, proof: request.headers.get("x-monitoria-installation-proof")! };
        response = await receiveVipMosaicSetup(request, {
          key, exchange: (p) => rest ? rest.rpc("exchange_vip_mosaic_setup", p) : rpc("exchange_vip_mosaic_setup", [p.p_agent, p.p_key, p.p_nonce, p.p_timestamp, p.p_report, p.p_preview]),
        });
        if (isImage && response.ok && dropReceipt) { dropReceipt = false; outgoing.destroy(); return; }
      } else if (url.pathname === sitePath) {
        response = await serveVipMosaicSetup(request, {
          async session() { return getSession(request); },
          read: (p) => rest ? rest.rpc("read_vip_mosaic_setup", p) : rpc("read_vip_mosaic_setup", [p.p_agent, p.p_org, p.p_request, p.p_image]),
        });
      } else {
        if (url.pathname.startsWith("/api/")) unauthorizedOperationCalls++;
        response = new Response(null, { status: 404 });
      }
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      outgoing.writeHead(500).end();
    }
  });

  let runtime: ReturnType<typeof createMosaicSetupRuntime> | undefined;
  try {
    await installMosaicDatabaseFixture(db);
    for (const migration of ["20261129021454_vip_mosaic_pretrial_setup.sql", "20261130120300_vip_mosaic_group_diagnostics.sql"]) {
      await db.exec(await readFile(new URL("../supabase/migrations/" + migration, import.meta.url), "utf8"));
    }
    await db.exec("grant usage on schema private to service_role");
    await db.query("insert into organizations values ($1),($2)", [org, otherOrg]);
    await db.query("insert into sites(id,organization_id) values ($1,$2),($3,$4)", [location, org, otherSite, otherOrg]);
    await db.query("insert into vip_projects values ($1,$2,'installing'),($3,$4,'active')", [pilot, org, otherProject, otherOrg]);
    await db.query(`insert into vip_mosaic_pilots(organization_id,project_id,enabled,camera_limit,starts_at,ends_at,budget_usd,setup_site_id)
      values ($1,$2,true,12,now()-interval '1 hour',now()+interval '1 hour',2,$3),
             ($4,$5,true,24,now()-interval '1 hour',now()+interval '1 hour',2,null)`, [org, pilot, location, otherOrg, otherProject]);
    if (rest) {
      await db.exec("grant anon, authenticated, service_role to authenticator; notify pgrst, 'reload schema'");
      await eventually(async () => !(await rest.from("agent_installation_keys").select("agent_id")).error, "PostgREST RC.6 schema loaded");
    }
    await db.exec("set role service_role");
    const issue = async (organization: string, site: string) => {
      const code = randomBytes(32).toString("base64url");
      await db.query("insert into vip_mosaic_pairing_codes(code_hash,organization_id,site_id,expires_at) values ($1,$2,$3,now()+interval '10 minutes')",
        [createHash("sha256").update(code).digest("hex"), organization, site]);
      return code;
    };

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const vault = { async protect(secret: string) { return Buffer.from(secret).toString("base64"); },
      async reveal(encoded: string) { return Buffer.from(encoded, "base64").toString(); } };
    const installation = await VipMosaicInstallation.open(root, origin, vault);
    const rc6 = await VipMosaicInstallation.open(path.join(root, "previous"), origin, vault);
    await rc6.pair(await issue(otherOrg!, otherSite!));
    const rc6Group = randomUUID(), rc6Revision = randomUUID();
    await db.query("insert into vip_mosaic_groups(id,organization_id,agent_id,revision,active) values($1,$2,$3,$4,true)",
      [rc6Group, otherOrg, rc6.agentId, rc6Revision]);
    await db.query("insert into vip_mosaic_group_diagnostics(group_id,organization_id,revision,report) values($1,$2,$3,$4)",
      [rc6Group, otherOrg, rc6Revision, { version: "1.0.0-rc.6" }]);
    await db.exec("reset role");
    await db.exec(await readFile(new URL("../supabase/migrations/20261203195400_vip_mosaic_setup_transport.sql", import.meta.url), "utf8"));
    if (gate3) {
      await db.exec("alter table public.trial_runs add column max_cameras smallint");
      await db.query("insert into trial_runs(id,organization_id,vip_project_id,status,max_cameras) values ($1,$2,$3,'draft',8)",
        [randomUUID(), org, pilot]);
      await db.query("update vip_mosaic_pilots set setup_site_id=$1 where organization_id=$2", [otherSite, otherOrg]);
      const existingCamera = randomUUID();
      await db.query("insert into cameras(id,organization_id,site_id,status,name) values($1,$2,$3,'online','Câmera preservada')",
        [existingCamera, otherOrg, otherSite]);
      await db.query("insert into vip_mosaic_tiles values($1,$2,$3,1)", [otherOrg, rc6Group, existingCamera]);
      await db.exec(await readFile(new URL("../supabase/migrations/20261203202000_vip_mosaic_rc7_onboarding.sql", import.meta.url), "utf8"));
      if (gate4) await db.exec(await readFile(new URL("../supabase/migrations/20261203210000_vip_mosaic_remote_setup_maps.sql", import.meta.url), "utf8"));
    }
    if (rest) {
      await db.exec("notify pgrst, 'reload schema'");
      await eventually(async () => !(await rest.from("vip_mosaic_setup_transport").select("agent_id")).error, "PostgREST Gate 2 schema loaded");
    }
    await db.exec("set role service_role");
    if (gate3) {
      assert.ok(rest, "browser lab must use PostgreSQL and PostgREST");
      await verifyMosaicOnboardingInBrowser({
        origin, owner: owner!, outsider: outsider!,
        async pair(code) {
          await installation.pair(code);
          runtime = createMosaicSetupRuntime({ open: async () => ({ root, installation }), capture: capture.capture, mapSync,
            encode: encodeMosaicSetupJpeg, operational: () => approvals, intervalMs: 150 });
          runtime.paired();
        },
        async startCapture() {
          await capture.start();
          const frame = movingFrames();
          let sequence = 0;
          if (gate4) exactFrame = frame(0);
          browserTimer = setInterval(() => squareFrame ? capture.frame(squareFrame, 480, 480)
            : capture.frame(exactFrame ?? frame(sequence++ % 8)), 150);
        },
        prepareRefresh: gate4 ? async (mode) => {
          await db.query("update vip_mosaic_setup_transport set requested_at=now()-interval '16 seconds' where agent_id=$1", [installation.agentId]);
          if (mode === "square") {
            squareFrame = Buffer.concat(Array.from({ length: 480 }, (_, row) =>
              exactFrame!.subarray(row * width * 4, (row * width + 480) * 4)));
          }
        } : undefined,
        expirePreview: gate4 ? async () => {
          await db.query(`update vip_mosaic_setup_transport
            set requested_at=now()-interval '16 seconds', preview_expires_at=now()-interval '1 second'
            where agent_id=$1`, [installation.agentId]);
        } : undefined,
        verifyAppliedMap: gate4 ? async (groupId, revision, browserRects) => {
          const applied = await eventually(async () => {
            const current = mapSync!.current();
            return current?.revision === revision && current;
          }, "installation retries lost confirmation and activates exact map");
          assert.equal(lostMapAck, true);
          assert.equal(applied.groupId, groupId);
          assert.equal(applied.tiles.length, 3);
          const persisted = JSON.parse(await readFile(path.join(root, "setup-maps", groupId, revision + ".json"), "utf8")) as VipMosaicSetupMap;
          assert.deepEqual(persisted, applied);
          assert.equal(browserRects.length, 3);
          for (const [index, tile] of applied.tiles.entries()) {
            const rect = browserRects[index]!;
            assert.equal(Math.round(rect.left * width), Math.round(tile.rect.left * width));
            assert.equal(Math.round(rect.right * width), Math.round(tile.rect.right * width));
            assert.equal(Math.round(rect.top * height), Math.round(tile.rect.top * height));
            assert.equal(Math.round(rect.bottom * height), Math.round(tile.rect.bottom * height));
          }
          const target = process.env.MONITORIA_VIP_GATE3_EVIDENCE!;
          const rgb = Buffer.alloc(width * height * 3);
          for (let from = 0, to = 0; from < exactFrame!.length; from += 4, to += 3) {
            rgb[to] = exactFrame![from + 2]!;
            rgb[to + 1] = exactFrame![from + 1]!;
            rgb[to + 2] = exactFrame![from]!;
          }
          const native = await sharp(rgb, { raw: { width, height, channels: 3 } }).png().toBuffer();
          await writeFile(path.join(target, "entrada-nativa.png"), native, { mode: 0o600 });
          await writeFile(path.join(target, "mapa-aplicado.json"), JSON.stringify(persisted, null, 2), { mode: 0o600 });
          const results = [];
          for (const [index, tile] of applied.tiles.entries()) {
            const left = Math.round(tile.rect.left * width), top = Math.round(tile.rect.top * height);
            const right = Math.round(tile.rect.right * width), bottom = Math.round(tile.rect.bottom * height);
            assert.equal((left | top | right | bottom) & 1, 0, "even coded grid");
            const expected = Buffer.concat(Array.from({ length: bottom - top }, (_, row) =>
              rgb.subarray(((top + row) * width + left) * 3, ((top + row) * width + right) * 3)));
            const cropped = await cropAppliedSetupTile(applied, tile.id, native).png().toBuffer();
            const actual = await sharp(cropped).raw().toBuffer({ resolveWithObject: true });
            assert.equal(actual.info.width, right - left);
            assert.equal(actual.info.height, bottom - top);
            assert.ok(actual.data.equals(expected), "lossless crop matches source region byte for byte");
            await writeFile(path.join(target, `recorte-agent-${index + 1}.png`), cropped, { mode: 0o600 });
            results.push({ id: tile.id, left, top, right, bottom, comparedPixels: expected.length / 3, differentPixels: 0 });
          }
          const expired = await db.query<{ diagnostic: SetupReport }>("select diagnostic from vip_mosaic_setup_transport where agent_id=$1", [installation.agentId]);
          const active = expired.rows[0]!.diagnostic.source;
          await assert.rejects(installation.confirmSetupMap(active, { result: "applied", revision: randomUUID() }, AbortSignal.timeout(3_000)), /superseded/);
          const publication = { p_org: org, p_revision: revision };
          const duplicate = await Promise.all([1, 2].map(() => rest!.rpc("publish_vip_mosaic_setup_map", publication)));
          assert.ok(duplicate.every(({ data, error }) => data === true && !error));
          const rows = await db.query("select revision from vip_mosaic_setup_map_revisions where revision=$1", [revision]);
          assert.equal(rows.rows.length, 1);
          assert.equal((await rest!.rpc("publish_vip_mosaic_setup_map", { ...publication, p_org: otherOrg })).data, false);
          await assert.rejects(rc6.readSetupMap(active, AbortSignal.timeout(3_000)), /vip_request_denied/);
          await assert.rejects(installation.readSetupMap(randomUUID(), AbortSignal.timeout(3_000)), /vip_request_denied/);
          const stored = JSON.parse(await readFile(path.join(root, "vip-installation.json"), "utf8"));
          const body = JSON.stringify({ action: "read", source: active });
          const proof = signInstallationHttpRequest({ ...stored, privateKeyPem: await vault.reveal(stored.protectedPrivateKey) },
            "POST", origin + VIP_MOSAIC_MAP_PATH, body);
          const headers = { "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) };
          assert.equal((await fetch(origin + VIP_MOSAIC_MAP_PATH, { method: "POST", body: body + " ", headers })).status, 401);
          assert.equal((await fetch(origin + VIP_MOSAIC_MAP_PATH, { method: "POST", body, headers })).status, 200);
          assert.equal((await fetch(origin + VIP_MOSAIC_MAP_PATH, { method: "POST", body, headers })).status, 403);
          await writeFile(path.join(target, "comparacao.json"), JSON.stringify({
            revision, previousAckLost: lostMapAck, recoveredIdempotently: true, compared: results,
          }, null, 2), { mode: 0o600 });
        } : undefined,
        async goOffline() {
          runtime?.close();
          await wait(200);
          await db.query("update vip_mosaic_setup_transport set last_contact_at=now()-interval '1 minute' where agent_id=$1",
            [installation.agentId]);
        },
        async acknowledgePreservedMap() {
          const row = await db.query<{ diagnostic: SetupReport }>(
            "select diagnostic from vip_mosaic_setup_transport where agent_id=$1", [installation.agentId]);
          await rc6.setupHeartbeat({ ...row.rows[0]!.diagnostic, source: randomUUID(),
            capture: "unavailable", lastImageAtMs: null, appliedRevision: rc6Revision,
            operationalAuthorization: "unavailable" }, AbortSignal.timeout(3_000));
        },
        async resume() {
          const reopened = await VipMosaicInstallation.open(root, origin, vault);
          assert.equal(reopened.agentId, installation.agentId);
          runtime = createMosaicSetupRuntime({ open: async () => ({ root, installation: reopened }), capture: capture.capture,
            mapSync: gate4 ? createMosaicMapSync(capture.capture) : undefined,
            encode: encodeMosaicSetupJpeg, operational: () => approvals, intervalMs: 150 });
          runtime.wake();
        },
      });
      assert.equal((await db.query("select * from vip_mosaic_groups where agent_id=$1", [installation.agentId])).rows.length, 0);
      assert.equal((await db.query<{ status: string }>("select status from trial_runs where organization_id=$1", [org])).rows[0]?.status, "draft");
      assert.equal((await db.query("select * from usage_events")).rows.length, 0);
      assert.equal(unauthorizedOperationCalls, 0);
      await db.exec("reset role");
      await db.exec("set role authenticated");
      await assert.rejects(db.query("select * from vip_mosaic_onboarding_maps"), /permission denied/);
      await assert.rejects(db.query("select read_vip_mosaic_onboarding($1)", [org]), /permission denied/);
      return;
    }
    await assert.rejects(installation.pair(randomBytes(32).toString("base64url")), /vip_request_denied/);
    await installation.pair(await issue(org!, location!));
    const client = await VipMosaicInstallation.open(root, origin, vault);
    assert.equal(client.agentId, installation.agentId, "reopen retains the paired installation identity");
    assert.equal(await client.pairingStatus(), true);
    const view = (opts: { login?: string; image?: boolean; request?: boolean; origin?: string; installation?: string } = {}) =>
      fetch(`${origin}${sitePath}?installation=${opts.installation ?? client.agentId}${opts.image ? "&image=1" : ""}`, {
        method: opts.request ? "POST" : "GET",
        headers: { ...(opts.login ? { cookie: `session=${opts.login}` } : {}),
          ...(opts.request ? { origin: opts.origin ?? origin } : {}) },
      });
    const status = async () => (await view({ login: owner })).json();
    runtime = createMosaicSetupRuntime({ open: async () => ({ root, installation: client }), capture: capture.capture,
      encode: encodeMosaicSetupJpeg, operational: () => approvals, intervalMs: 150 });
    runtime.wake();
    const heartbeat = await eventually(async () => {
      const state = await status();
      return state.connected && state.diagnostic.capture === "unavailable" && state;
    }, "heartbeat before capture");
    assert.equal(heartbeat.previewId, null);
    assert.equal(heartbeat.diagnostic.version, "1.0.0-rc.8");
    assert.equal((await client.setupHeartbeat({ ...heartbeat.diagnostic, version: "1.0.0-rc.7" },
      AbortSignal.timeout(3_000))).previewAllowed, true);
    assert.equal((await db.query("select id from vip_mosaic_groups where agent_id=$1", [client.agentId])).rows.length, 0);
    assert.equal((await view({ image: true, login: owner })).status, 404);

    const frame = movingFrames();
    await capture.start();
    let sequence = 0;
    let feeder = setInterval(() => capture.frame(frame(sequence++ % 8)), 150);
    try {
      const first = await eventually(async () => {
        const response = await view({ image: true, login: owner });
        return response.ok && response;
      }, "first JPEG persisted and visible");
      const jpeg = Buffer.from(await first.arrayBuffer());
      const checksum = createHash("sha256").update(jpeg).digest("hex");
      assert.equal((await sharp(jpeg).metadata()).width, width);
      assert.equal((await view({ image: true, login: outsider })).status, 404);
      assert.equal((await view({ image: true, login: viewer })).status, 403);
      assert.equal((await view({ image: true })).status, 403);
      assert.equal((await view({ request: true, login: outsider })).status, 404);
      assert.equal((await view({ request: true, login: owner, origin: "https://example.invalid" })).status, 400);
      await eventually(async () => runtime!.state().firstImageReceived, "heartbeat corroborates lost preview receipt");
      const firstId = first.headers.get("x-monitoria-preview");
      const persisted = await db.query<{ preview_sha256: string; preview_received_at: string; diagnostic: { capture: string } }>(
        "select preview_sha256,preview_received_at,diagnostic from vip_mosaic_setup_transport where agent_id=$1", [client.agentId]);
      assert.equal(persisted.rows[0]?.preview_sha256, checksum);
      assert.equal(dropReceipt, false);
      assert.equal((await fetch(origin + VIP_MOSAIC_SETUP_PATH, { method: "POST", body: "{}" })).status, 401);
      assert.equal((await fetch(origin + VIP_MOSAIC_SETUP_PATH, { method: "POST",
        body: capturedPost!.body.toString(), headers: { "x-monitoria-installation-proof": capturedPost!.proof } })).status, 403);
      assert.equal((await fetch(origin + VIP_MOSAIC_SETUP_PATH, { method: "POST",
        body: capturedPost!.body.toString() + " ", headers: { "x-monitoria-installation-proof": capturedPost!.proof } })).status, 401);

      const refresh = await view({ request: true, login: owner });
      assert.equal(refresh.status, 200);
      assert.equal((await view({ request: true, login: owner })).status, 429);
      const refreshed = await eventually(async () => {
        const response = await view({ image: true, login: owner });
        if (response.ok && response.headers.get("x-monitoria-preview") !== firstId) return response;
        await response.body?.cancel();
        return false;
      }, "new JPEG honors refresh token");
      const refreshedJpeg = Buffer.from(await refreshed.arrayBuffer());
      assert.notEqual(createHash("sha256").update(refreshedJpeg).digest("hex"), checksum);
      assert.equal((await status()).requestPending, false);

      const identity = JSON.parse(await readFile(path.join(root, "vip-installation.json"), "utf8"));
      const attempt = async (image: object) => {
        const body = JSON.stringify({ preview: image });
        const proof = signInstallationHttpRequest({ ...identity, privateKeyPem: await vault.reveal(identity.protectedPrivateKey) },
          "POST", origin + VIP_MOSAIC_SETUP_PATH, body);
        return fetch(origin + VIP_MOSAIC_SETUP_PATH, { method: "POST", body,
          headers: { "x-monitoria-installation-proof": encodeInstallationProofHeader(proof) } });
      };
      const bad = Buffer.from("not a JPEG");
      const template = JSON.parse(capturedPost!.body.toString()).preview;
      assert.equal((await attempt({ ...template, id: randomUUID(), jpeg: bad.toString("base64"),
        sha256: createHash("sha256").update(bad).digest("hex") })).status, 400);
      assert.equal((await attempt({ ...template, id: randomUUID(), source: randomUUID(), capturedAtMs: Date.now() })).status, 403);

      clearInterval(feeder);
      const authorizedGeneration = capture.capture.state().generation;
      capture.interrupt(true, 7);
      const gap = await eventually(async () => {
        const state = await status();
        return state.connected && state.diagnostic.captureIssue === "capture_frame_gap" && state;
      }, "heartbeat diagnoses interruption with no fresh image");
      assert.equal(capture.capture.state().generation, authorizedGeneration);
      approvals.requestedRevision = randomUUID();
      const denied = await client.checkOperationalStartup(randomUUID(), approvals.requestedRevision);
      assert.deepEqual(denied, { authorization: "unavailable", issue: "authorization_denied" });
      Object.assign(approvals, denied);
      runtime.wake();
      const failure = await eventually(async () => {
        const state = await status();
        return state.diagnostic.startupIssue === "authorization_denied" && state;
      }, "startup issue persisted");
      assert.equal(failure.diagnostic.requestedRevision, approvals.requestedRevision);
      assert.equal(failure.diagnostic.appliedRevision, null);

      unavailable = true;
      runtime.wake();
      await eventually(async () => runtime!.state().connection === "unavailable", "network interruption detected");
      unavailable = false;
      feeder = setInterval(() => capture.frame(frame(sequence++ % 8)), 150);
      const recovered = await eventually(async () => {
        const state = await status();
        return state.diagnostic.capture === "available" && state.diagnostic.recovery && state;
      }, "automatic HTTP and capture recovery");
      assert.equal(runtime.state().paired, true);
      assert.equal(capture.capture.state().generation, authorizedGeneration);
      assert.ok(recovered.diagnostic.framesReceived > gap.diagnostic.framesReceived);
      assert.ok(recovered.diagnostic.lastInterruptionAtMs);
      assert.ok(recovered.lastRecoveryAt);

      clearInterval(feeder);
      capture.interrupt(false);
      await eventually(async () => (await status()).previewId === null, "native revocation invalidates previous image");
      assert.equal((await view({ image: true, login: owner })).status, 404);
      const beforeExpiry = await status();
      await db.query("update vip_projects set status='expired' where id=$1", [pilot]);
      const expired = await eventually(async () => {
        const state = await status();
        return state.connected && !state.previewAllowed && state.lastContactAt !== beforeExpiry.lastContactAt && state;
      }, "heartbeat continues after authorization expiry");
      assert.equal(expired.diagnostic.segmentsStarted, 0);
      assert.equal(expired.lastRecoveryAt, recovered.lastRecoveryAt);
      assert.equal(runtime.state().paired, true);
      assert.equal((await view({ request: true, login: owner })).status, 404);
      assert.equal((await attempt({ ...template, id: randomUUID(), source: expired.diagnostic.source, capturedAtMs: Date.now() })).status, 403);
      assert.equal((await db.query("select * from vip_mosaic_submissions")).rows.length, 0);
      assert.equal((await db.query("select * from usage_events")).rows.length, 0);
      assert.equal(unauthorizedOperationCalls, 0);
      assert.equal(await rc6.pairingStatus(), true);
      assert.equal((await view({ login: outsider, installation: rc6.agentId })).status, 200);
      assert.deepEqual((await db.query("select report from vip_mosaic_group_diagnostics where group_id=$1", [rc6Group])).rows,
        [{ report: { version: "1.0.0-rc.6" } }]);

      await db.exec("reset role");
      await db.exec("set role authenticated");
      await assert.rejects(db.query("select preview_jpeg from vip_mosaic_setup_transport"), /permission denied/);
      await assert.rejects(db.query("select public.read_vip_mosaic_setup($1,$2,false,true)", [client.agentId, org]), /permission denied/);
      await db.exec("reset role");
      await db.exec("set role service_role");
      await db.query(`update vip_mosaic_setup_transport
        set preview_jpeg='expired', preview_expires_at=now()-interval '1 minute' where agent_id=$1`, [client.agentId]);
      await db.query("insert into vip_mosaic_setup_nonces values ($1,'expired',now()-interval '5 minutes') on conflict do nothing", [client.agentId]);
      assert.equal((await rpc("purge_vip_mosaic_setup_transport", [])).error, null);
      assert.equal((await db.query("select * from vip_mosaic_setup_nonces where nonce='expired'")).rows.length, 0);
      assert.deepEqual((await db.query("select preview_jpeg from vip_mosaic_setup_transport where agent_id=$1", [client.agentId])).rows,
        [{ preview_jpeg: null }]);

      const evidence = process.env.MONITORIA_VIP_GATE2_EVIDENCE;
      if (evidence) {
        await mkdir(evidence, { mode: 0o700, recursive: true });
        await writeFile(path.join(evidence, "primeira-imagem.jpg"), jpeg, { mode: 0o600 });
        await writeFile(path.join(evidence, "atualizacao.jpg"), refreshedJpeg, { mode: 0o600 });
        await writeFile(path.join(evidence, "resultado.json"), JSON.stringify({ backend: rest ? "PostgreSQL 17 + PostgREST" : "PGlite", first: { sha256: checksum, bytes: jpeg.length,
          receivedAt: persisted.rows[0]?.preview_received_at, receiptRecovered: true },
          refresh: { sha256: createHash("sha256").update(refreshedJpeg).digest("hex"), bytes: refreshedJpeg.length },
          noGroup: heartbeat.diagnostic, interrupted: gap.diagnostic, startupFailure: failure.diagnostic, recovered: recovered.diagnostic,
          afterTrial: expired.diagnostic, aiCalls: 0 }, null, 2) + "\n", { mode: 0o600 });
      }
    } finally { clearInterval(feeder); }
  } finally {
    clearInterval(browserTimer);
    runtime?.close();
    capture.capture.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});
