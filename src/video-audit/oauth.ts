import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type Config,
  type Client,
  denied,
  headers,
  fingerprint,
  sha,
  scope,
} from "./config";

const random = () => randomBytes(32).toString("base64url");
const escape = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
const html = (body: string) =>
  new Response(
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MonitorIA · Auditoria privada</title><main><h1>Auditoria privada de vídeos</h1>' +
      body +
      "</main></html>",
    {
      headers: {
        ...headers,
        "Referrer-Policy": "same-origin",
        "Content-Type": "text/html; charset=utf-8",
      },
    },
  );
const single = (params: URLSearchParams, key: string) =>
  params.getAll(key).length === 1 ? params.get(key)! : "";
const formEncoded = (req: Request) =>
  req.headers.get("content-type")?.split(";")[0].trim() ===
  "application/x-www-form-urlencoded";
const invalid = () => denied(400, "invalid_request");
const log = async (
  db: SupabaseClient,
  user: string,
  client: string,
  action: string,
  ref: string,
) => {
  const result = await db.from("mcp_tool_audit_logs").insert({
    user_id: user,
    client_id: client,
    tool_name: "video_audit." + action,
    status: "success",
    argument_hash: sha(ref),
  });
  if (result.error) throw Error("audit_log_failed");
};

// Read labels via current owner/admin membership. Camera IDs are never inferred from a URL.
async function choices(db: SupabaseClient, c: Client, user: string) {
  const candidates = c.allow.filter((x) => x.user === user);
  if (!candidates.length) return [];
  const { data, error } = await db
    .from("organization_members")
    .select("organization_id,organizations(name)")
    .eq("user_id", user)
    .in("role", ["owner", "admin"])
    .in(
      "organization_id",
      candidates.map((x) => x.org),
    );
  if (error) throw Error("membership");
  const list = [];
  for (const { org, site, camera } of candidates) {
    const member = data?.find((x) => x.organization_id === org);
    if (!member) continue;
    const row = await db
      .from("cameras")
      .select("name,sites!inner(name,organization_id)")
      .eq("organization_id", org)
      .eq("site_id", site)
      .eq("id", camera)
      .maybeSingle();
    if (row.error) throw Error("camera");
    const unit = row.data?.sites as unknown as
      | { name: string; organization_id: string }
      | undefined;
    if (!row.data || unit?.organization_id !== org) continue;
    const company = member.organizations as unknown as { name: string };
    list.push({
      org,
      site,
      camera,
      label: [company.name, unit.name, row.data.name, camera].join(" / "),
    });
  }
  return list;
}

