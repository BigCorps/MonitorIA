import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { config, discovery, sha, scope } from "../src/video-audit/config";
import { consent, exchange } from "../src/video-audit/oauth";
import { serve } from "../src/video-audit/server";

const origin = "https://audit.example",
  resource = origin + "/mcp/auditoria";
const storage = "https://test.supabase.co";
const user = randomUUID(),
  org = randomUUID(),
  site = randomUUID(),
  camera = randomUUID(),
  event = randomUUID(),
  file = randomUUID();
const verifier = "v".repeat(64);
const clients = ["codex", "claude"].map((agent) => ({
  agent,
  id: "audit-" + agent + "-private",
  secret_sha256: sha(agent.repeat(12)),
  redirect: "https://" + agent + ".example/oauth",
  allow: [{ user, org, site, camera }],
}));
const env = {
  VIDEO_AUDIT_ORIGIN: origin,
  VIDEO_AUDIT_ENABLED: "true",
  VIDEO_AUDIT_CLIENTS_JSON: JSON.stringify(clients),
};
const cfg = config(new Request(resource), env)!;
const args = {
  audit_id: randomUUID(),
  organization_id: org,
  site_id: site,
  camera_id: camera,
  kind: "event",
  action: "sign",
  file_id: file,
};
const expires = new Date(Date.now() + 3600000).toISOString();
const fileRow = {
  file_id: file,
  event_id: event,
  object_version: "v1",
  sha: sha("synthetic"),
  bytes: 1024,
  starts_at: "2026-12-16T04:00:00Z",
  ends_at: "2026-12-16T04:01:00Z",
  valid_until: expires,
  bucket: "event-clips",
  object_name: [org, camera, "2026/12/16", event, "clip.mp4"].join("/"),
};
function fixture() {
  const logs: any[] = [],
    sessions: any[] = [];
  const state = {
    file: { ...fileRow },
    failLog: false,
    replace: false,
    drop: false,
    authorized: true,
    ttl: 0,
    signed: 0,
  };
  const db = {
    from(table: string) {
      const filters: ((s: any) => boolean)[] = [];
      let changes: any = null;
      const chain = {
        select() {
          return chain;
        },
        limit() {
          return chain;
        },
        match(values: Record<string, unknown>) {
          filters.push((s) =>
            Object.entries(values).every(([k, v]) => s[k] === v),
          );
          return chain;
        },
        eq(k: string, v: unknown) {
          filters.push((s) => s[k] === v);
          return chain;
        },
        gt(k: string, v: string) {
          filters.push((s) => s[k] > v);
          return chain;
        },
        in(k: string, v: string[]) {
          filters.push((s) => v.includes(s[k]));
          return chain;
        },
        is(k: string, v: unknown) {
          filters.push((s) => s[k] === v);
          return chain;
        },
        update(value: any) {
          changes = value;
          return chain;
        },
        async insert(row: any) {
          if (table === "video_audit_sessions")
            sessions.push({
              ...row,
              id: randomUUID(),
              code_until: expires,
              expires_at: expires,
              revoked_at: null,
            });
          else if (table === "video_audit_transfers") {
            logs.push(row);
          } else {
            assert.equal(table, "mcp_tool_audit_logs");
            if (state.failLog) return { error: true };
            logs.push(row);
          }
          return { error: null };
        },
        async maybeSingle() {
          return { data: run()[0] ?? null };
        },
        then(resolve: (v: unknown) => unknown) {
          return resolve({ data: run() });
        },
      };
      function run() {
        const rows =
          table === "organization_members"
            ? [
                {
                  organization_id: org,
                  user_id: user,
                  role: state.authorized ? "admin" : "viewer",
                  organizations: { name: "Empresa" },
                },
              ]
            : table === "cameras"
              ? [
                  {
                    organization_id: org,
                    id: camera,
                    site_id: site,
                    name: "<video>",
                    sites: { name: "Local", organization_id: org },
                  },
                ]
              : table === "video_audit_transfers"
                ? logs
                : sessions;
        return rows
          .filter((s) => filters.every((f) => f(s)))
          .map((s) => Object.assign(s, changes));
      }
      return chain;
    },
    async rpc(name: string, p: any) {
      const s = sessions.find(
        (x) => x.token_hash === p.p_digest && !x.revoked_at,
      );
      if (!s || !state.authorized) return { data: [] };
      if (name === "video_audit_scope_v1")
        return {
          data: [
            {
              user_id: user,
              client_id: s.client_id,
              registration_hash: s.registration_hash,
              valid_until: s.expires_at,
              organization_id: org,
              site_id: site,
              camera_id: camera,
            },
          ],
        };
      if (name === "video_audit_ack_v1") {
        const row = logs.find(
          (x) =>
            x.id === p.p_id &&
            x.agent === p.p_agent &&
            x.client_id === s.client_id &&
            x.audit_id === p.p_audit,
        );
        if (!row || row.sha256 !== p.p_sha || p.p_bytes !== row.expected_bytes)
          return { data: false };
        row.outcome = p.p_outcome;
        return { data: true };
      }
      if (name === "video_audit_usage_v1")
        return { data: { agent: p.p_agent, measured_bytes: 1024 } };
      assert.equal(name, "video_audit_files_v1");
      assert.deepEqual([p.p_org, p.p_site, p.p_camera], [org, site, camera]);
      return { data: state.drop ? [] : [{ ...state.file }] };
    },
    storage: {
      from(bucket: string) {
        assert.equal(bucket, "event-clips");
        return {
          async createSignedUrl(path: string, ttl: number) {
            state.ttl = ttl;
            state.signed++;
            if (state.replace) state.file.object_version = "v2";
            return {
              data: {
                signedUrl:
                  storage +
                  "/storage/v1/object/sign/" +
                  bucket +
                  "/" +
                  path +
                  "?token=private" +
                  state.signed,
              },
            };
          },
        };
      },
    },
  } as unknown as SupabaseClient;
  return { db, logs, state, sessions };
}
function authorizeURL(i: number) {
  const c = clients[i];
  return (
    resource +
    "/authorize?" +
    new URLSearchParams({
      client_id: c.id,
      response_type: "code",
      resource,
      scope,
      redirect_uri: c.redirect,
      state: "state",
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    })
  );
}
const submit = (url: string, fields: Record<string, string>, site = origin) =>
  new Request(url, {
    method: "POST",
    headers: { origin: site },
    body: new URLSearchParams(fields),
  });
