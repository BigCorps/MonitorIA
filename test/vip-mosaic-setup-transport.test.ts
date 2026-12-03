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
import { VIP_MOSAIC_SETUP_PATH, type StartupIssue } from "../agent/src/vip-mosaic/setup-contract";
import { decodeInstallationProofHeader, verifyInstallationHttpRequest } from "../src/lib/agent-proof-request";
import { readVipMosaicConfiguration, VIP_MOSAIC_CONFIGURATION_PATH } from "../src/lib/vip-mosaic-configuration";
import { redeemVipMosaicPairing, VIP_MOSAIC_PAIR_PATH } from "../src/lib/vip-mosaic-pairing";
import { receiveVipMosaicSetup, serveVipMosaicSetup } from "../src/lib/vip-mosaic-setup-transport";
import { encodeInstallationProofHeader, signInstallationHttpRequest } from "../agent/src/v104/request-proof";
import { createMosaicSetupRuntime } from "../tools/vip-mosaic-simulator/setup-runtime.mjs";
import { createMosaicLocalCapture, encodeMosaicSetupJpeg } from "../tools/vip-mosaic-simulator/local-capture.mjs";
import { installMosaicDatabaseFixture } from "./support/vip-mosaic-database";

const sitePath = "/api/vip/mosaic/setup";
const width = 360;
const height = 240;
const frameBytes = width * height * 4;
const version = "1.0.0-rc.7";
const postgrest = process.env.MONITORIA_VIP_GATE2_POSTGREST;
const postgres = process.env.MONITORIA_VIP_GATE2_POSTGRES;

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
    frame(data: Buffer) {
      const header = Buffer.alloc(24);
      header.write("MVP3");
      header.writeUInt32LE(width, 4);
      header.writeUInt32LE(height, 8);
      header.writeUInt32LE(++sequence, 12);
      header.writeBigUInt64LE(BigInt(Date.now()), 16);
      child.stdout.write(Buffer.concat([header, data]));
    },
    interrupt(temporary: boolean) {
      revoked = sequence;
      child.stdout.write(Buffer.concat([Buffer.from(temporary ? "MVP4" : "MVP1"), Buffer.alloc(8)]));
    },
  };
}

test("Gate 2 uses signed HTTP, decoded moving video and real VIP PostgreSQL procedures before trial", { timeout: 70_000 }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), "monitoria-rc7-gate2-"));
  const db = await openDatabase();
  const rest = postgrest && createClient(postgrest, process.env.MONITORIA_VIP_GATE2_POSTGREST_SERVICE_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => {
      const url = new URL(input.toString());
      assert.equal(url.hostname, "127.0.0.1");
      url.pathname = url.pathname.replace(/^\/rest\/v1\//, "/");
      return fetch(url, init);
    } },
  });
  const [org, pilot, location, otherOrg, otherProject, otherSite] = Array.from({ length: 6 }, randomUUID);
  const logins = new Map<string, { organizationId: string; role: string }>([[randomUUID(), { organizationId: org!, role: "owner" }],
    [randomUUID(), { organizationId: otherOrg!, role: "admin" }], [randomUUID(), { organizationId: org!, role: "member" }]]);
  const [owner, outsider, viewer] = [...logins.keys()];
  const capture = source();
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

  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url!, `http://${incoming.headers.host}`);
      const isPost = incoming.method === "POST";
      const request = new Request(url, { method: incoming.method, headers: incoming.headers as HeadersInit,
        ...(isPost ? { body: Readable.toWeb(incoming), duplex: "half" } : {}) } as RequestInit);
      let response: Response;
      if (url.pathname === VIP_MOSAIC_PAIR_PATH) {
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
          async session() { return logins.get(request.headers.get("cookie")?.split("=")[1] ?? "") ?? null; },
          read: (p) => rest ? rest.rpc("read_vip_mosaic_setup", p) : rpc("read_vip_mosaic_setup", [p.p_agent, p.p_org, p.p_request, p.p_image]),
        });
      } else {
        unauthorizedOperationCalls++;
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
    if (rest) {
      await db.exec("notify pgrst, 'reload schema'");
      await eventually(async () => !(await rest.from("vip_mosaic_setup_transport").select("agent_id")).error, "PostgREST Gate 2 schema loaded");
    }
    await db.exec("set role service_role");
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
    assert.equal(heartbeat.diagnostic.version, version);
    assert.equal((await db.query("select id from vip_mosaic_groups where agent_id=$1", [client.agentId])).rows.length, 0);
    assert.equal((await view({ image: true, login: owner })).status, 404);

    const pixels = execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi",
      "-i", `testsrc2=size=${width}x${height}:rate=5`, "-vf", "drawgrid=w=120:h=120:t=2:c=black",
      "-frames:v", "8", "-c:v", "rawvideo", "-threads", "1", "-f", "rawvideo", "-pix_fmt", "bgra", "pipe:1"],
      { maxBuffer: 4 * 1024 * 1024 });
    const frame = (n: number) => pixels.subarray(n * frameBytes, (n + 1) * frameBytes);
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
      capture.interrupt(true);
      const gap = await eventually(async () => {
        const state = await status();
        return state.connected && state.diagnostic.captureIssue === "capture_interrupted" && state;
      }, "heartbeat diagnoses interruption with no fresh image");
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
    runtime?.close();
    capture.capture.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.close();
    await rm(root, { recursive: true, force: true });
  }
});
