import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@/src/lib/supabase/server";
import { vipLeadAuthOrigin } from "@/src/lib/vip-lead-auth";
import { normalizeNextPath } from "@/src/lib/auth";
import { protectEntryDestination } from "@/src/protect/entry";
import { AUTH_CANONICAL_ORIGIN } from "@/src/lib/auth-origin";
import { protectPreviewAuthOrigin } from "@/src/protect/installation";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  const next = normalizeNextPath(searchParams.get("next"));

  if (tokenHash && type) {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    if (!error) {
      const protect = await protectEntryDestination(supabase, next);
      const path = protect ?? next;
      const origin = (path === "/protect/start" || path === "/protect/central")
        ? process.env.VERCEL_ENV === "production"
          ? AUTH_CANONICAL_ORIGIN
          : protectPreviewAuthOrigin("/protect/start") ?? request.url
        : (await vipLeadAuthOrigin(next, searchParams.get("lead_product"))) ?? request.url;
      return NextResponse.redirect(new URL(path, origin));
    }
  }

  return NextResponse.redirect(new URL("/auth/error", request.url));
}
