import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { runAdditionalOfficialPdvMonitoringCycle } from "@/src/pdv-legal/live-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization") ?? "";
  if (!secret || !supplied.startsWith("Bearer ")) return new NextResponse(null, { status: 401 });
  const left = Buffer.from(supplied.slice(7)), right = Buffer.from(secret);
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    return new NextResponse(null, { status: 401 });
  }
  try {
    const result = await runAdditionalOfficialPdvMonitoringCycle();
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ status: "unavailable", salesStored: 0 }, {
      status: 503, headers: { "Cache-Control": "no-store" },
    });
  }
}
