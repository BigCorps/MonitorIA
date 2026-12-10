import { NextResponse } from "next/server";
import { z } from "zod";
import { getInferenceLabScope } from "@/src/inference-lab/access";
import { historicalCase } from "@/src/inference-lab/history";
import { consumeRateLimit, rateLimitHeaders } from "@/src/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const event = z.string().uuid().safeParse(url.searchParams.get("event"));
  const clip = z.string().uuid().nullable().safeParse(url.searchParams.get("clip"));
  if (!clip.success) return NextResponse.json({ error: "invalid_clip" }, { status: 400, headers });
  if (!event.success) return NextResponse.json({ error: "invalid_event" }, { status: 400, headers });
  try {
    const scope = await getInferenceLabScope();
    if (!scope) return NextResponse.json({ error: "history_unavailable" }, { status: 404, headers });
    const limit = await consumeRateLimit({ scope: "inference-historical-export", subject: scope.operatorId, limit: 12, windowSeconds: 60 });
    if (!limit.allowed) return NextResponse.json({ error: "export_limit" }, { status: 429, headers: { ...headers, ...rateLimitHeaders(limit) } });
    const item = await historicalCase(scope.id, event.data, !clip.data);
    if (!item) return NextResponse.json({ error: "event_unavailable" }, { status: 404, headers });
    if (clip.data) {
      if (clip.data !== item.clip?.assetId) return NextResponse.json({ error: "clip_unavailable" }, { status: 404, headers });
      return NextResponse.redirect(new URL(`/api/storage-assets/${clip.data}?download=1`, url.origin), { status: 307, headers });
    }
    const body = JSON.stringify(item);
    if (Buffer.byteLength(body) > 4_000_000) return NextResponse.json({ error: "export_size" }, { status: 413, headers });
    return new NextResponse(body, { headers: { ...headers, "Content-Type": "application/json" } });
  } catch {
    return NextResponse.json({ error: "export_unavailable" }, { status: 503, headers });
  }
}
