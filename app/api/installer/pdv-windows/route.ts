import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import { hasSyndataAssistedSetup, syndataPilotDownloadUrl } from "@/src/lib/syndata-pilot-setup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
  const user = await getAuthenticatedUser();
  if (!user) return NextResponse.json({ok:false},{status:401,headers});
  const org = await getCurrentOrganization(user.id);
  if (!org || !["owner","admin"].includes(org.role) || !await hasSyndataAssistedSetup(org.id))
    return NextResponse.json({ok:false},{status:403,headers});
  const url = syndataPilotDownloadUrl();
  if (!url) return NextResponse.json({ok:false,error:"installer_not_published"},{status:503,headers});
  return NextResponse.redirect(url,{status:307,headers});
}
