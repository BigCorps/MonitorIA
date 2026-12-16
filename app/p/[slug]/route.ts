import { NextRequest, NextResponse } from "next/server";
import { partnerHub } from "@/src/partners/monitoria-partner";
import { partnerCookie, partnerCodePattern, partnerSlugPattern, referralAttributionEnabled } from "@/src/partners/partner-gate";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const target = new URL("/", process.env.VERCEL_ENV === "production" ? "https://monitoria.cam" : request.nextUrl.origin);
  const result = NextResponse.redirect(target, 307);
  result.headers.set("Cache-Control", "private, no-store");
  if (!referralAttributionEnabled()) return result;
  const { slug } = await params;
  if (!partnerSlugPattern.test(slug) || partnerCodePattern.test(request.cookies.get(partnerCookie)?.value ?? "")) return result;
  try {
    const hub = partnerHub();
    if (!hub) return result;
    const { data, error } = await hub.rpc("monitoria_partner_link", { p_slug: slug }).abortSignal(AbortSignal.timeout(2500));
    if (!error && typeof data === "string" && partnerCodePattern.test(data)) {
      result.cookies.set(partnerCookie, data, { secure: process.env.NODE_ENV === "production", httpOnly: true, sameSite: "lax", path: "/", maxAge: 30 * 86400 });
    }
  } catch { /* A hub outage must never block the landing. */ }
  return result;
}