async function authorize(db: SupabaseClient, i: number) {
  const url = authorizeURL(i);
  const form = await consent(new Request(url), cfg, user, db);
  assert.equal(form.status, 200);
  const body = await form.text();
  assert.match(body, /&lt;video&gt;/);
  assert.doesNotMatch(body, / checked/);
  const binding = body.match(/name="binding" value="([a-f0-9]+)"/)![1];
  const grant = { decision: "approve", camera, binding };
  for (const fields of [
    { ...grant, camera: randomUUID() },
    { ...grant, binding: "bad" },
    { decision: "approve", binding, camera: "" },
  ])
    assert.equal(
      (await consent(submit(url, fields), cfg, user, db)).status,
      403,
    );
  assert.equal(
    (
      await consent(
        submit(url, grant, "https://foreign.example"),
        cfg,
        user,
        db,
      )
    ).status,
    403,
  );
  const res = await consent(submit(url, grant), cfg, user, db);
  assert.equal(res.status, 303);
  const dest = new URL(res.headers.get("location")!);
  assert.equal(dest.searchParams.get("state"), "state");
  const code = dest.searchParams.get("code")!;
  const redeem = (j = i, v = verifier) =>
    exchange(
      submit(resource + "/token", {
        code,
        resource,
        client_id: clients[j].id,
        client_secret: clients[j].agent.repeat(12),
        redirect_uri: clients[j].redirect,
        code_verifier: v,
        grant_type: "authorization_code",
      }),
      cfg,
      db,
    );
  assert.equal((await redeem(1 - i)).status, 400);
  assert.equal((await redeem(i, "x".repeat(50))).status, 400);
  const response = await redeem();
  assert.equal(response.status, 200);
  assert.equal((await redeem()).status, 400);
  return (await response.json()).access_token as string;
}

