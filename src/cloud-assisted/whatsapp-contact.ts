/** Contato operacional informado pelo cliente, não é credencial de câmera. */
export const WHATSAPP_E164_PATTERN = /^\+55[1-9][0-9][2-9][0-9]{7,8}$/;

/** Aceita DDD + telefone nacional ou +55; não armazena espaços nem pontuação. */
export function normalizeBrazilWhatsapp(raw: string): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const digits = raw.replace(/\D/g, "");
  const international = digits.length === 10 || digits.length === 11
    ? "55" + digits
    : digits.length >= 12 && digits.length <= 13 && digits.startsWith("55")
      ? digits
      : "";
  const result = "+" + international;
  return WHATSAPP_E164_PATTERN.test(result) ? result : null;
}
