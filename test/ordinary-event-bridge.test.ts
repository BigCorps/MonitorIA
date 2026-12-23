import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createHash } from "node:crypto";
import { allowsIdleHint, ordinaryPublication, prepareOrdinaryCheckpoint, stationScope } from "../src/lib/ordinary-event-bridge";
import type { FrozenEventAnalysisContext } from "../src/lib/event-ingestion-context";

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const org = "551ce365-83ed-40b4-9b28-574e0adb228f", agent = uid(2), camera = "0d161b00-3643-4908-a40b-e22f90f16c2e", site = uid(4), other = uid(5);
const revision = "a".repeat(64);
const canonical = {
  schemaVersion: "1.5", headline: "Pessoa em movimento", primaryEventType: "person_present",
  summary: "Uma pessoa circula na área.", observations: [], people: [], vehicles: [], objects: [],
  stateObservations: [], sessionSignals: [], entityRelations: [], zoneIds: [], tags: [],
  sceneComplexity: {
    visiblePersonCount: 1, visibleVehicleCount: 0, simultaneousActionCount: 0,
    crowdLevel: "low", identityAmbiguity: "medium", actionAssignmentConfidence: .8, confidence: .8, notes: [],
  },
  confidence: .8, requiresReview: true, reviewReasons: [],
};
const body = {
  ingestionId: uid(20), lease: uid(30), eventId: uid(40),
  profileRevision: revision, canonical, resolution: "local", reason: "deterministic_evidence", anchors: [],
  metrics: { durationMs: 6000, cpuSeconds: .2, childCpuSeconds: .25, processRssBytes: 500_000,
    processingMs: 720, queueMs: 10, coverage: { frames: 5, sampledMs: 5800, gaps: [] },
    qwen: "not_needed", qwenCalls: 0, qwenMs: 0, qwenQueueMs: 0 },
};

test("only configured station secrets resolve a camera scope", () => {
  const previous = { ...process.env };
  try {
    delete process.env.MONITORIA_ORDINARY_EVENTS_ENABLED;
    const token = "z".repeat(43);
    const digest = createHash("sha256").update(token).digest("hex");
    const row = { organizationId: org, cameraId: camera, agentId: agent, digest, mode: "shadow" };
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify([row]);
    assert.equal(stationScope("Bearer " + token), null);
    process.env.MONITORIA_ORDINARY_EVENTS_ENABLED = "1";
    assert.deepEqual(stationScope("Bearer " + token), { organizationId: org, cameraId: camera, agentId: agent });
    assert.equal(stationScope("Bearer " + "x".repeat(43)), null);
    const scope = { organizationId: org, cameraId: camera, agentId: agent };
    assert.equal(allowsIdleHint("Bearer " + token, scope), true);
    assert.equal(allowsIdleHint(null, scope), false);
    assert.equal(allowsIdleHint("Bearer " + "x".repeat(43), scope), false);
    for (const field of ["cameraId", "agentId", "organizationId"]) {
      assert.equal(allowsIdleHint("Bearer " + token, { ...scope, [field]: other }), false);
    }
    for (const mode of ["live", "market_auto", "drain", "canary"]) {
      process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify([
        { ...row, mode, ...(mode === "canary" ? { canaryId: other } : {}) },
      ]);
      assert.equal(allowsIdleHint("Bearer " + token, scope), false);
    }
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = "[]";
    assert.equal(allowsIdleHint("Bearer " + token, scope), false);
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify([row, { ...row, cameraId: other }]);
    assert.equal(stationScope("Bearer " + token), null);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  }
});

