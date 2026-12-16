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
  const previous = request.cookies.get(partnerCookie)?.value ?? "";
  if (!partnerSlugPattern.test(slug) || partnerCodePattern.test(previous)) return result;
  const unresolved = previous.startsWith("pending:") && partnerSlugPattern.test(previous.slice(8)) ? previous.slice(8) : null;
  if (unresolved && unresolved !== slug) return result; // preserve earliest unknown click for review
  const save = (reference: string) => result.cookies.set(partnerCookie,reference,{
    secure: process.env.NODE_ENV === "production",httpOnly:true,sameSite:"lax",path:"/",maxAge:30*86400,
  });
  try {
    const hub = partnerHub();
    if (!hub) throw new Error("hub_unavailable");
    // A fresh click on the same link can be confirmed now. An earlier
    // unresolved different link remains reserved for manual review.
    {
      const candidate = slug;
      const { data,error } = await hub.rpc("monitoria_partner_link",{p_slug:candidate}).abortSignal(AbortSignal.timeout(2500));
      if (error) throw error;
      if (typeof data==="string" && partnerCodePattern.test(data)) {save(data);return result;}
      if (data!==null) throw new Error("hub_response_invalid");
      if (candidate===unresolved) result.cookies.delete(partnerCookie);
    }
  } catch {
    // Keep the earliest unresolved visit for manual review, never credit an
    // unvalidated link or prevent a normal signup because of a hub outage.
    save("pending:"+(unresolved ?? slug));
  }
  return result;
}
