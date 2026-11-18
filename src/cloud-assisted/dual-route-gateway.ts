import { z } from "zod";

const VERSION = "onboarding-dual-route.v1" as const;
const statusSchema = z.object({
  id: z.string().uuid(),
  siteId: z.string().uuid(),
  state: z.enum([
    "aguardando",
    "diagnosticando",
    "conectando",
    "validando",
    "pronto",
    "incompativel",
  ]),
  updatedAt: z.string().datetime({ offset: true }),
  firstImageAt: z.string().datetime({ offset: true }).nullable(),
  readiness: z.object({ ready: z.boolean(), checkedAt: z.string().nullable() }),
  contactProvided: z.boolean().optional(),
});
export function cloudGatewayEnabled(
  value: string | undefined = process.env
    .MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED,
) {
  return value === "true";
}
/** Structural implementation of Claude's interface, without copying components
 * or importing files from an unmerged branch. Only allowlisted, non-secret equipment hints accompany the request:
 * no notes, credentials, addresses or video URLs leave the browser. */
export function createCloudAssistedGateway(options: {
  siteId: string;
  idempotencyKey: string;
  requestId?: string;
  enabled?: boolean;
  fetcher?: typeof fetch;
}) {
  const siteId = z.string().uuid().parse(options.siteId);
  const key = z.string().uuid().parse(options.idempotencyKey);
  let requestId = options.requestId
    ? z.string().uuid().parse(options.requestId)
    : null;
  const fetcher = options.fetcher ?? fetch;
  const enabled = options.enabled === true;
  async function getStatus() {
    if (!enabled) return null;
    try {
      const response = await fetcher("/api/onboarding/cloud-assisted", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) return null;
      const payload = await response.json();
      if (payload.ok !== true || !Array.isArray(payload.requests)) return null;
      const row = payload.requests
        .map((r: unknown) => statusSchema.safeParse(r))
        .filter((r: ReturnType<typeof statusSchema.safeParse>) => r.success)
        .map((r: { data: z.infer<typeof statusSchema> }) => r.data)
        .find(
          (r: z.infer<typeof statusSchema>) =>
            r.siteId === siteId &&
            (requestId ? r.id === requestId : r.state !== "incompativel"),
        );
      if (!row) return null;
      requestId = row.id;
      const hasImage = row.firstImageAt !== null;
      const state =
        row.state === "incompativel"
          ? ("incompatible" as const)
          : row.state === "pronto" && row.readiness.ready && hasImage
            ? ("ready" as const)
            : (row.state === "validando" || row.state === "pronto") && hasImage
              ? ("first_image" as const)
              : ["conectando", "validando", "pronto"].includes(row.state)
                ? ("connecting" as const)
                : ("requested" as const);
      return {
        contractVersion: VERSION,
        state,
        updatedAt: row.updatedAt,
        camerasWithImage: hasImage ? 1 : 0,
        contactProvided: row.contactProvided === true,
        ...(state === "incompatible"
          ? {
              reason:
                "A equipe da MonitorIA precisa avaliar outra forma de conexão.",
            }
          : {}),
      };
    } catch {
      return null;
    }
  }
  return {
    id: "cloud-assisted-api.v1",
    acceptsCredentials: false as const,
    async submit(intake: {
      contractVersion: string;
      route: string;
      systemKind: string;
      brand?: string;
      brandOther?: string;
      model?: string;
      appName?: string;
      providerName?: string;
      viewingPlace?: string;
      cameraCount?: number;
      contactWhatsapp?: string;
      contactConsent?: true;
    }) {
      const rejected = {
        kind: "rejected" as const,
        message:
          "Não foi possível registrar agora. A equipe da MonitorIA pode ajudar pela conversa assistida.",
      };
      if (
        !enabled ||
        intake.contractVersion !== VERSION ||
        intake.route !== "cloud_assisted" ||
        ![
          "dvr_nvr",
          "vms",
          "app_camera",
          "cloud_recording",
          "direct_connection",
          "unknown",
        ].includes(intake.systemKind)
      )
        return rejected;
      try {
        const response = await fetcher("/api/onboarding/cloud-assisted", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({
            siteId,
            mode:
              intake.systemKind === "vms" ? "vms_assisted" : "cloud_assisted",
            protocol: "other",
            ...(intake.contactWhatsapp && intake.contactConsent === true
              ? { contactWhatsapp: intake.contactWhatsapp, contactConsent: true }
              : {}),
            ...(typeof intake.cameraCount === "number" && typeof intake.brand === "string" &&
              typeof intake.viewingPlace === "string" ? { equipment: {
              systemKind: intake.systemKind,
              brand: intake.brand,
              brandOther: intake.brandOther ?? "",
              model: intake.model ?? "",
              appName: intake.appName ?? "",
              providerName: intake.providerName ?? "",
              viewingPlace: intake.viewingPlace,
              cameraCount: intake.cameraCount,
            }} : {}),
          }),
        });
        if (!response.ok) return rejected;
        const receipt = z
          .object({
            ok: z.literal(true),
            receipt: z.object({ id: z.string().uuid() }),
          })
          .safeParse(await response.json());
        if (!receipt.success) return rejected;
        requestId = receipt.data.receipt.id;
        const snapshot = await getStatus();
        // Registered receipt alone never invents a status/timestamp.
        return snapshot ? { kind: "registered" as const, snapshot } : rejected;
      } catch {
        return rejected;
      }
    },
    getStatus,
    /** Id do pedido conhecido (receipt ou restauração), para retomar após recarregar. */
    getRequestId(): string | null {
      return requestId;
    },
  };
}
