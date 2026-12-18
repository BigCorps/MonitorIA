import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID, generateKeyPairSync } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { config, discovery, discoveryOnlyChallenge, sha, scope } from "../src/video-audit/config";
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
const second = {
  user: randomUUID(),
  org: randomUUID(),
  site: randomUUID(),
  camera: randomUUID(),
};
const primary = { user, org, site, camera };
const keys = ["codex", "claude"].map(() =>
  generateKeyPairSync("rsa", { modulusLength: 3072 }),
);
const clients = ["codex", "claude"].map((agent, i) => ({
  agent,
  id: "audit-" + agent + "-private",
  delivery_spki: keys[i].publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64"),
  secret_sha256: sha(agent.repeat(12)),
  redirect: "https://" + agent + ".example/oauth",
  allow: [primary, second],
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
function fixture({ user, org, site, camera } = primary) {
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
    auth: {
      admin: {
        getUserById: async (id: string) => ({ data: { user: { id } } }),
      },
    },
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
        contains(k: string, v: { org: string }[]) {
          filters.push((s) =>
            s[k].some((x: { org: string }) => x.org === v[0].org),
          );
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
      if (name === "video_audit_rotate_v1") {
        const g = sessions.find(
          (x) =>
            !x.revoked_at &&
            x.registration_hash === p.p_registration &&
            x.client_id === p.p_client &&
            x.refresh_hash === p.p_old,
        );
        if (!g) return { data: [] };
        g.refresh_hash = p.p_new;
        g.token_hash = p.p_token;
        return {
          data: [
            {
              user_id: g.user_id,
              id: g.id,
              expires_at: g.expires_at,
              replayed: false,
            },
          ],
        };
      }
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
      assert.equal(name, "video_audit_files_v2");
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
async function authorize(
  db: SupabaseClient,
  i: number,
  { user, camera } = primary,
) {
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
  direct = true,
) {
  const req = new Request(resource, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      ...(direct ? { "X-MonitorIA-Delivery": "direct-storage-v1" } : {}),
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
  process.env.VIDEO_AUDIT_STORAGE_EXPIRY_VERIFIED = "false";
  const sign = { name: "get_evidence", arguments: args };
  assert.equal((await rpc(db, codex, sign)).result.isError, true);
  process.env.VIDEO_AUDIT_STORAGE_EXPIRY_VERIFIED = "true";
  assert.equal(
    (await rpc(db, codex, sign, "tools/call", cfg, false)).result.isError,
    true,
  );
  assert.equal(state.signed, 0);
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
    assert.equal(
      (await call(token, { ...cache, reconcile: true })).result.isError,
      true,
    );
    assert.equal(
      (await call(token, { ...args, resume_from: 123 })).result.isError,
      true,
    );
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
    const count: number = state.signed;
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
    assert.notEqual(first.delivery, next.delivery);
    assert.equal(first.url, undefined);
    assert.doesNotMatch(result.result.content[0].text, /token=|https:/);
    assert.equal(first.delivery.split(".").length, 5);
    const list = await call(token, {
      ...args,
      action: "list",
      file_id: undefined,
      event_id: event,
    });
    assert.doesNotMatch(list.result.content[0].text, /token=|object_name/);
    const n: number = state.signed;
    for (const a of [
      { organization_id: randomUUID() },
      { site_id: randomUUID() },
      { camera_id: randomUUID() },
      { file_id: randomUUID() },
      { action: "fiscal" },
      { action: "visual" },
      {
        action: "visual",
        visual: {
          sha256: fileRow.sha,
          observation: "too short",
          checkpoints_ms: [1],
        },
      },
      { action: "fiscal", kind: "sale", audit_id: undefined },
      { resume_from: 1024 },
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
    submit(resource + "/authorize", { revoke: clients[0].id, org }),
    cfg,
    user,
    db,
  );
  assert.equal(revoke.status, 200);
  assert.equal((await call(codex)).status, 401);
  assert.match((await call(claude)).result.content[0].text, /delivery/);
  state.authorized = false;
  assert.equal((await call(claude)).status, 401);
  assert.doesNotMatch(
    JSON.stringify([logs, sessions]),
    new RegExp("token=|https:|" + codex + "|" + claude),
  );
  assert.ok(logs.some((x) => x.status === "error"));
});

test("Quatro consentimentos privados independentes e renovação pelo mesmo responsável", async () => {
  const tokens = new Set<string>();
  for (const who of [primary, second]) {
    const { db, sessions } = fixture(who);
    const other = who === primary ? second : primary;
    for (const i of [0, 1]) {
      assert.equal(
        (await consent(new Request(authorizeURL(i)), cfg, other.user, db))
          .status,
        403,
      );
      const token = await authorize(db, i, who);
      tokens.add(token);
      assert.equal(sessions.at(-1).user_id, who.user);
      assert.deepEqual(sessions.at(-1).cameras, [
        { org: who.org, site: who.site, camera: who.camera },
      ]);
      const denial = await rpc(db, token, {
        name: "get_evidence",
        arguments: {
          ...args,
          organization_id: other.org,
          site_id: other.site,
          camera_id: other.camera,
        },
      });
      assert.equal(denial.result.isError, true);
      assert.ok((await rpc(db, token, {}, "tools/list")).result);
    }
  }
  assert.equal(tokens.size, 4);
  const { db, sessions } = fixture();
  const token = await authorize(db, 0);
  const result = await rpc(db, token, {
    name: "get_evidence",
    arguments: args,
  });
  const transfer_id = JSON.parse(result.result.content[0].text).files[0]
    .transfer_id;
  sessions[0].expires_at = "2000-01-01T00:00:00Z";
  const ack = {
    name: "record_transfer",
    arguments: {
      audit_id: args.audit_id,
      transfer_id,
      outcome: "verified",
      bytes: fileRow.bytes,
      sha256: fileRow.sha,
    },
  };
  assert.equal((await rpc(db, token, ack)).status, 401);
  const renewed = await authorize(db, 0);
  assert.equal(
    JSON.parse((await rpc(db, renewed, ack)).result.content[0].text).accepted,
    true,
  );
});

test("Callbacks privados, audiência estrita, Basic/Post, rotação e rejeição de outro recurso", async () => {
  const redirects = [
    "http://127.0.0.1:47531/callback",
    "https://claude.ai/api/mcp/auth_callback",
  ];
  const registered = clients.map((c, i) => ({ ...c, redirect: redirects[i] }));
  const local = config(new Request(resource), {
    ...env,
    VIDEO_AUDIT_CLIENTS_JSON: JSON.stringify(registered),
  })!;
  assert.ok(local);
  for (const bad of [
    "http://0.0.0.0:47531/callback",
    "http://localhost:47531/callback",
    "http://127.0.0.1:47531/other",
  ]) {
    assert.equal(
      config(new Request(resource), {
        ...env,
        VIDEO_AUDIT_CLIENTS_JSON: JSON.stringify([
          { ...registered[0], redirect: bad },
        ]),
      }),
      null,
    );
  }
  for (const i of [0, 1]) {
    const { db, sessions, logs } = fixture();
    const c = registered[i];
    const url = new URL(authorizeURL(i));
    url.searchParams.set("redirect_uri", c.redirect);
    for (const [k, v] of [
      ["redirect_uri", c.redirect + "/"],
      ["resource", origin + "/mcp"],
      ["resource", ""],
    ]) {
      const bad = new URL(url);
      if (v) bad.searchParams.set(k, v);
      else bad.searchParams.delete(k);
      assert.equal(
        (await consent(new Request(bad), local, user, db)).status,
        400,
      );
    }
    const body = await (
      await consent(new Request(url), local, user, db)
    ).text();
    const binding = body.match(/name="binding" value="([a-f0-9]+)"/)![1];
    const approved = await consent(
      submit(url.href, { decision: "approve", binding, camera }),
      local,
      user,
      db,
    );
    const dest = new URL(approved.headers.get("location")!);
    assert.equal(dest.origin + dest.pathname, c.redirect);
    assert.equal(dest.searchParams.get("iss"), resource);
    const form = {
      code: dest.searchParams.get("code")!,
      code_verifier: verifier,
      grant_type: "authorization_code",
      redirect_uri: c.redirect,
      resource,
    };
    function redeem(fields: Record<string, string>) {
      const req = submit(resource + "/token", {
        ...fields,
        client_id: c.id,
        ...(i ? {} : { client_secret: c.agent.repeat(12) }),
      });
      if (i)
        req.headers.set(
          "authorization",
          "Basic " +
            Buffer.from(c.id + ":" + c.agent.repeat(12)).toString("base64"),
        );
      return exchange(req, local, db);
    }
    assert.equal(
      (await redeem({ ...form, resource: origin + "/mcp" })).status,
      400,
    );
    assert.equal((await redeem({ ...form, resource: "" })).status, 400);
    const tokens = await (await redeem(form)).json();
    assert.match(tokens.refresh_token, /^vr_/);
    const refresh = {
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
    };
    assert.equal(
      (await redeem({ ...refresh, resource: origin + "/mcp" })).status,
      400,
    );
    assert.equal((await redeem({ ...refresh, scope: "other" })).status, 400);
    const rotated = await (await redeem({ ...refresh, resource })).json();
    assert.match(rotated.refresh_token, /^vr_/);
    assert.notEqual(rotated.refresh_token, tokens.refresh_token);
    assert.notEqual(rotated.access_token, tokens.access_token);
    assert.equal(
      (await rpc(db, tokens.access_token, {}, "tools/list", local)).status,
      401,
    );
    assert.ok(
      (await rpc(db, rotated.access_token, {}, "tools/list", local)).result,
    );
    assert.equal(
      (await rpc(db, rotated.refresh_token, {}, "tools/list", local)).status,
      401,
    );
    for (const secret of [
      tokens.access_token,
      tokens.refresh_token,
      rotated.refresh_token,
      rotated.access_token,
    ])
      assert.equal(JSON.stringify([sessions, logs]).includes(secret), false);
  }
});

test("Homologação discovery-only revela somente metadados privados e bloqueia configuração OAuth", async () => {
  const preflight = { VIDEO_AUDIT_ORIGIN: origin, VIDEO_AUDIT_DISCOVERY_ONLY: "true" };
  const req = new Request(resource);
  assert.equal(config(req, preflight), null);
  const challenge = discoveryOnlyChallenge(req, preflight)!;
  assert.equal(challenge.status, 401);
  assert.equal(challenge.headers.get("WWW-Authenticate"),
    'Bearer resource_metadata="' + origin + '/.well-known/oauth-protected-resource/mcp/auditoria"');
  assert.equal(challenge.headers.get("Cache-Control"), "private, no-store");
  const protectedResource = await discovery(req, false, preflight).json();
  assert.deepEqual(protectedResource.authorization_servers, [resource]);
  assert.equal(protectedResource.resource, resource);
  assert.deepEqual(protectedResource.scopes_supported, [scope]);
  const issuer = await discovery(req, true, preflight).json();
  assert.equal(issuer.issuer, resource);
  assert.equal(issuer.authorization_endpoint, resource + "/authorize");
  assert.equal(issuer.token_endpoint, resource + "/token");
  assert.deepEqual(issuer.code_challenge_methods_supported, ["S256"]);
  assert.ok(!("registration_endpoint" in issuer));
  for (const bad of [
    { ...preflight, VIDEO_AUDIT_DISCOVERY_ONLY: "false" },
    { ...preflight, VIDEO_AUDIT_ORIGIN: origin + "/" },
    { ...preflight, VIDEO_AUDIT_ENABLED: "true" },
    { ...preflight, VIDEO_AUDIT_ENABLED: "TRUE" },
  ]) {
    assert.equal(discoveryOnlyChallenge(req, bad), null);
    assert.equal(discovery(req, true, bad).status, 404);
  }
  for (const badReq of [
    new Request("https://unrelated.example/mcp/auditoria"),
    new Request(resource, { headers: { Origin: "https://unrelated.example" } }),
  ]) {
    assert.equal(discoveryOnlyChallenge(badReq, preflight), null);
    assert.equal(discovery(badReq, false, preflight).status, 404);
  }
  assert.equal(config(req, {...preflight, VIDEO_AUDIT_ENABLED:"false", VIDEO_AUDIT_CLIENTS_JSON: JSON.stringify(clients)}), null);
  assert.equal(discoveryOnlyChallenge(req,{...preflight,...env}),null);
  assert.ok(config(req,{...preflight,...env}));
});
