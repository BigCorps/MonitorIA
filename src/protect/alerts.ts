import { createHash } from "node:crypto";
import { z } from "zod";
import { classifyOtpSmsResponse } from "@/src/avisos/otp-sms-response";
import { pushAppForOrigin } from "@/src/avisos/push-config";
import { protectGeneralEnabled, protectReleaseOrg } from "./release";

export const protectAlertChannels = z.enum(["push", "sms", "whatsapp"]);
type Channel = z.infer<typeof protectAlertChannels>;
const permitSchema = z.object({
  id: z.string().uuid(), incident: z.string().uuid().nullable().optional(), occurrence: z.string().uuid().nullable(), channel: protectAlertChannels,
  kind: z.enum(["test", "absent", "returned", "network_interrupted", "installation_interrupted", "restored"]), site: z.string(), device: z.string().nullable(),
  phone: z.string().regex(/^55[1-9][0-9]{9,10}$/).nullable(),
  push: z.array(z.object({ origin: z.string(), app_id: z.string().uuid(), subscription_id: z.string().uuid() })).max(2000).nullable(),
});
type Permit = z.infer<typeof permitSchema>;
type Outcome = { state: "accepted" | "rejected" | "unknown"; receipt: string | null };
const rejected: Outcome = { state: "rejected", receipt: null };
const unknown: Outcome = { state: "unknown", receipt: null };
const accepted = (receipt: string): Outcome => ({ state: "accepted", receipt });
const ProviderReceipt = z.string().regex(/^[A-Za-z0-9+/=._:-]{1,200}$/);

export function protectAlertPreviewOrg(env: Record<string, string | undefined> = process.env) {
  const org = z.string().uuid().safeParse(env.MONITORIA_PROTECT_ALERTS_PREVIEW_ORG);
  return env.VERCEL_ENV !== "production" && env.MONITORIA_PROTECT_ALERTS_PREVIEW === "true" && org.success ? org.data : null;
}

export function protectAlertOrganization(env: Record<string, string | undefined> = process.env) {
  if (env.VERCEL_ENV !== "production") return protectAlertPreviewOrg(env);
  return env.MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED === "true" ? protectReleaseOrg(env) : null;
}

export function protectAlertsGlobalEnabled(env: Record<string, string | undefined> = process.env) {
  return protectGeneralEnabled(env) && env.MONITORIA_PROTECT_ALERTS_RELEASE_ENABLED === "true";
}

export function protectAlertAllowed(organizationId: string, env: Record<string, string | undefined> = process.env) {
  return protectAlertsGlobalEnabled(env) || protectAlertOrganization(env) === organizationId;
}

export function protectPreviewLinkOrigin(env: Record<string, string | undefined>) {
  const origin = env.MONITORIA_PROTECT_ALERTS_PREVIEW_URL?.trim();
  return origin && /^https:\/\/monitoria-[a-z0-9-]+-ithiels-projects\.vercel\.app$/.test(origin) ? origin : null;
}

export function protectReadyChannels(env: Record<string, string | undefined> = process.env): Channel[] {
  const channels: Channel[] = [];
  const production = env.VERCEL_ENV === "production";
  const paidApproved = (production ? env.MONITORIA_PROTECT_PAID_RELEASE_APPROVED : env.MONITORIA_PROTECT_PAID_PREVIEW_APPROVED) === "true";
  if (env.MONITORIA_AVISOS_PROVIDER_PUSH_APPROVED === "true" &&
      (production ? protectAlertsGlobalEnabled(env) || protectAlertOrganization(env) : protectPreviewLinkOrigin(env)) &&
      (env.ONESIGNAL_STANDARD_REST_API_KEY || env.ONESIGNAL_VIP_REST_API_KEY)) channels.push("push");
  if (paidApproved && env.APIBRASIL_API_TOKEN) channels.push("sms");
  if (paidApproved && env.MONITORIA_PROTECT_WHATSAPP_TEMPLATE_APPROVED === "true" &&
      /^\d+$/.test(env.WHATSAPP_CLOUD_PHONE_NUMBER_ID?.trim() ?? "") && env.WHATSAPP_CLOUD_API_TOKEN?.trim()) channels.push("whatsapp");
  return channels;
}

const label = (value: string, fallback: string) => value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").trim().slice(0, 80) || fallback;

export function protectMessage(permit: Pick<Permit, "kind" | "site" | "device">) {
  const site = label(permit.site, "seu estabelecimento");
  const device = label(permit.device ?? "", "o equipamento");
  if (permit.kind === "absent") return {
    title: "MonitorIA Protect — Equipamento ausente", site,
    body: `${device} deixou de ser detectado na rede de ${site}. Verifique se o equipamento permanece no local.`,
  };
  if (permit.kind === "returned") return {
    title: "MonitorIA Protect — Conexão restabelecida", site,
    body: `${device} voltou a ser detectado na rede de ${site}.`,
  };
  if (permit.kind === "network_interrupted" || permit.kind === "installation_interrupted") return {
    title: "MonitorIA Protect — Monitoramento interrompido", site,
    body: permit.kind === "network_interrupted"
      ? `A rede de ${site} apresentou uma interrupção. Confira o roteador e o computador do Protect.`
      : `O computador do Protect em ${site} parou de se comunicar. Confira se está ligado e conectado à internet.`,
  };
  if (permit.kind === "restored") return {
    title: "MonitorIA Protect — Monitoramento restabelecido", site,
    body: `O monitoramento de ${site} voltou após a confirmação da rede.`,
  };
  return { title: "MonitorIA Protect — Aviso de teste", site, body: `Canal de avisos confirmado para ${site}.` };
}

