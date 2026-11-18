import { createAdminClient } from "@/src/lib/supabase/admin";
import { appConfig } from "@/src/lib/app-config";

type Equipment = Record<string, unknown>;
type AlertRow = {
  id: string;
  organization_id: string;
  site_id: string;
  requested_by: string;
  mode: string;
  equipment: Equipment;
  email_status: string;
  email_claimed_at: string | null;
  created_at: string;
};

const safe = (value: unknown, limit = 120) =>
  typeof value === "string" ? value.trim().slice(0, limit) : "";

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

function equipmentDescription(raw: Equipment) {
  return [
    ["Sistema", safe(raw.systemKind)],
    ["Marca", safe(raw.brand) === "other" ? safe(raw.brandOther) : safe(raw.brand)],
    ["Modelo", safe(raw.model)],
    ["Aplicativo", safe(raw.appName)],
    ["Empresa de monitoramento", safe(raw.providerName)],
    ["Onde assiste", safe(raw.viewingPlace)],
    ["Número de câmeras informado", typeof raw.cameraCount === "number" && raw.cameraCount >= 1 && raw.cameraCount <= 64 ? String(raw.cameraCount) : ""],
  ].filter((row) => row[1]);
}

export function cloudEmailContent(input: {
  id: string;
  mode: string;
  organization: string;
  site: string;
  requester: string;
  createdAt: string;
  equipment: Equipment;
  contactWhatsapp?: string | null;
}) {
  const rows = [
    ["Solicitação", input.id],
    ["Empresa", input.organization],
    ["Local", input.site],
    ["Solicitante", input.requester],
    ["WhatsApp para retorno", input.contactWhatsapp ?? "Não informado"],
    ["Modalidade", input.mode === "vms_assisted" ? "VMS assistido" : "Sem computador (Cloud Assistida)"],
    ["Registrada em (UTC)", input.createdAt],
    ...equipmentDescription(input.equipment),
  ];
  const text = ["Nova solicitação de conexão sem computador na MonitorIA.", "",
    ...rows.map(([name, value]) => name + ": " + value),
    "", "Atendimento assistido: ainda não há câmera homologada nem teste iniciado.",
    "Painel: " + appConfig.url + "/dashboard",
  ].join("\n");
  const html = '<div style="font-family:Arial,sans-serif;max-width:720px;margin:auto;color:#152b34">' +
    '<h2>MonitorIA · Nova solicitação Cloud Assistida</h2>' +
    '<p>O cliente solicitou conexão sem computador. A equipe precisa avaliar o protocolo e a viabilidade da câmera.</p>' +
    '<table cellpadding="8" style="width:100%;border-collapse:collapse">' +
    rows.map(([name, value]) => '<tr><td style="border-bottom:1px solid #dce8e6;color:#566b73">' +
      escapeHtml(name) + '</td><td style="border-bottom:1px solid #dce8e6">' +
      escapeHtml(value) + "</td></tr>").join("") +
    '</table><p>O teste gratuito ainda não foi iniciado.</p></div>';
  return { text, html, subject: "[MonitorIA] Nova conexão sem computador — " + input.organization.replace(/[\r\n]/g, " ").slice(0, 80) };
}

async function sendToExistingIntegrationInbox(requestId: string, input: ReturnType<typeof cloudEmailContent>) {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const sender = process.env.RESEND_FROM?.trim();
  const destination = process.env.INTEGRATION_REQUEST_EMAIL?.trim() || appConfig.legal.legalEmail;
  if (!apiKey || !sender || !destination) return { ok: false as const, error: "email_not_configured" };
  const envelope = sender.match(/<([^>]+)>$/)?.[1]?.trim() || sender;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json",
        "Idempotency-Key": "monitoria-cloud-request/" + requestId },
      body: JSON.stringify({
        from: "MonitorIA <" + envelope + ">",
        to: [destination],
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      signal: AbortSignal.timeout(9000),
    });
    return response.ok
      ? { ok: true as const }
      : { ok: false as const, error: "resend_http_" + response.status };
  } catch {
    return { ok: false as const, error: "resend_delivery_failed" };
  }
}

/** Concurrency-safe claim: a repeated POST never sends the same request twice. */
export async function deliverCloudAssistedAlert(requestId: string) {
  const admin = createAdminClient();
  const { data: existing, error: readError } = await admin
    .from("cloud_assisted_requests")
    .select("id,organization_id,site_id,requested_by,mode,equipment,email_status,email_claimed_at,created_at")
    .eq("id", requestId).maybeSingle();
  if (readError || !existing) return { status: "not_found" as const };
  if (existing.email_status === "sent" || existing.email_status === "skipped") {
    return { status: "already_handled" as const };
  }
  const staleBefore = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  if (existing.email_status === "sending" && (!existing.email_claimed_at || existing.email_claimed_at >= staleBefore)) {
    return { status: "in_progress" as const };
  }
  const now = new Date().toISOString();
  let claim = admin.from("cloud_assisted_requests").update({
    email_status: "sending", email_claimed_at: now, email_last_error: null,
  }).eq("id", requestId).eq("email_status", existing.email_status);
  if (existing.email_status === "sending") {
    claim = claim.lt("email_claimed_at", staleBefore);
  }
  const { data: claimed, error: claimError } = await claim.select(
    "id,organization_id,site_id,requested_by,mode,equipment,email_status,email_claimed_at,created_at",
  ).maybeSingle();
  if (claimError || !claimed) return { status: "in_progress" as const };
  const row = claimed as AlertRow;
  const [organization, site, account, contact] = await Promise.all([
    admin.from("organizations").select("name").eq("id", row.organization_id).maybeSingle(),
    admin.from("sites").select("name").eq("id", row.site_id).eq("organization_id", row.organization_id).maybeSingle(),
    admin.auth.admin.getUserById(row.requested_by),
    admin.rpc("list_cloud_assisted_whatsapps", { p_request_ids: [row.id] }),
  ]);
  const body = cloudEmailContent({
    id: row.id,
    organization: safe(organization.data?.name) || "Empresa não identificada",
    site: safe(site.data?.name) || "Local não identificado",
    requester: safe(account.data.user?.email, 180) || "E-mail indisponível",
    mode: row.mode,
    createdAt: row.created_at,
    equipment: row.equipment ?? {},
    contactWhatsapp: contact.data?.[0]?.whatsapp_e164 ?? null,
  });
  const result = await sendToExistingIntegrationInbox(row.id, body);
  const completed = new Date().toISOString();
  const { error: markError } = await admin.from("cloud_assisted_requests").update(result.ok
    ? { email_status: "sent", email_sent_at: completed, email_last_error: null }
    : { email_status: "failed", email_last_error: result.error }
  ).eq("id", row.id).eq("email_status", "sending").eq("email_claimed_at", now);
  if (markError) console.error("[cloud-assisted] email state update failed:", markError.code);
  if (!result.ok) console.error("[cloud-assisted] email send failed:", result.error);
  return { status: result.ok ? "sent" as const : "failed" as const };
}
