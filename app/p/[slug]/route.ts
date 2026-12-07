import { partnerPreviewEnabled } from "@/src/billing/commercial-preview-gates";
import { NextResponse } from "next/server";
import { partnerHub } from "@/src/partners/monitoria-partner";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const target = new URL("/", request.url);
  const result = NextResponse.redirect(target, 307);
  result.headers.set("Cache-Control", "no-store");
  if (!partnerPreviewEnabled()) return result;
  const { slug } = await params;
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(slug)) return result;
  const hub = partnerHub();
  if (!hub) return result;
  const { data, error } = await hub.rpc("monitoria_partner_link", { p_slug: slug });
  if (!error && typeof data === "string" && /^[a-f0-9]{24}$/.test(data)) {
    // A first-touch token is only a referral hint. It cannot enroll a partner or grant a discount.
    const cookie = request.headers.get("cookie") ?? "";
    if (!/(?:^|;\s*)monitoria_partner=[a-f0-9]{24}(?:;|$)/.test(cookie)) {
      result.cookies.set("monitoria_partner", data, {
        secure: process.env.NODE_ENV === "production", httpOnly: true, sameSite: "lax", path: "/", maxAge: 30 * 86400,
      });
    }
  }
  return result;
}