test("configured camera scopes scale past the pilot without accepting duplicate identities", () => {
  const enabled = process.env.MONITORIA_ORDINARY_EVENTS_ENABLED;
  const previous = process.env.MONITORIA_ORDINARY_EVENT_STATIONS;
  try {
    process.env.MONITORIA_ORDINARY_EVENTS_ENABLED = "1";
    const tokens = Array.from({length:192}, (_,i) => createHash("sha256").update("test-station-"+i).digest("base64url"));
    const rows = tokens.map((token,i) => ({organizationId:org,cameraId:uid(1000+i),agentId:uid(2000+i),digest:createHash("sha256").update(token).digest("hex"),mode:"shadow"}));
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify(rows);
    assert.deepEqual(stationScope("Bearer "+tokens[191]), {organizationId:org,cameraId:uid(1191),agentId:uid(2191)});
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify([...rows,{...rows[0],cameraId:uid(9000)}]);
    assert.equal(stationScope("Bearer "+tokens[191]),null);
    process.env.MONITORIA_ORDINARY_EVENT_STATIONS = JSON.stringify([...rows,{...rows[0],digest:"f".repeat(64)}]);
    assert.equal(stationScope("Bearer "+tokens[191]),null);
  } finally {
    if (enabled===undefined) delete process.env.MONITORIA_ORDINARY_EVENTS_ENABLED;
    else process.env.MONITORIA_ORDINARY_EVENTS_ENABLED=enabled;
    if (previous===undefined) delete process.env.MONITORIA_ORDINARY_EVENT_STATIONS;
    else process.env.MONITORIA_ORDINARY_EVENT_STATIONS=previous;
  }
});

test("the canonical checkpoint is bound to the frozen revision and has zero external cost", () => {
  const context = {
    planCode: "intensive", ordinaryProfileRevision: revision,
    cameraProfile: {
      cameraId: camera, profileVersion: 2, environmentDescription: "Loja",
      monitoringGoals: ["Observar circulação"], ignoreInstructions: [], zones: [],
      timezone: "America/Sao_Paulo",
    },
  } as unknown as FrozenEventAnalysisContext;
  const parsed = ordinaryPublication.parse(body);
  const saved = prepareOrdinaryCheckpoint(parsed, context);
  assert.equal(saved.event?.primaryEventType, "person_present");
  assert.equal(saved.checkpoint?.outcome.final.provider, "monitoria_inference_local");
  assert.equal(saved.checkpoint?.finalCost.totalCostUsd, 0);
  assert.throws(() => prepareOrdinaryCheckpoint({ ...parsed, profileRevision: "b".repeat(64) }, context));
  assert.equal(ordinaryPublication.safeParse({ ...body, resolution: "qwen" }).success, false);
  assert.equal(ordinaryPublication.safeParse({ ...body, canonical: null }).success, false);
});

