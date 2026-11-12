/**
 * Compatibilidade de perfis legados: um objetivo salvo pode exceder os
 * 300 caracteres do contrato de análise mesmo quando a configuração continua
 * válida no banco. Dividimos em trechos limitados em vez de descartar o texto,
 * sem mudar o registro original e sem ampliar o orçamento de 30 instruções.
 */
export function normalizePersistedCameraInstructions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const limit = 300;
  const maxItems = 30;
  const result: string[] = [];

  for (const value of raw) {
    let remaining = String(value ?? "").replace(/\s+/g, " ").trim();
    while (remaining.length && result.length < maxItems) {
      if (remaining.length <= limit) {
        result.push(remaining);
        break;
      }
      const lastSpace = remaining.lastIndexOf(" ", limit);
      const splitAt = lastSpace >= Math.floor(limit / 2) ? lastSpace : limit;
      result.push(remaining.slice(0, splitAt).trimEnd());
      remaining = remaining.slice(splitAt).trimStart();
    }
    if (result.length >= maxItems) break;
  }
  return result;
}