async function rpc(
  db: SupabaseClient,
  token: string,
  params: any = {},
  method = "tools/call",
  configuration = cfg,
) {
  const req = new Request(resource, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const r = await serve(req, configuration, db);
  assert.match(r.headers.get("cache-control")!, /no-store/);
  if (r.status !== 200) return { status: r.status };
  const text = await r.text();
  const sse = text.split(/\r?\n/).find((l) => l.startsWith("data:"));
  return JSON.parse(sse ? sse.slice(5).trim() : text);
}

test("Descoberta separada, desativada por padrão e sem registro público", () => {
  assert.equal(config(new Request(resource), {}), null);
  assert.equal(config(new Request("https://other.example"), env), null);
  assert.equal(
    config(new Request(resource), {
      ...env,
      VIDEO_AUDIT_CLIENTS_JSON: JSON.stringify([clients[0], clients[0]]),
    }),
    null,
  );
  assert.ok(cfg);
  const before = { ...process.env };
  try {
    process.env.VIDEO_AUDIT_ENABLED = "false";
    assert.equal(discovery(new Request(resource), true).status, 404);
    Object.assign(process.env, env);
    assert.equal(discovery(new Request(resource), true).status, 200);
  } finally {
    process.env = before;
  }
});

test("OAuth privado • consentimento, isolamento, ferramentas, renovação, revogação e erros sem vazamento", async () => {
  const { db, logs, state, sessions } = fixture();
  process.env.NEXT_PUBLIC_SUPABASE_URL = storage;
  state.authorized = false;
  assert.equal(
    (await consent(new Request(authorizeURL(0)), cfg, user, db)).status,
    403,
  );
  state.authorized = true;
  assert.equal(
    (
      await consent(
        new Request(authorizeURL(0).replace("S256", "plain")),
        cfg,
        user,
        db,
      )
    ).status,
    400,
  );
  assert.equal(
    (await consent(new Request(authorizeURL(0)), cfg, randomUUID(), db)).status,
    403,
  );
  assert.equal((await rpc(db, "public.mcp.jwt")).status, 401);
  assert.equal((await rpc(db, "va_" + "x".repeat(43))).status, 401);
  const codex = await authorize(db, 0),
    claude = await authorize(db, 1);
  assert.notEqual(codex, claude);
  const call = (token: string, a: object = args) =>
    rpc(db, token, { name: "get_evidence", arguments: a });
  for (const token of [codex, claude]) {
    const hello = await rpc(
      db,
      token,
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "audit", version: "1" },
      },
      "initialize",
    );
    assert.equal(hello.result.serverInfo.name, "MonitorIA-auditoria");
    assert.equal(hello.result.protocolVersion, "2025-06-18");
    const listing = await rpc(db, token, {}, "tools/list");
    assert.deepEqual(
      listing.result.tools.map((t: any) => t.name),
      ["get_evidence", "record_transfer", "transfer_summary"],
    );
    for (const name of ["upload", "replace", "delete", "ask_monitoria"]) {
      const result = await rpc(db, token, { name, arguments: args });
      assert.ok(result.error || result.result?.isError);
    }
    const result = await call(token);
    const first = JSON.parse(result.result.content[0].text).files[0];
    assert.equal(first.file_id, file);
    assert.equal(state.ttl, 60);
    const cache = { ...args, action: "reuse", cached_sha256: fileRow.sha };
    assert.equal((await call(token, cache)).result.isError, true);
    const receipt = {
      name: "record_transfer",
      arguments: {
        audit_id: args.audit_id,
        transfer_id: first.transfer_id,
        bytes: 1024,
        sha256: fileRow.sha,
        outcome: "verified",
      },
    };
    assert.equal(
      (await rpc(db, token === codex ? claude : codex, receipt)).result.isError,
      true,
    );
    assert.equal(
      JSON.parse((await rpc(db, token, receipt)).result.content[0].text)
        .accepted,
      true,
    );
    const count = state.signed;
    assert.equal(
      JSON.parse((await call(token, cache)).result.content[0].text).files[0]
        .reused,
      true,
    );
    assert.equal(count, state.signed);
    const summary = await rpc(db, token, {
      name: "transfer_summary",
      arguments: {
        audit_id: args.audit_id,
        organization_id: org,
        site_id: site,
        camera_id: camera,
      },
    });
    assert.equal(
      JSON.parse(summary.result.content[0].text).agent,
      token === codex ? "codex" : "claude",
    );
    const next = JSON.parse((await call(token)).result.content[0].text)
      .files[0];
    assert.notEqual(first.url, next.url);
    const list = await call(token, {
      ...args,
      action: "list",
      file_id: undefined,
      event_id: event,
    });
    assert.doesNotMatch(list.result.content[0].text, /token=|object_name/);
    const n = state.signed;
    for (const a of [
      { organization_id: randomUUID() },
      { site_id: randomUUID() },
      { camera_id: randomUUID() },
      { file_id: randomUUID() },
      { action: "fiscal" },
    ])
      assert.equal((await call(token, { ...args, ...a })).result.isError, true);
    assert.equal(state.signed, n);
  }
  const altered = { ...cfg, clients: [{ ...cfg.clients[0], allow: [] }] };
  assert.equal((await rpc(db, codex, {}, "tools/list", altered)).status, 401);
  state.failLog = true;
  assert.equal((await call(codex)).result.isError, true);
  state.failLog = false;
  state.replace = true;
  assert.equal((await call(codex)).result.isError, true);
  state.replace = false;
  for (const changes of [
    { valid_until: "2001-01-01T00:00:00Z" },
    { object_name: "../other.mp4" },
    { bucket: "landing" },
  ]) {
    state.file = { ...fileRow, ...changes };
    assert.equal((await call(codex)).result.isError, true);
  }
  state.file = { ...fileRow };
  state.drop = true;
  assert.equal((await call(codex)).result.isError, true);
  state.drop = false;
  const revoke = await consent(
    submit(resource + "/authorize", { revoke: clients[0].id }),
    cfg,
    user,
    db,
  );
  assert.equal(revoke.status, 200);
  assert.equal((await call(codex)).status, 401);
  assert.match((await call(claude)).result.content[0].text, /token=/);
  state.authorized = false;
  assert.equal((await call(claude)).status, 401);
  assert.doesNotMatch(
    JSON.stringify([logs, sessions]),
    new RegExp("token=|https:|" + codex + "|" + claude),
  );
  assert.ok(logs.some((x) => x.status === "error"));
});