export async function consent(
  req: Request,
  cfg: Config,
  user: string,
  db: SupabaseClient,
) {
  const q = new URL(req.url).searchParams;
  const post = req.method === "POST";
  if (post && (req.headers.get("origin") !== cfg.origin || !formEncoded(req)))
    return denied();
  const form = post
    ? new URLSearchParams(await req.text())
    : new URLSearchParams();
  if (!q.size) {
    if (!post)
      return html(
        "<p>Encerre todas as sessões de auditoria deste usuário para o agente escolhido.</p>" +
          cfg.clients
            .map(
              (c) =>
                '<form method="post"><button name="revoke" value="' +
                c.id +
                '">Revogar ' +
                c.agent +
                " em todas as organizações</button></form>" +
                [
                  ...new Set(
                    c.allow.filter((k) => k.user === user).map((k) => k.org),
                  ),
                ]
                  .map(
                    (org) =>
                      '<form method="post"><input type="hidden" name="org" value="' +
                      org +
                      '"><button name="revoke" value="' +
                      c.id +
                      '">Revogar ' +
                      c.agent +
                      " na organização " +
                      org +
                      "</button></form>",
                  )
                  .join(""),
            )
            .join(""),
      );
    const c = cfg.clients.find((c) => c.id === single(form, "revoke"));
    if (!c) return invalid();
    const org = single(form, "org");
    if (
      form.has("org") &&
      !c.allow.some((k) => k.user === user && k.org === org)
    )
      return invalid();
    const revoke = db
      .from("video_audit_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("user_id", user)
      .eq("client_id", c.id)
      .is("revoked_at", null);
    const result = await (org ? revoke.contains("cameras", [{ org }]) : revoke);
    if (result.error) return denied(503);
    await log(db, user, c.id, "revoke", user + org);
    return html(
      "<p>Acesso revogado. Tokens de links já emitidos têm validade de até 60 segundos. Cópias locais podem persistir.</p>",
    );
  }

  const c = cfg.clients.find((c) => c.id === single(q, "client_id"));
  const state = single(q, "state"),
    challenge = single(q, "code_challenge");
  if (
    !c ||
    single(q, "redirect_uri") !== c.redirect ||
    single(q, "response_type") !== "code" ||
    single(q, "scope") !== scope ||
    single(q, "resource") !== cfg.resource ||
    single(q, "code_challenge_method") !== "S256" ||
    !/^[\w-]{43}$/.test(challenge) ||
    !state ||
    state.length > 1024
  )
    return invalid();
  const redirect = (key: string, value: string) => {
    const dest = new URL(c.redirect);
    dest.searchParams.set(key, value);
    dest.searchParams.set("state", state);
    dest.searchParams.set("iss", cfg.resource);
    return new Response(null, {
      status: 303,
      headers: { ...headers, Location: dest.toString() },
    });
  };
  if (post && single(form, "decision") === "deny")
    return redirect("error", "access_denied");
  const eligible = await choices(db, c, user);
  if (!eligible.length) return denied();
  const binding = sha(
    JSON.stringify([user, fingerprint(cfg, c), q.toString(), eligible]),
  );
  if (!post)
    return html(
      "<p>Você autoriza o agente interno <strong>" +
        c.agent +
        "</strong> da BigCorps a consultar vídeos originais e dados fiscais das câmeras selecionadas por até sete dias, com sessões de uma hora renovadas automaticamente. Você pode revogar a autorização a qualquer momento. Selecione câmeras de uma única organização por autorização. Links privados valem até 60 segundos. O agente não poderá alterar arquivos ou análises.</p>" +
        "<p>Destino OAuth <code>" +
        escape(c.redirect) +
        '</code></p><form method="post">' +
        '<input type="hidden" name="binding" value="' +
        binding +
        '">' +
        eligible
          .map(
            (x) =>
              '<p><label><input type="checkbox" name="camera" value="' +
              x.camera +
              '"> ' +
              escape(x.label) +
              "</label></p>",
          )
          .join("") +
        '<button name="decision" value="deny">Recusar</button> <button name="decision" value="approve">Autorizar auditoria de vídeo e conciliação fiscal</button></form>',
    );
  if (
    single(form, "decision") !== "approve" ||
    single(form, "binding") !== binding
  )
    return denied();
  const ids = form.getAll("camera");
  const cameras = eligible
    .filter((x) => ids.includes(x.camera))
    .map(({ org, site, camera }) => ({ org, site, camera }));
  if (
    !ids.length ||
    cameras.length !== ids.length ||
    new Set(cameras.map((x) => x.org)).size !== 1 ||
    new Set(ids).size !== ids.length
  )
    return denied();
  const code = random();
  const result = await db.from("video_audit_sessions").insert({
    client_id: c.id,
    user_id: user,
    cameras,
    registration_hash: fingerprint(cfg, c),
    challenge,
    code_hash: sha(code),
    // Only new, versioned consent. Leave one minute for clock skew.
    renewal_until: new Date(Date.now() + 7 * 86400000 - 60000).toISOString(),
  });
  if (result.error) return denied(503);
  await log(db, user, c.id, "approve", JSON.stringify(cameras));
  return redirect("code", code);
}

export async function exchange(req: Request, cfg: Config, db: SupabaseClient) {
  if (!formEncoded(req)) return invalid();
  const q = new URLSearchParams(await req.text());
  if ([...q.keys()].some((k) => q.getAll(k).length !== 1)) return invalid();
  let id = single(q, "client_id"),
    secret = single(q, "client_secret");
  const auth = req.headers.get("authorization");
  if (auth) {
    if (!auth.startsWith("Basic ") || q.has("client_secret")) return invalid();
    const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
    const index = decoded.indexOf(":");
    if (index < 1) return invalid();
    id = decodeURIComponent(decoded.slice(0, index));
    if (q.has("client_id") && single(q, "client_id") !== id) return invalid();
    secret = decodeURIComponent(decoded.slice(index + 1));
  }
  const c = cfg.clients.find((c) => c.id === id);
  if (
    !c ||
    secret.length < 32 ||
    !timingSafeEqual(
      Buffer.from(sha(secret), "hex"),
      Buffer.from(c.secret_sha256, "hex"),
    )
  )
    return denied(401, "invalid_client");
  async function activeAccount(user: string) {
    const { data, error } = await db.auth.admin.getUserById(user);
    return (
      !error &&
      data?.user?.id === user &&
      !data.user.is_anonymous &&
      (!data.user.banned_until ||
        Date.parse(data.user.banned_until) <= Date.now())
    );
  }
  const token = "va_" + random();
  const refresh = "vr_" + random();
  function issued(expires: string) {
    const expires_in = Math.floor((Date.parse(expires) - Date.now()) / 1000);
    if (!Number.isFinite(expires_in) || expires_in <= 0)
      return denied(400, "invalid_grant");
    return Response.json(
      {
        access_token: token,
        refresh_token: refresh,
        token_type: "Bearer",
        scope,
        expires_in,
      },
      { headers },
    );
  }
  if (single(q, "grant_type") === "refresh_token") {
    const current = single(q, "refresh_token");
    // An omitted refresh resource inherits the exact original audience via
    // the grant fingerprint. The initial request and exchange always require it.
    if (
      !/^vr_[A-Za-z0-9_-]{43}$/.test(current) ||
      (q.has("scope") && single(q, "scope") !== scope) ||
      (q.has("resource") && single(q, "resource") !== cfg.resource) ||
      q.has("code") ||
      q.has("redirect_uri") ||
      q.has("audience")
    )
      return invalid();
    const rotated = await db.rpc("video_audit_rotate_v1", {
      p_client: c.id,
      p_registration: fingerprint(cfg, c),
      p_old: sha(current),
      p_new: sha(refresh),
      p_token: sha(token),
    });
    const row = rotated.data?.[0];
    if (rotated.error || !row) return denied(400, "invalid_grant");
    await log(
      db,
      row.user_id,
      c.id,
      row.replayed ? "refresh_replay" : "refresh",
      row.id,
    );
    if (row.replayed || !(await activeAccount(row.user_id)))
      return denied(400, "invalid_grant");
    return issued(row.expires_at);
  }
  const verifier = single(q, "code_verifier"),
    code = single(q, "code");
  if (
    (q.has("scope") && single(q, "scope") !== scope) ||
    single(q, "grant_type") !== "authorization_code" ||
    single(q, "redirect_uri") !== c.redirect ||
    single(q, "resource") !== cfg.resource ||
    !/^[\w-]{43}$/.test(code) ||
    !/^[\w.~\-]{43,128}$/.test(verifier)
  )
    return invalid();
  // Conditional UPDATE consumes the code once, even with concurrent exchanges.
  const result = await db
    .from("video_audit_sessions")
    .update({
      code_hash: null,
      token_hash: sha(token),
      refresh_hash: sha(refresh),
    })
    .eq("registration_hash", fingerprint(cfg, c))
    .eq("client_id", c.id)
    .eq("code_hash", sha(code))
    .eq("challenge", createHash("sha256").update(verifier).digest("base64url"))
    .gt("renewal_until", new Date().toISOString())
    .gt("code_until", new Date().toISOString())
    .is("revoked_at", null)
    .select("user_id,id,expires_at")
    .maybeSingle();
  if (result.error || !result.data) return denied(400, "invalid_grant");
  await log(db, result.data.user_id, c.id, "exchange", result.data.id);
  if (!(await activeAccount(result.data.user_id)))
    return denied(400, "invalid_grant");
  return issued(result.data.expires_at);
}
