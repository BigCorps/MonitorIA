import { appConfig } from "@/src/lib/app-config";
import { classifyLead, questions, type Answers, type Grade } from "@/src/lib/marketing-qualification";

type Notification = {
  id: string;
  name: string;
  company: string;
  email: string;
  whatsapp: string;
  grade: Grade;
  answers: Answers;
  sellerName: string | null;
  sellerEmail: string | null;
};

type Delivery = { ok: true } | { ok: false; error: string };

function sender() {
  const configured = process.env.RESEND_FROM?.trim();
  if (configured) {
    const bracketEmail = configured.match(/<([^>]+)>$/)?.[1]?.trim();
    return "MonitorIA <" + (bracketEmail || configured) + ">";
  }
  if (process.env.VERCEL_ENV === "production") return null;
  return "MonitorIA <onboarding@resend.dev>";
}

function escapeHtml(s: string) {
  return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

async function sendEmail(input: { to: string; subject: string; text: string; html: string }): Promise<Delivery> {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return { ok: false, error: "resend_not_configured" };
  const from = sender();
  if (!from) return { ok: false, error: "resend_from_not_configured" };

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        from, to: [input.to], subject: input.subject, text: input.text, html: input.html,
      }),
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) return { ok: false, error: "resend_http_" + response.status };
    return { ok: true };
  } catch {
    return { ok: false, error: "resend_delivery_failed" };
  }
}

const priorities: Record<Grade, string> = {
  hot: "QUENTE STANDARD",
  vip: "QUENTE VIP",
  warm: "MORNO",
  review: "REVISÃO TÉCNICA",
};

function answerLabel(key: keyof Answers, value: string) {
  const question = questions.find(q => q.key === key);
  return question?.options.find(option => option[0] === value)?.[1] || "Não informado";
}

/** Mesmo destinatário comercial e Resend do VIP, com e-mails específicos da GrowX. */
export async function notifyQualificationLead(input: Notification): Promise<{ seller: Delivery; lead: Delivery }> {
  const grade = priorities[input.grade];
  const decision = classifyLead(input.answers);
  const whatsLink = "https://wa.me/" + input.whatsapp.replace(/\D/g, "");
  const inbox = appConfig.url + "/dashboard/admin/customers/qualifications";
  const lines = [
    "Novo lead da pré-qualificaçãa MonitorIA / GrowX",
    "", "Classificação: " + grade, "Empresa: " + input.company,
    "Contato: " + input.name, "E-mail: " + input.email, "WhatsApp: " + input.whatsapp,
    "Setor: " + answerLabel("industry", input.answers.industry),
    "Câmeras: " + answerLabel("cameras", input.answers.cameras),
    "Gravação: " + answerLabel("recording", input.answers.recording),
    "Computador: " + answerLabel("computer", input.answers.computer),
    "Urgência: " + answerLabel("urgency", input.answers.urgency),
    "Objetivo: " + answerLabel("goal", input.answers.goal),
    "Decisor: " + answerLabel("decision", input.answers.decision),
    "Próximo passo: " + decision.reason,
    "", "Contato direto: " + whatsLink,
    "Carteira comercial: " + inbox, "Referência: " + input.id,
  ];
  const sellerEmail = input.sellerEmail?.trim().toLowerCase();
  const seller = sellerEmail ? await sendEmail({
    to: sellerEmail,
    subject: "[MonitorIA GrowX] " + grade + " — " + input.company,
    text: lines.join("\n"),
    html: "<div style=\"font:15px Arial,sans-serif;color:#14252b\">" +
      "<h2 style=\"color:#15564b\">Novo lead · " + escapeHtml(grade) + "</h2>" +
      "<p><strong>" + escapeHtml(input.company) + "</strong> — " + escapeHtml(input.name) + "</p>" +
      "<pre style=\"font:14px Arial,sans-serif;white-space:pre-wrap;line-height:1.6\">" +
      escapeHtml(lines.join("\n")) + "</pre></div>",
  }) : { ok: false as const, error: "seller_email_unavailable" };

  const contactText = [
    "Olá, " + input.name + ".", "",
    "Recebemos sua avaliação preliminar de compatibilidade com a MonitorIA.",
    "Sobre a " + input.company + ": " + decision.reason,
    "A confirmação da compatibilidade depende da verificação do equipamento.",
    "Se precisar de ajuda, fale conosco: " + appConfig.whatsappUrl,
    "", "MonitorIA — " + appConfig.url,
  ].join("\n");
  const lead = await sendEmail({
    to: input.email,
    subject: "Recebemos sua avaliação de compatibilidade — MonitorIA",
    text: contactText,
    html: "<div style=\"font:15px Arial,sans-serif;line-height:1.65\">" +
      "<h2>Recebemos sua avaliação.</h2>" +
      "<p>Olá, " + escapeHtml(input.name) + ".</p><p>" +
      escapeHtml(decision.reason) + "</p>" +
      "<p>Antes da instalação, precisamos confirmar a fonte de vídeo e o equipamento.</p>" +
      "<p>MonitorIA — <a href=\"" + escapeHtml(appConfig.url) + "\">Conhecer a MonitorIA</a></p></div>",
  });
  return { seller, lead };
}
