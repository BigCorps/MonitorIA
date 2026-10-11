import OpenAI from "openai";
import conceptCatalog from "./embedding-concepts-v3.json";

export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 768;
export const EMBEDDING_TEXT_VERSION = 2;
// Published standard price, configurable rollout estimates should be rechecked.
export const EMBEDDING_USD_PER_MILLION_TOKENS = 0.02;
export const estimateEmbeddingCost = (tokens: number) => tokens * EMBEDDING_USD_PER_MILLION_TOKENS / 1_000_000;

// SQL projection is checked against this catalogue by database regression tests.
const concepts = conceptCatalog.map(([word, pattern]) => [word, new RegExp(`(?:^| )(${pattern})(?= |$)`, "g")] as const);
const safeWords = new Set(["acontecimento", "atividade", ...conceptCatalog.map(([word]) => word)]);
const normalize = (text: string) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const negative = /\b(nao|sem|exceto|menos|not|nenhuma?|ninguem|nunca|nem|ausencia)\b/;
export function embeddingQueryAge(query: string): "child" | "adult" | null {
  const text = normalize(query);
  if (/\b(criancas?|bebes?)\b/.test(text)) return "child";
  if (/\b(adult[oa]s?)\b/.test(text)) return "adult";
  return null;
}
/** Local source extraction may ignore unknown words, but ONLY fixed catalogue tokens leave the server. */
export function projectEmbeddingSource(text: string, eventType = ""): string {
  const normalized = normalize(text);
  if (negative.test(normalized)) return "acontecimento atividade";
  const source = `${normalized} ${normalize(eventType)}`;
  const words = concepts.filter(([, pattern]) => new RegExp(pattern.source).test(source)).map(([word]) => word).sort();
  return `acontecimento ${words.length ? words.join(" ") : "atividade"}`;
}
/** Unknown attributes, relations, numbers, exact phrases and negations stay lexical.
 * This is a closed intention grammar, not best-effort PII redaction.
 */
export function projectEmbeddingQuery(query: string): string | null {
  const clean = query.replace(/@time=\d{2}:\d{2}-\d{2}:\d{2}/g, " ").replace(/@important/gi, " ");
  if (/["'“”‘’\-]/.test(clean) || negative.test(normalize(clean))) return null;
  const original = normalize(clean);
  if (/\b(criancas?|bebes?)\b/.test(original) && /\badult[oa]s?\b/.test(original)) return null;
  let remainder = original;
  const words: string[] = [];
  for (const [word, pattern] of concepts) {
    if (new RegExp(pattern.source).test(original)) words.push(word);
    remainder = remainder.replace(new RegExp(pattern.source, "g"), " ");
  }
  // Only harmless request/connective words; do not drop unknown colors, names or objects.
  remainder = remainder.replace(/\b(mostre|mostrar|liste|listar|busque|buscar|encontre|encontrar|quero|houve|acontecimento|acontecimentos|o|a|os|as|um|uma|uns|umas|de|da|do|das|dos|na|no|nas|nos|em|com|pela|pelo|pelas|pelos)\b/g, " ").trim();
  if (remainder || !words.length) return null;
  if (words.some(word => word === "cachorro" || word === "gato") && !words.includes("animal")) words.push("animal");
  return `acontecimento ${words.sort().join(" ")}`;
}

export function isSafeEmbeddingText(text: string): boolean {
  return text.length > 0 && Buffer.byteLength(text, "utf8") <= 1024 &&
    text.split(" ").every((word) => safeWords.has(word)) && text.startsWith("acontecimento ");
}

export function validEmbedding(vector: unknown): vector is number[] {
  return Array.isArray(vector) && vector.length === EMBEDDING_DIMENSIONS &&
    vector.every((v) => typeof v === "number" && Number.isFinite(v)) && vector.some((v) => v !== 0);
}
export type EmbeddingBatch = { vectors: number[][]; tokens: number; costUsd: number };
export type EmbedTexts = (texts: string[], timeoutMs?: number) => Promise<EmbeddingBatch>;

/** Existing server credential contract. No automatic SDK retries or live calls in tests. */
export const embedTexts: EmbedTexts = async (texts, timeoutMs = 1000) => {
  if (!texts.length || texts.length > 16 || !texts.every(isSafeEmbeddingText)) throw new Error("embedding_input_invalid");
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("embedding_provider_unavailable");
  const client = new OpenAI({ apiKey: key, maxRetries: 0, timeout: timeoutMs });
  const response = await client.embeddings.create({
    model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS, input: texts, encoding_format: "float",
  }, { signal: AbortSignal.timeout(timeoutMs) });
  const ordered = [...response.data].sort((a, b) => a.index - b.index);
  if (response.model !== EMBEDDING_MODEL || ordered.length !== texts.length ||
    ordered.some((row, index) => row.index !== index || !validEmbedding(row.embedding))) throw new Error("embedding_response_invalid");
  const tokens = response.usage.total_tokens;
  if (!Number.isFinite(tokens) || tokens < 0) throw new Error("embedding_usage_invalid");
  return { vectors: ordered.map((r) => r.embedding), tokens, costUsd: estimateEmbeddingCost(tokens) };
};