function pushId(id: string, app: string) {
  const digest = createHash("sha256").update(`protect/${app}/${id}`).digest();
  digest[6] = (digest[6] & 15) | 64;
  digest[8] = (digest[8] & 63) | 128;
  const hex = digest.toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

export async function sendProtectNotification(raw: unknown, env: Record<string, string | undefined>, provider = fetch): Promise<Outcome> {
  if (env.VERCEL_ENV === "production" && !protectAlertsGlobalEnabled(env) && !protectAlertOrganization(env)) return rejected;
  const parsed = permitSchema.safeParse(raw);
  if (!parsed.success) return rejected;
  const permit = parsed.data;
  if (!protectReadyChannels(env).includes(permit.channel)) return rejected;
  const message = protectMessage(permit);
  const path = permit.occurrence ? "/protect/central?event=" + permit.occurrence + "#acontecimento-" + permit.occurrence : permit.incident ? "/protect/central?incident=" + permit.incident + "#incidente-" + permit.incident : "/protect/central#avisos-protect";
  const post = (url: string, authorization: string, body: object, timeoutMs = 4500) => provider(url, {
    method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(timeoutMs),
  });
  try {
    if (permit.channel === "push") {
      const destinations = Map.groupBy(permit.push ?? [], item => item.origin);
      const outcomes = await Promise.all([...destinations].map(async ([origin, entries]): Promise<Outcome> => {
        const app = pushAppForOrigin(origin);
        if (!app || entries.some(entry => entry.app_id !== app.appId)) return rejected;
        const key = app.variant === "vip" ? env.ONESIGNAL_VIP_REST_API_KEY : env.ONESIGNAL_STANDARD_REST_API_KEY;
        if (!key) return rejected;
        try {
          const result = await post("https://api.onesignal.com/notifications", "Key " + key, {
            app_id: app.appId, include_subscription_ids: [...new Set(entries.map(entry => entry.subscription_id))],
            idempotency_key: pushId(permit.id, app.appId), ttl: 300, target_channel: "push",
            headings: { en: message.title, pt: message.title }, contents: { en: message.body, pt: message.body },
            web_url: (env.VERCEL_ENV === "production" ? app.origin : protectPreviewLinkOrigin(env)) + path,
          }, 7000);
          const receipt = await result.json().catch(() => null);
          if (result.ok && z.string().uuid().safeParse(receipt?.id).success) return accepted(receipt.id);
          console.warn("protect_push_send_unconfirmed", { variant: app.variant, status: result.status, hasReceipt: Boolean(receipt?.id), hasErrors: Boolean(receipt?.errors) });
          return [400, 401, 403].includes(result.status) && receipt?.errors ? rejected : unknown;
        } catch { console.warn("protect_push_send_unconfirmed", { variant: app.variant, status: "transport" }); return unknown; }
      }));
      return outcomes.find(outcome => outcome.state === "accepted") ?? (outcomes.some(outcome => outcome.state === "unknown") ? unknown : rejected);
    }
    if (!permit.phone) return rejected;
    if (permit.channel === "sms") {
      const sms = ("MonitorIA Protect. " + message.body).normalize("NFD").replace(/\p{M}/gu, "")
        .replace(/[^A-Za-z0-9 .,?!-]/g, " ").replace(/ +/g, " ").slice(0, 160);
      const result = await post("https://gateway.apibrasil.io/api/v2/sms/send/credits", "Bearer " + env.APIBRASIL_API_TOKEN, {
        number: permit.phone, message: sms, homolog: false,
      });
      const evidence = result.clone().json().catch(() => null);
      const outcome = await classifyOtpSmsResponse(result);
      const response = await evidence;
      if (outcome === "accepted") {
        const receipt = ProviderReceipt.safeParse(response?.response?.data?.id ?? response?.data?.id);
        return receipt.success ? accepted(receipt.data) : unknown;
      }
      return outcome === "rejected" ? rejected : unknown;
    }
    // Fixed name and variables for the Protect template. The camera template is independent.
    const response = await post("https://graph.facebook.com/v22.0/" + env.WHATSAPP_CLOUD_PHONE_NUMBER_ID?.trim() + "/messages",
      "Bearer " + env.WHATSAPP_CLOUD_API_TOKEN?.trim(), {
        messaging_product: "whatsapp", to: permit.phone, type: "template",
        template: { name: "monitoria_protect_aviso_v1", language: { code: "pt_BR" }, components: [
          { type: "body", parameters: [message.site, message.body].map(text => ({ type: "text", text })) },
        ] },
      });
    const receipt = await response.json().catch(() => null);
    const messageId = ProviderReceipt.safeParse(receipt?.messages?.[0]?.id);
    if (response.ok && messageId.success && messageId.data.startsWith("wamid.")) return accepted(messageId.data);
    return [400, 401, 403, 404, 422].includes(response.status) && receipt?.error ? rejected : unknown;
  } catch { return unknown; }
}
