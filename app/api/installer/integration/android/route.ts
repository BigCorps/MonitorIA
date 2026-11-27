import { NextResponse } from "next/server";
import { getIntegrationWindowsInstaller } from "@/src/lib/integration-installer";

import { integrationAndroidInstallerUrl } from "@/src/lib/integration-installer-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const result = await getIntegrationWindowsInstaller();
  const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
  if (result.status === "available") {
    return NextResponse.redirect(integrationAndroidInstallerUrl(), { status: 307, headers });
  }
  const status = result.status === "authentication_required" ? 401
    : result.status === "integration_required" ? 403 : 503;
  return NextResponse.json({ ok: false, error: result.status }, { status, headers });
}
