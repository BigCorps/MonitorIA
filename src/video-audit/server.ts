import { seal } from "./delivery";
import { randomUUID } from "node:crypto";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import * as z from "zod-v4";
import { type Config, denied, fingerprint, headers, sha } from "./config";
import { getAuthorizedPdvBranches } from "../pdv-legal/authorized-terminals";

const uuid = z.string().uuid();
const identifier = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);
const schema = z.object({
  organization_id: uuid,
  site_id: uuid,
  camera_id: uuid,
  kind: z.enum(["event", "sale"]),
  action: z.enum(["list", "sign", "fiscal", "reuse", "visual"]),
  audit_id: uuid.optional(),
  resume_from: z.number().int().safe().nonnegative().optional(),
  reconcile: z.boolean().optional(),
  visual: z
    .object({
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
      observation: z.string().trim().min(24).max(8000),
      checkpoints_ms: z.array(z.number().int().safe().nonnegative()).min(1),
    })
    .strict()
    .optional(),
  cached_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  file_id: uuid.optional(),
  event_id: uuid.optional(),
  branch_code: identifier.optional(),
  terminal_id: identifier.optional(),
  sale_id: identifier.optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  after: uuid.optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
type Args = z.infer<typeof schema>;
type Access = {
  user_id: string;
  client_id: string;
  registration_hash: string;
  organization_id: string;
  site_id: string;
  camera_id: string;
  valid_until: string;
};
type FileRow = {
  file_id: string;
  object_version: string;
  bucket: string;
  object_name: string;
  sha: string;
  bytes: number;
  valid_until: string;
  starts_at: string;
  ends_at: string;
  event_id: string | null;
  branch_code: string;
  terminal_id: string;
  sale_id: string;
  part_index: number;
  part_count: number;
  zone_id: string;
  analysis_zone_id: string | null;
  provider: string | null;
  fiscal: unknown;
};

function matches(
  s: Access,
  a: Pick<Args, "organization_id" | "site_id" | "camera_id">,
) {
  return (
    s.organization_id === a.organization_id &&
    s.site_id === a.site_id &&
    s.camera_id === a.camera_id
  );
}
function valid(a: Args) {
  if (
    (a.action === "visual") !== !!a.visual ||
    (a.resume_from !== undefined && a.action !== "sign") ||
    (a.reconcile !== undefined && a.action !== "reuse") ||
    a.visual?.checkpoints_ms.some((v, i, ms) => i > 0 && ms[i - 1] >= v)
  )
    return false;
  if (a.action !== "list" && !a.audit_id) return false;
  if ((a.action === "reuse") !== !!a.cached_sha256) return false;
  const sale = [a.branch_code, a.terminal_id, a.sale_id].filter(Boolean).length;
  if (a.kind === "event" ? sale || a.action === "fiscal" : !!a.event_id)
    return false;
  if (a.action !== "list")
    return (
      !!a.file_id &&
      !sale &&
      !a.event_id &&
      !a.after &&
      !a.limit &&
      !a.from &&
      !a.to
    );
  if (a.file_id || (sale !== 0 && sale !== 3)) return false;
  if (a.event_id || sale) return !a.from && !a.to;
  if (!a.from || !a.to) return false;
  const ms = Date.parse(a.to) - Date.parse(a.from);
  return ms > 0 && ms <= 31 * 86400000;
}

async function scope(db: SupabaseClient, cfg: Config, digest: string) {
  const { data, error } = await db.rpc("video_audit_scope_v1", {
    p_digest: digest,
  });
  if (error) throw Error("unavailable");
  return (data as Access[]).filter((s) => {
    const client = cfg.clients.find((c) => c.id === s.client_id);
    return (
      client &&
      fingerprint(cfg, client) === s.registration_hash &&
      Date.parse(s.valid_until) > Date.now() &&
      client.allow.some(
        (k) =>
          k.user === s.user_id &&
          k.org === s.organization_id &&
          k.site === s.site_id &&
          k.camera === s.camera_id,
      )
    );
  });
}

async function fetchFiles(
  db: SupabaseClient,
  digest: string,
  a: Args,
  agent: string,
) {
  const pilot = process.env.PDV_LEGAL_PILOT_ORGANIZATION_ID;
  const enabled = process.env.PDV_SALE_CLIPS_ENABLED === "true";
  const { data, error } = await db.rpc("video_audit_files_v2", {
    p_audit: a.audit_id ?? null,
    p_agent: agent,
    p_note: a.visual ? sha(JSON.stringify(a.visual)) : null,
    p_sha: a.visual?.sha256 ?? null,
    p_local:
      enabled && process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED === "true",
    p_official: enabled && process.env.PDV_LEGAL_MONITORING_ENABLED === "true",
    p_legacy:
      !pilot || pilot === a.organization_id
        ? getAuthorizedPdvBranches(
            process.env.PDV_LEGAL_VERIFIED_TERMINALS_JSON,
            a.organization_id,
          )
        : [],
    p_digest: digest,
    p_org: a.organization_id,
    p_site: a.site_id,
    p_camera: a.camera_id,
    p_kind: a.kind,
    p_from: a.from ?? null,
    p_to: a.to ?? null,
    p_after: a.after ?? null,
    p_limit: a.action === "list" ? (a.limit ?? 30) + 1 : 2,
    p_file: a.file_id ?? null,
    p_event: a.event_id ?? null,
    p_branch: a.branch_code ?? null,
    p_terminal: a.terminal_id ?? null,
    p_sale: a.sale_id ?? null,
    p_fiscal: a.action === "fiscal",
  });
  if (error || !Array.isArray(data)) throw Error("unavailable");
  return data as FileRow[];
}
function allowed(a: Args, file: FileRow) {
  const base = a.organization_id + "/" + a.camera_id + "/";
  if (
    !uuid.safeParse(file.file_id).success ||
    !/^[a-f0-9]{64}$/.test(file.sha) ||
    !Number.isSafeInteger(file.bytes) ||
    file.bytes <= 0 ||
    !(Date.parse(file.valid_until) > Date.now())
  )
    return false;
  if (a.kind === "event")
    return (
      file.bucket === "event-clips" &&
      uuid.safeParse(file.event_id).success &&
      file.object_name ===
        base +
          new Date(file.starts_at)
            .toISOString()
            .slice(0, 10)
            .replaceAll("-", "/") +
          "/" +
          file.event_id +
          "/clip.mp4"
    );
  if (
    file.bucket !== "pdv-sale-clips" ||
    file.object_name !== base + file.file_id + ".mp4" ||
    process.env.PDV_SALE_CLIPS_ENABLED !== "true"
  )
    return false;
  if (file.provider === "syndata")
    return process.env.MONITORIA_AGENT_PDV_PILOT_ENABLED === "true";
  return (
    file.provider === "pdv_legal" &&
    process.env.PDV_LEGAL_MONITORING_ENABLED === "true"
  );
}
function describe(f: FileRow) {
  return {
    file_id: f.file_id,
    sha256: f.sha,
    bytes: f.bytes,
    valid_until: f.valid_until,
    starts_at: f.starts_at,
    ends_at: f.ends_at,
    event_id: f.event_id,
    branch_code: f.branch_code,
    terminal_id: f.terminal_id,
    sale_id: f.sale_id,
    part_index: f.part_index,
    part_count: f.part_count,
    zone_id: f.zone_id,
    analysis_zone_id: f.analysis_zone_id,
    provider: f.provider,
  };
}

async function read(db: SupabaseClient, cfg: Config, digest: string, a: Args) {
  const grant = (await scope(db, cfg, digest)).find((s) => matches(s, a));
  if (!valid(a) || !grant) throw Error("denied");
  const agent = cfg.clients.find((c) => c.id === grant.client_id)!.agent;
  const files = await fetchFiles(db, digest, a, agent);
  if (a.action === "list") {
    const limit = a.limit ?? 30;
    const page = files.slice(0, limit);
    return {
      files: page.filter((f) => allowed(a, f)).map(describe),
      next_after: files.length > limit ? page.at(-1)!.file_id : null,
    };
  }
  const f = files[0];
  if (files.length !== 1 || f.file_id !== a.file_id || !allowed(a, f))
    throw Error("denied");
  if (a.action === "visual") {
    if (a.visual?.sha256 !== f.sha) throw Error("denied");
    return { files: [{ file_id: f.file_id, visual_recorded: true }] };
  }
  if (a.action === "fiscal") {
    if (!f.fiscal) throw Error("denied");
    return { files: [{ ...describe(f), fiscal: f.fiscal }] };
  }
  const rate = process.env.VIDEO_AUDIT_EGRESS_USD_PER_GB;
  const key = {
    audit_id: a.audit_id!,
    agent,
    user_id: grant.user_id,
    client_id: grant.client_id,
    organization_id: a.organization_id,
    site_id: a.site_id,
    camera_id: a.camera_id,
    sha256: f.sha,
  };
  const transfer = {
    ...key,
    id: randomUUID(),
    file_id: f.file_id,
    bucket: f.bucket,
    expected_bytes: f.bytes,
    object_version: f.object_version,
    resume_from: a.resume_from ?? 0,
    usd_per_gb: rate && /^\d{1,4}(\.\d{1,12})?$/.test(rate) ? rate : null,
  };
  if (a.action === "reuse") {
    if (a.cached_sha256 !== f.sha) throw Error("cache");
    const prior = await db
      .from("video_audit_transfers")
      .select("id")
      .match(key)
      .eq("outcome", "verified")
      .eq("expected_bytes", f.bytes)
      .limit(1);
    if (prior.error) throw Error("cache");
    // Recover an orphan left by the pre-journal client. Its original GET
    // remains unmeasured. Never count the local file as fresh traffic.
    if (!prior.data?.length) {
      if (!a.reconcile) throw Error("cache");
      const issued = await db
        .from("video_audit_transfers")
        .select("id")
        .match({
          ...key,
          file_id: f.file_id,
          bucket: f.bucket,
          expected_bytes: f.bytes,
          outcome: "issued",
        })
        .is("object_version", null)
        .limit(1);
      if (issued.error || !issued.data?.length) throw Error("cache");
    }
    const reused = await db.from("video_audit_transfers").insert({
      ...transfer,
      outcome: "reused",
      acknowledged_at: new Date().toISOString(),
      reported_bytes: 0,
    });
    if (reused.error) throw Error("unavailable");
    return { files: [{ ...describe(f), reused: true }] };
  }
  if (transfer.resume_from >= f.bytes) throw Error("invalid_range");
  if (transfer.resume_from > 0) {
    const prefix = await db
      .from("video_audit_transfers")
      .select("id")
      .match({
        ...key,
        expected_bytes: f.bytes,
        outcome: "failed",
        prefix_end: transfer.resume_from,
      })
      .limit(1);
    if (prefix.error || !prefix.data?.length) throw Error("invalid_prefix");
  }
  const ttl = Math.min(
    60,
    Math.floor((Date.parse(f.valid_until) - Date.now()) / 1000) - 5,
  );
  if (ttl < 1) throw Error("expired");
  const signed = await db.storage
    .from(f.bucket)
    .createSignedUrl(f.object_name, ttl);
  if (signed.error || !signed.data?.signedUrl) throw Error("unavailable");
  const url = new URL(signed.data.signedUrl);
  if (
    url.protocol !== "https:" ||
    url.origin !== new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin ||
    url.username ||
    url.password ||
    url.pathname !==
      "/storage/v1/object/sign/" + f.bucket + "/" + f.object_name ||
    !url.searchParams.get("token")
  )
    throw Error("invalid_url");
  // Withhold the URL on revocation, deletion, changed binding or object replacement during signing.
  const fresh = await fetchFiles(db, digest, a, agent);
  if (
    fresh.length !== 1 ||
    !f.object_version ||
    fresh[0].object_version !== f.object_version ||
    !allowed(a, fresh[0]) ||
    JSON.stringify(describe(fresh[0])) !== JSON.stringify(describe(f))
  )
    throw Error("denied");
  const recorded = await db.from("video_audit_transfers").insert(transfer);
  if (recorded.error) throw Error("unavailable");
  return {
    files: [
      {
        ...describe(f),
        transfer_id: transfer.id,
        audit_id: transfer.audit_id,
        usd_per_gb: transfer.usd_per_gb,
        delivery: seal(
          cfg.clients.find((c) => c.id === grant.client_id)!.delivery_spki,
          {
            url: url.href,
            transfer_id: transfer.id,
            audit_id: transfer.audit_id,
            file_id: f.file_id,
          },
        ),
        url_expires_in_seconds: ttl,
      },
    ],
  };
}

export async function serve(req: Request, cfg: Config, db: SupabaseClient) {
  const unauthorized = () =>
    new Response(null, {
      status: 401,
      headers: {
        ...headers,
        "WWW-Authenticate":
          'Bearer resource_metadata="' +
          cfg.origin +
          '/.well-known/oauth-protected-resource/mcp/auditoria"',
      },
    });
  const token = /^Bearer (va_[A-Za-z0-9_-]{43})$/i.exec(
    req.headers.get("authorization") ?? "",
  )?.[1];
  if (!token) return unauthorized();
  const digest = sha(token);
  const grants = await scope(db, cfg, digest);
  if (!grants.length) return unauthorized();
  if (req.method !== "POST") return denied(405);
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({
        name: "MonitorIA-auditoria",
        version: "1.0.0",
      });
      server.registerTool(
        "get_evidence",
        {
          description:
            "Somente vídeos. list usa from/to ISO ou event_id ou branch_code + terminal_id + sale_id. Continue com after=next_after até null. Para ângulos complementares repita o intervalo por câmera autorizada. sign é exclusivo do cliente local de transferência privada e exige audit_id e file_id. Baixe direto do Storage e confirme via record_transfer. Para SHA-256 já verificado na mesma execução use reuse com audit_id, file_id e cached_sha256. visual exige audit_id, file_id e visual com sha256, observation e checkpoints_ms cronológicos após o recibo. fiscal exige audit_id e file_id e só libera a venda após o registro visual de todas as partes.",
          inputSchema: schema.shape,
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
        async (args) => {
          const grant = grants.find((g) => matches(g, args));
          const start = Date.now();
          // Ordinary conversational connectors never receive a signed URL.
          // The marker selects transport only. It is NOT an authorization factor.
          const delivery =
            args.action !== "sign" ||
            (req.headers.get("X-MonitorIA-Delivery") === "direct-storage-v1" &&
              process.env.VIDEO_AUDIT_STORAGE_EXPIRY_VERIFIED === "true");
          const response =
            grant && delivery
              ? await read(db, cfg, digest, args).catch(() => null)
              : null;
          const failure = {
            isError: true,
            content: [
              {
                type: "text" as const,
                text: "Evidência indisponível ou sem autorização.",
              },
            ],
          };
          try {
            const logged = await db.from("mcp_tool_audit_logs").insert({
              user_id: grants[0].user_id,
              client_id: grants[0].client_id,
              organization_id: grant?.organization_id ?? null,
              tool_name: "video_audit.get_evidence." + args.action,
              status: response ? "success" : "error",
              duration_ms: Math.max(0, Date.now() - start),
              result_count: response?.files.length ?? 0,
              argument_hash: sha(JSON.stringify(args)),
              error_code: response ? null : "unavailable",
            });
            if (logged.error || !response) return failure;
            return {
              content: [
                { type: "text" as const, text: JSON.stringify(response) },
              ],
            };
          } catch {
            return failure;
          }
        },
      );
      server.registerTool(
        "record_transfer",
        {
          description:
            "Confirme o download direto do Storage. Envie bytes medidos e SHA-256 verificado ou informe falha. Repita o mesmo recibo se necessário.",
          inputSchema: {
            audit_id: uuid,
            transfer_id: uuid,
            outcome: z.enum(["verified", "failed"]),
            bytes: z.number().int().nonnegative().safe().nullable(),
            sha256: z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .optional(),
          },
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
        },
        async (a) => {
          try {
            const agent = cfg.clients.find(
              (c) => c.id === grants[0].client_id,
            )!.agent;
            const { data, error } = await db.rpc("video_audit_ack_v1", {
              p_digest: digest,
              p_id: a.transfer_id,
              p_audit: a.audit_id,
              p_agent: agent,
              p_outcome: a.outcome,
              p_bytes: a.bytes,
              p_sha: a.sha256 ?? null,
            });
            if (!error && data === true)
              return {
                content: [{ type: "text" as const, text: '{"accepted":true}' }],
              };
          } catch {
            /* No provider diagnostics in the transcript. */
          }
          return {
            isError: true,
            content: [{ type: "text" as const, text: "Recibo indisponível." }],
          };
        },
      );
      server.registerTool(
        "transfer_summary",
        {
          description:
            "Resumo de transferências desta auditoria, por agente e câmera. Valores informados pelo cliente. Exclui consumo de IA.",
          inputSchema: {
            audit_id: uuid,
            organization_id: uuid,
            site_id: uuid,
            camera_id: uuid,
          },
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            openWorldHint: false,
          },
        },
        async (a) => {
          const grant = grants.find((g) => matches(g, a));
          if (grant)
            try {
              const agent = cfg.clients.find(
                (c) => c.id === grant.client_id,
              )!.agent;
              const { data, error } = await db.rpc("video_audit_usage_v1", {
                p_digest: digest,
                p_audit: a.audit_id,
                p_agent: agent,
                p_org: a.organization_id,
                p_site: a.site_id,
                p_camera: a.camera_id,
              });
              if (!error && data) {
                const logged = await db.from("mcp_tool_audit_logs").insert({
                  user_id: grant.user_id,
                  client_id: grant.client_id,
                  organization_id: grant.organization_id,
                  tool_name: "video_audit.transfer_summary",
                  status: "success",
                  result_count: 1,
                  argument_hash: sha(JSON.stringify(a)),
                });
                if (!logged.error)
                  return {
                    content: [
                      { type: "text" as const, text: JSON.stringify(data) },
                    ],
                  };
              }
            } catch {
              /* fail closed */
            }
          return {
            isError: true,
            content: [{ type: "text" as const, text: "Resumo indisponível." }],
          };
        },
      );
      return server;
    },
    { legacy: "stateless" },
  );
  const response = await handler.fetch(req);
  const out = new Headers(response.headers);
  for (const [k, v] of Object.entries(headers)) out.set(k, v);
  return new Response(response.body, { headers: out, status: response.status });
}
