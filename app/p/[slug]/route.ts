import { NextRequest, NextResponse } from "next/server";
import { partnerHub } from "@/src/partners/monitoria-partner";
import { referralCookiePolicy, referralHostAllowed, referralLandingTarget, partnerCookieLifetime, partnerCodePattern, partnerSlugPattern, referralAttributionEnabled } from "@/src/partners/partner-gate";
import { openReferralCookie,sealReferralCookie,referralCookieFromHeader,ambiguousReferralCookie } from "@/src/partners/referral-cookie";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const url=new URL(request.url);
  const result=NextResponse.redirect(referralLandingTarget(url),307);
  result.headers.set("Cache-Control","private, no-store");
  if (!referralAttributionEnabled() || !referralHostAllowed(url.host) || (process.env.VERCEL_ENV==="production" && url.protocol!=="https:")) return result;
  const {slug}=await params;
  const policy=referralCookiePolicy();
  const now=Math.floor(Date.now()/1000);
  const cookieHeader=request.headers.get("cookie");
  if(ambiguousReferralCookie(cookieHeader,policy.name)) return result; // raw header: parsed cookies collapse duplicates
  const previous=openReferralCookie(referralCookieFromHeader(cookieHeader,policy.name),process.env,now);
  const reference=previous?.reference??"";
  if(!partnerSlugPattern.test(slug) || partnerCodePattern.test(reference)) return result;
  const unresolved=reference.startsWith("pending:")?reference.slice(8):null;
  const save=(ref:string,issuedAt:number)=>{
    const value=sealReferralCookie(ref,issuedAt);
    if(value) result.cookies.set(policy.name,value,{...policy.options,maxAge:partnerCookieLifetime-(now-issuedAt)});
  };
  // Missing signing key is a configuration failure, never store unsigned attribution.
  if(!sealReferralCookie("pending:"+slug,now)) return result;
  // Oldest unresolved click gets the first chance to be verified. A failed
  // lookup or inactive link cannot displace a later valid, confirmed link.
  let earliestUnknown: {slug:string;issuedAt:number}|null=null;
  for(const candidate of [...new Set(unresolved?[unresolved,slug]:[slug])]) {
    const issuedAt=candidate===unresolved&&previous?previous.issuedAt:now;
    try {
      const hub=partnerHub();
      if(!hub) throw new Error("hub_unavailable");
      const {data,error}=await hub.rpc("monitoria_partner_link",{p_slug:candidate}).abortSignal(AbortSignal.timeout(2500));
      if(error) throw error;
      if(typeof data==="string" && partnerCodePattern.test(data)){save(data,issuedAt);return result;}
      if(data!==null) throw new Error("hub_response_invalid");
    } catch {earliestUnknown??={slug:candidate,issuedAt};}
  }
  if(earliestUnknown) save("pending:"+earliestUnknown.slug,earliestUnknown.issuedAt);
  else if(previous) result.cookies.set(policy.name,"",{...policy.options,maxAge:0});
  return result;
}
