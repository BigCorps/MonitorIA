import { NextResponse } from "next/server";
import { requirePushActor } from "@/src/avisos/push-auth";
import { pushAppForOrigin } from "@/src/avisos/push-config";
import { nativeRecoveryConfig, publicConfigBody } from "@/src/avisos/native-recovery";
import { consumeRateLimit } from "@/src/lib/rate-limit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const origin = new URL(request.url).origin, app = pushAppForOrigin(origin);
  const headers = { "Cache-Control": "private, no-store" };
  if (!app || request.headers.get("origin") !== origin || request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ ok: false }, { status: 403, headers });
  try {
    const actor = await requirePushActor(request);
    const allowed = await consumeRateLimit({ scope: "avisos-native-recovery", subject: actor.organizationId + ":" + actor.userId, limit: 3, windowSeconds: 300 });
    if (!allowed.allowed) return NextResponse.json({ ok: false }, { status: 429, headers });
    const response = await fetch(`https://api.onesignal.com/sync/${app.appId}/web?callback=monitoriaNativeRecovery`, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok || Number(response.headers.get("content-length") ?? 0) > 65536) throw Error("configuration_unavailable");
    const raw = await response.text();
    const config = nativeRecoveryConfig(publicConfigBody(raw), origin);
    return NextResponse.json({ ok: true, ...config }, { headers });
  } catch { return NextResponse.json({ ok: false, error: "push_provider_configuration_unavailable" }, { status: 503, headers }); }
}
