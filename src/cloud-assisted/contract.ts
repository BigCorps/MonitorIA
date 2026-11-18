import { z } from "zod";
import { WHATSAPP_E164_PATTERN } from "./whatsapp-contact";

// Only non-secret equipment hints are sent to the server. Never accept
// URLs, IP addresses, passwords, tokens, or the free-text notes field.
const safeHint = z.string().trim().max(80).refine(
  (value) => !/[:][/][/]|(?:^|[^0-9])(?:[0-9]{1,3}[.]){3}[0-9]{1,3}(?:[^0-9]|$)|password|senha|token|@/i.test(value),
  "unsafe_equipment_hint",
);
export const cloudEquipmentSchema = z.object({
  systemKind: z.enum(["dvr_nvr", "vms", "app_camera", "cloud_recording", "direct_connection", "unknown"]),
  brand: safeHint,
  brandOther: safeHint,
  model: safeHint,
  appName: safeHint,
  providerName: safeHint,
  viewingPlace: z.enum(["phone", "tv_monitor", "monitoring_company", "browser", "unknown"]),
  cameraCount: z.number().int().min(1).max(64),
}).strict();

export const requestSchema = z
  .object({
    siteId: z.string().uuid(),
    mode: z.enum(["cloud_assisted", "vms_assisted"]),
    protocol: z.enum(["rtsp", "rtmp", "other"]),
    equipment: cloudEquipmentSchema.optional(),
    contactWhatsapp: z.string().regex(WHATSAPP_E164_PATTERN).optional(),
    contactConsent: z.literal(true).optional(),
  })
  .strict()
  .refine((body) => Boolean(body.contactWhatsapp) === Boolean(body.contactConsent), {
    path: ["contactConsent"], message: "contact_consent_required",
  });

export const contactUpdateSchema = z.object({
  requestId: z.string().uuid(),
  contactWhatsapp: z.string().regex(WHATSAPP_E164_PATTERN),
  contactConsent: z.literal(true),
}).strict();
export const idempotencySchema = z.string().uuid();
export const operationSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("qualify"),
      revision: z.number().int().nonnegative(),
      protocol: z.enum(["rtsp", "rtmp"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("diagnose"),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("prepare"),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("bind"),
      revision: z.number().int().nonnegative(),
      agentId: z.string().uuid(),
      cameraId: z.string().uuid(),
      verification: z
        .object({
          isolatedRuntime: z.literal(true),
          defaultDenyEgress: z.literal(true),
          localSecrets: z.literal(true),
          protocolProbePassed: z.literal(true),
          reconnectPassed: z.literal(true),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      action: z.literal("validate"),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("retry"),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      action: z.literal("unsupported"),
      revision: z.number().int().nonnegative(),
      reason: z.enum([
        "protocol_unsupported",
        "network_unreachable",
        "equipment_incompatible",
        "assistance_required",
      ]),
    })
    .strict(),
]);
export type AssistedState =
  | "aguardando"
  | "diagnosticando"
  | "conectando"
  | "validando"
  | "pronto"
  | "incompativel";

export const capabilities = {
  version: 1,
  modes: ["local", "cloud_assisted", "vms_assisted"],
  delivery: "assisted_request",
  automaticProvisioning: false,
  candidateProtocols: ["rtsp", "rtmp"],
  homologatedProtocols: [],
  credentialsAccepted: false,
  trialStartsAutomatically: false,
} as const;

// Explicit allowlist: never serialize raw database rows, metadata, URLs or errors.
export function publicRequest(
  row: Record<string, unknown>,
  readiness: Record<string, unknown> | null,
  entitlement: Record<string, unknown> | null,
  firstImageAt: string | null = null,
) {
  const ready =
    row.state === "pronto" &&
    readiness?.ready === true &&
    readiness?.agentId === row.agent_id &&
    firstImageAt !== null;
  return {
    firstImageAt,
    id: row.id,
    siteId: row.site_id,
    mode: row.mode,
    protocol: row.protocol,
    state: row.state === "pronto" && !ready ? "validando" : row.state,
    revision: row.revision,
    cameraId: row.camera_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    diagnostic: {
      code:
        row.state === "pronto" && !ready ? "validation_pending" : row.reason,
      assistanceRequired: true,
    },
    readiness: { ready, checkedAt: readiness?.checkedAt ?? null },
    entitlement: {
      monitoringAllowed: entitlement?.monitoring_allowed === true,
      accessSource: entitlement?.access_source ?? "blocked",
      reason: entitlement?.reason ?? "plan_not_selected",
    },
  };
}