test("PostgreSQL fences live jobs, leaves shadow with legacy, and handles retry, revocation and expiry", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA private;
    CREATE FUNCTION private.require_monitoria_service_role() RETURNS void LANGUAGE plpgsql AS $$ BEGIN END $$;
    CREATE TABLE public.agents(id uuid PRIMARY KEY, organization_id uuid, site_id uuid, platform text, status text);
    CREATE TABLE public.cameras(id uuid PRIMARY KEY, organization_id uuid, site_id uuid, status text);
    CREATE TABLE public.agent_cameras(agent_id uuid, camera_id uuid, enabled boolean);
    CREATE TABLE public.camera_entitlements(camera_id uuid, organization_id uuid, monitoring_allowed boolean);
    CREATE TABLE public.analysis_jobs(id uuid PRIMARY KEY, status text, last_error text,
      updated_at timestamptz, processing_started_at timestamptz, processing_heartbeat_at timestamptz);
    CREATE TABLE public.event_ingestions(
      id uuid PRIMARY KEY, organization_id uuid, source_agent_id uuid, camera_id uuid,
      analysis_job_id uuid, agent_event_id uuid, capture_session_id uuid, analysis_context jsonb,
      started_at timestamptz, ended_at timestamptz, status text, last_error text,
      expected_frame_count int NOT NULL DEFAULT 1,
      updated_at timestamptz, evidence_ready_at timestamptz, next_retry_at timestamptz,
      prepared_analysis jsonb, prepared_analysis_meta jsonb, ai_completed_at timestamptz,
      processing_lease_token uuid, processing_lease_expires_at timestamptz,
      processing_started_at timestamptz, processing_heartbeat_at timestamptz, attempt_count int DEFAULT 0,
      CONSTRAINT event_ingestions_status_check CHECK(status IN ('receiving','queued','processing','completed','retry','failed_terminal'))
    );
    CREATE TABLE public.event_ingestion_frames(ingestion_id uuid);
  `);
  const baseline = await readFile(new URL("../supabase/migrations/20260823150000_monitoria_102_release_candidate.sql", import.meta.url), "utf8");
  const originalClaim = baseline.match(/create or replace function public\.claim_monitoria_event_ingestion\([\s\S]+?\$\$;/);
  assert.ok(originalClaim);
  await db.exec(originalClaim[0]);
  await db.exec(await readFile(new URL("../supabase/migrations/20261213185000_ordinary_local_event_bridge.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261214164219_ordinary_event_retry_fair_queue.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../supabase/migrations/20261215175053_ordinary_inconclusive_fallback.sql", import.meta.url), "utf8"));
  await db.query("INSERT INTO agents VALUES ($1,$2,$3,'linux','online')", [agent, org, site]);
  await db.query("INSERT INTO cameras VALUES ($1,$2,$3,'online')", [camera, org, site]);
  await db.query("INSERT INTO agent_cameras VALUES ($1,$2,true)", [agent, camera]);
  await db.query("INSERT INTO camera_entitlements VALUES ($1,$2,true)", [camera, org]);
  async function seed(n: number, mode: string | null, status: string) {
    await db.query("INSERT INTO analysis_jobs(id,status) VALUES ($1,'queued')", [uid(n+100)]);
    await db.query(`INSERT INTO event_ingestions(id,organization_id,source_agent_id,camera_id,analysis_job_id,agent_event_id,
      started_at,ended_at,evidence_ready_at,analysis_context,ordinary_mode,status)
      VALUES ($1,$2,$3,$4,$5,$6,now()-interval '8s',now()-interval '2s',now(),$7,$8,$9)`,
    [uid(n), org, agent, camera, uid(n+100), uid(n+200), { profileVersion: 2, ordinaryProfileRevision: revision, ordinaryMode: mode }, mode, status]);
  }
  const scope = [org, agent, camera] as const;
  const value = async (sql: string, params: unknown[]) =>
    (await db.query<{ value: any }>(sql, params)).rows[0]?.value;
  const claim = (requested = camera) =>
    value("SELECT claim_ordinary_event($1,$2,$3) AS value", [org, agent, requested]);
  const legacy = (n: number) => db.query("SELECT * FROM claim_monitoria_event_ingestion($1,420)", [uid(n)]);
  const save = (n: number, lease: string, result: unknown) =>
    value("SELECT save_ordinary_event($1,$2,$3,$4,$5,$6,$7,$8) AS value",
      [...scope, uid(n), lease, result, canonical, { schemaVersion: "monitoria-prepared-analysis/1" }]);

  await seed(20, "live", "ordinary_pending");
  assert.equal((await legacy(20)).rows.length, 0);
  assert.equal(await claim(other), null);
  const leased = await claim();
  assert.equal(leased.ingestionId, uid(20));
  assert.equal((await claim()).lease, leased.lease);
  assert.equal(await save(20, uid(30), body), null);
  await db.query("UPDATE agent_cameras SET enabled=false");
  assert.equal(await save(20, leased.lease, body), null);
  await db.query("UPDATE agent_cameras SET enabled=true");
  assert.equal(await value("SELECT defer_ordinary_event($1,$2,$3,$4,$5) AS value", [...scope, uid(20), leased.lease]), true);
  assert.deepEqual(await claim(), {});
  await db.query("UPDATE event_ingestions SET ordinary_not_before=now()-interval '1s' WHERE id=$1", [uid(20)]);
  const resumed = await claim();
  assert.notEqual(resumed.lease, leased.lease);
  assert.deepEqual(await save(20, resumed.lease, body), { accepted: true, duplicate: false, finalize: true });
  assert.deepEqual(await save(20, resumed.lease, body), { accepted: true, duplicate: true, finalize: true });
  assert.equal(await save(20, resumed.lease, { changed: true }), null);
  assert.equal((await legacy(20)).rows.length, 1);
  assert.equal((await legacy(20)).rows.length, 0);
  assert.equal(await value("SELECT prepared_analysis->>'schemaVersion' AS value FROM event_ingestions WHERE id=$1", [uid(20)]), "1.5");

  await seed(21, "shadow", "queued");
  assert.equal((await legacy(21)).rows.length, 1);
  const shadow = await claim();
  assert.deepEqual(await save(21, shadow.lease, body), { accepted: true, duplicate: false, finalize: false });
  assert.equal(await value("SELECT prepared_analysis AS value FROM event_ingestions WHERE id=$1", [uid(21)]), null);

  await seed(22, "live", "ordinary_pending");
  await db.query("UPDATE event_ingestions SET evidence_ready_at=now()-interval '11 minutes' WHERE id=$1", [uid(22)]);
  assert.equal(await value("SELECT expire_ordinary_events() AS value", []), 1);
  assert.equal(await value("SELECT status AS value FROM event_ingestions WHERE id=$1", [uid(22)]), "queued");
  assert.equal(await value("SELECT analysis_context->>'ordinaryMode' AS value FROM event_ingestions WHERE id=$1", [uid(22)]), "shadow");
  assert.equal((await legacy(22)).rows.length, 1);
  assert.equal((await legacy(22)).rows.length, 0);

  await seed(27, "live", "ordinary_pending");
  const inconclusive = await claim();
  const result = {resolution:"inconclusive",reason:"no_confirmed_observation",canonical:null};
  const fallback = await value("SELECT save_ordinary_event($1,$2,$3,$4,$5,$6,NULL,NULL) AS value", [...scope, uid(27), inconclusive.lease, result]);
  assert.deepEqual(fallback, {accepted:true,duplicate:false,finalize:true});
  assert.equal(await value("SELECT ordinary_result->>'resolution' AS value FROM event_ingestions WHERE id=$1", [uid(27)]), "inconclusive");
  assert.equal(await value("SELECT analysis_context->>'ordinaryMode' AS value FROM event_ingestions WHERE id=$1", [uid(27)]), "shadow");
  assert.equal((await legacy(27)).rows.length, 1);
  assert.equal((await legacy(27)).rows.length, 0);
  assert.deepEqual(await value("SELECT save_ordinary_event($1,$2,$3,$4,$5,$6,NULL,NULL) AS value", [...scope, uid(27), inconclusive.lease, result]), {accepted:true,duplicate:true,finalize:false});

  // A deferred receipt must not monopolize the queue once a newer receipt
  // became eligible before the deferred retry time.
  await seed(25, "shadow", "completed");
  await seed(26, "shadow", "completed");
  await db.query("UPDATE event_ingestions SET evidence_ready_at=now()-interval '2 minutes', ordinary_not_before=now()-interval '1 second' WHERE id=$1", [uid(25)]);
  await db.query("UPDATE event_ingestions SET evidence_ready_at=now()-interval '20 seconds' WHERE id=$1", [uid(26)]);
  const fair = await claim();
  assert.equal(fair.ingestionId, uid(26));
  assert.equal((await claim()).lease, fair.lease);
  assert.equal((await save(26, fair.lease, body)).accepted, true);
  const retried = await claim();
  assert.equal(retried.ingestionId, uid(25));
  assert.equal((await save(25, retried.lease, body)).accepted, true);

  await seed(23, null, "receiving");
  await seed(24, null, "receiving");
  await db.query("UPDATE event_ingestions SET evidence_ready_at=NULL WHERE id IN ($1,$2)", [uid(23), uid(24)]);
  const ready = (n: number) =>
    value("SELECT ready_ordinary_event($1,'shadow',$2) AS value", [uid(n), uid(50)]);
  assert.equal(await ready(23), null);
  await db.query("INSERT INTO event_ingestion_frames VALUES ($1),($2)", [uid(23), uid(24)]);
  assert.equal(await ready(23), "live");
  assert.equal(await ready(23), "live");
  assert.equal(await ready(24), "shadow");
  assert.equal((await legacy(23)).rows.length, 0);
  assert.equal((await legacy(24)).rows.length, 1);
  assert.equal(await value("SELECT has_function_privilege('authenticated','public.claim_ordinary_event(uuid,uuid,uuid)','EXECUTE') AS value", []), false);
});

test("the real HTTP bridge claims the permitted receipt and acknowledges shadow publication", async t => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
    Object.assign(process.env, originalEnv);
    globalThis.fetch = originalFetch;
  });
  const token = "p".repeat(43);
  const config = { organizationId: org, cameraId: camera, agentId: agent,
    digest: createHash("sha256").update(token).digest("hex"), mode: "shadow" };
  Object.assign(process.env, { MONITORIA_ORDINARY_EVENTS_ENABLED: "1",
    MONITORIA_ORDINARY_EVENT_STATIONS: JSON.stringify([config]),
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9973", SUPABASE_SERVICE_ROLE_KEY: "fixture" });
  const startedAt = "2026-12-13T18:00:00.000Z";
  const endedAt = "2026-12-13T18:00:06.000Z";
  let saved = 0;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    assert.equal(url.origin, "http://127.0.0.1:9973");
    if (url.pathname.endsWith("/rpc/claim_ordinary_event")) {
      assert.deepEqual(await req.json(), { p_org: org, p_agent: agent, p_camera: camera });
      return Response.json({ ingestionId: body.ingestionId, lease: body.lease, eventId: body.eventId, startedAt, endedAt });
    }
    if (url.pathname.endsWith("/event_ingestion_frames")) {
      assert.equal(url.searchParams.get("ingestion_id"), "eq." + body.ingestionId);
      return Response.json([{ timeline: { source: "rtsp_timeline",
        segmentId: "1797184800000-000001.ts", sourceTimestamp: startedAt, internal: "never exported" } }]);
    }
    if (url.pathname.endsWith("/event_ingestions")) {
      assert.equal(url.searchParams.get("organization_id"), "eq." + org);
      assert.equal(url.searchParams.get("source_agent_id"), "eq." + agent);
      assert.equal(url.searchParams.get("camera_id"), "eq." + camera);
      return Response.json({ started_at: startedAt, ended_at: endedAt,
        analysis_context: { planCode: "intensive", ordinaryProfileRevision: revision,
          cameraProfile: { cameraId: camera, profileVersion: 2, environmentDescription: "Loja",
            monitoringGoals: ["Observar circulação"], ignoreInstructions: [], zones: [], timezone: "America/Sao_Paulo" } } });
    }
    assert.ok(url.pathname.endsWith("/rpc/save_ordinary_event"));
    const update = await req.json();
    assert.equal(update.p_result.resolution, "local");
    assert.equal(update.p_event.primaryEventType, "person_present");
    assert.equal(update.p_checkpoint.outcome.final.provider, "monitoria_inference_local");
    saved++;
    return Response.json({ accepted: true, duplicate: false, finalize: false });
  };
  const { NextRequest } = await import("next/server");
  const { POST } = await import("../app/api/internal/inference-ordinary/route");
  const send = (payload: unknown, authorization = token) =>
    POST(new NextRequest("http://127.0.0.1:9972/api/internal/inference-ordinary", {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + authorization },
      body: JSON.stringify(payload),
    }));
  assert.equal((await send({ action: "claim" }, "x".repeat(43))).status, 401);
  const claim = await send({ action: "claim" });
  assert.equal(claim.status, 200);
  assert.deepEqual((await claim.json()).timelineAnchors,
    [{ segmentId: "1797184800000-000001.ts", sourceTimestamp: startedAt }]);
  assert.equal((await send({ ...body, profileRevision: "b".repeat(64) })).status, 409);
  assert.deepEqual(await (await send(body)).json(), { accepted: true, duplicate: false });
  assert.equal(saved, 1);
});
