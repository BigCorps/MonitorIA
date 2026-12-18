import { validKey } from "./delivery";
import { createHash } from "node:crypto";
import { z } from "zod";

export const scope = "video_audit.read";
export const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "Content-Security-Policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
};
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const denied = (status = 403, error = "access_denied") =>
  Response.json({ error }, { status, headers });
const id = z.string().uuid();
const grant = z.object({ user: id, org: id, site: id, camera: id }).strict();
const registration = z
  .object({
    agent: z.enum(["codex", "claude"]),
    id: z.string().regex(/^audit-[a-zA-Z0-9_-]{12,80}$/),
    redirect: z
      .string()
      .url()
      .refine((s) => {
        const url = new URL(s);
        return (
          (url.protocol === "https:" ||
            /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/callback$/.test(s)) &&
          !url.username &&
          !url.password &&
          !url.hash &&
          !url.search &&
          url.href === s
        );
      }),
    delivery_spki: z.string().max(4096).refine(validKey),
    secret_sha256: z.string().regex(/^[a-f0-9]{64}$/),
    allow: z.array(grant).min(1),
  })
  .strict();
export type Client = z.infer<typeof registration>;
export type Config = { origin: string; resource: string; clients: Client[] };
export const fingerprint = (cfg: Config, c: Client) =>
  sha(JSON.stringify([cfg.resource, scope, "rotating-7d-v1", c]));

type AuditEnv = Readonly<Record<string, string | undefined>>;
function exactOrigin(request: Request, env: AuditEnv): string | null {
  try {
    const origin = env.VIDEO_AUDIT_ORIGIN;
    if (!origin || new URL(origin).origin !== origin ||
        !origin.startsWith("https://") || new URL(request.url).origin !== origin ||
        (request.headers.has("origin") && request.headers.get("origin") !== origin))
      return null;
    return origin;
  } catch {
    return null;
  }
}

// Discovery-only homologation is deliberately separate from authorization.
// No client registration, credentials, database or consent is needed or accessed.
function discoveryOnlyOrigin(request: Request, env: AuditEnv): string | null {
  if (env.VIDEO_AUDIT_DISCOVERY_ONLY !== "true" ||
      (env.VIDEO_AUDIT_ENABLED !== undefined && env.VIDEO_AUDIT_ENABLED !== "false"))
    return null;
  return exactOrigin(request, env);
}

export function discoveryOnlyChallenge(
  request: Request, env: AuditEnv = process.env,
): Response | null {
  const origin = discoveryOnlyOrigin(request, env);
  if (!origin) return null;
  return new Response(null, {
    status: 401,
    headers: {
      ...headers,
      "WWW-Authenticate": 'Bearer resource_metadata="' +
        origin + '/.well-known/oauth-protected-resource/mcp/auditoria"',
    },
  });
}

export function config(
  request: Request,
  env: AuditEnv = process.env,
): Config | null {
  try {
    const origin = exactOrigin(request, env);
    if (env.VIDEO_AUDIT_ENABLED !== "true" || !origin) return null;
    const clients = z
      .array(registration)
      .min(1)
      .max(2)
      .parse(JSON.parse(env.VIDEO_AUDIT_CLIENTS_JSON ?? ""));
    if (
      clients.some((c) => c.redirect.startsWith("http:") && c.agent !== "codex")
    )
      return null;
    for (const key of [
      "id",
      "agent",
      "secret_sha256",
      "delivery_spki",
    ] as const)
      if (new Set(clients.map((c) => c[key])).size !== clients.length)
        return null;
    return { origin, resource: origin + "/mcp/auditoria", clients };
  } catch {
    return null;
  }
}

export function discovery(
  request: Request, issuer: boolean, env: AuditEnv = process.env,
) {
  const cfg = config(request, env);
  const origin = cfg?.origin ?? discoveryOnlyOrigin(request, env);
  if (!origin) return denied(404);
  const resource = origin + "/mcp/auditoria";
  const metadata = issuer
    ? {
        issuer: resource,
        authorization_endpoint: resource + "/authorize",
        token_endpoint: resource + "/token",
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        authorization_response_iss_parameter_supported: true,
        token_endpoint_auth_methods_supported: [
          "client_secret_basic",
          "client_secret_post",
        ],
        code_challenge_methods_supported: ["S256"],
      }
    : {
        resource,
        authorization_servers: [resource],
        bearer_methods_supported: ["header"],
      };
  return Response.json({ ...metadata, scopes_supported: [scope] }, { headers });
}
