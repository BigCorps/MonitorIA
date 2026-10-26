/** Objective image-input check; challenge answers are never included in the prompt. */
import { randomInt } from "node:crypto";
import { deflateSync } from "node:zlib";
import OpenAI from "openai";

export const LIGHTNING_MODEL = { id: "nvidia/NVIDIA-Nemotron-3.5-Lightning", input: 0.06, cached: 0.03, output: 0.16 } as const;
const COLORS = { red: [255, 60, 60], blue: [50, 100, 255], green: [50, 220, 70], yellow: [255, 230, 30], white: [255, 255, 255] } as const;
export type ImageChallenge = { background: keyof typeof COLORS; shape: "circle" | "square"; count: number };
function crc32(bytes: Buffer) {
  let crc = 0xffffffff;
  for (const byte of bytes) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer) {
  const tag = Buffer.from(type); const size = Buffer.alloc(4); size.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])));
  return Buffer.concat([size, tag, data, crc]);
}
export function challengePng(challenge: ImageChallenge) {
  if (!Number.isInteger(challenge.count) || challenge.count < 1 || challenge.count > 4) throw new Error("probe_count_invalid");
  const w = 256, h = 256; const pixels = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let shape = false;
    for (let i = 0; i < challenge.count; i++) {
      const dx = x - (i + 1) * w / (challenge.count + 1), dy = y - h / 2;
      if (challenge.shape === "circle" ? dx * dx + dy * dy <= 18 * 18 : Math.abs(dx) <= 18 && Math.abs(dy) <= 18) shape = true;
    }
    const rgb = shape ? [0, 0, 0] : COLORS[challenge.background];
    const at = y * (1 + w * 3) + 1 + x * 3; pixels[at] = rgb[0]; pixels[at + 1] = rgb[1]; pixels[at + 2] = rgb[2];
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(w, 0); header.writeUInt32BE(h, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
}
export function newImageChallenge(): ImageChallenge {
  return { background: Object.keys(COLORS)[randomInt(5)] as ImageChallenge["background"], shape: randomInt(2) ? "circle" : "square", count: randomInt(1, 5) };
}
export function matchesChallenge(content: string, expected: ImageChallenge) {
  try { const value = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")); return value.background === expected.background && value.shape === expected.shape && value.count === expected.count; } catch { return false; }
}
export async function probeLightning(client: OpenAI, expected: ImageChallenge) {
  const started = performance.now();
  try {
    const response = await client.chat.completions.create({ model: LIGHTNING_MODEL.id, temperature: 0, max_tokens: 256, reasoning_effort: "none",
      messages: [{ role: "user", content: [
        { type: "text", text: 'Inspect ONLY the attached image. Return JSON with background (English color name), shape (circle or square), count (integer). Describe the black figures. If you cannot see the image use null values. Do not guess.' },
        { type: "image_url", image_url: { url: `data:image/png;base64,${challengePng(expected).toString("base64")}` } },
      ] }] });
    const usage = response.usage; const input = usage?.prompt_tokens ?? 0; const output = usage?.completion_tokens ?? 0;
    const cached = Math.max(0, Math.min(input, usage?.prompt_tokens_details?.cached_tokens ?? 0));
    const text = response.choices[0]?.message.content ?? "";
    return { passed: response.choices[0]?.finish_reason === "stop" && matchesChallenge(text, expected), expected, outputText: text.slice(0, 4000),
      status: "response", inputTokens: input, outputTokens: output, cachedInputTokens: cached,
      estimatedCostUsd: usage ? ((input - cached) * 0.06 + cached * 0.03 + output * 0.16) / 1e6 : null,
      responseId: response.id, costUnknown: !usage, latencyMs: Math.round(performance.now() - started) };
  } catch (error) {
    const api = error instanceof OpenAI.APIError ? error : null;
    // Provider errors may contain request data. Persist only a redacted short message, never headers/body.
    const message = String(api?.error?.message ?? "").replaceAll(process.env.DEEPINFRA_API_KEY || "__no_key__", "[secret]").replace(/data:image[^\s"']+/gi, "[image]").replace(/https?:\/\/[^\s"']+/gi, "[url]").slice(0, 400);
    return { passed: false, expected, status: "request_error", httpStatus: api?.status ?? null, errorType: error instanceof Error ? error.name : "unknown", providerMessage: message,
      inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, estimatedCostUsd: null, costUnknown: true, latencyMs: Math.round(performance.now() - started) };
  }
}
