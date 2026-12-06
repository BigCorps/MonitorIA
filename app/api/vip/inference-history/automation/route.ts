import { NextResponse } from "next/server";
import { getPausedHistoryPilot, historyDeploymentAllowed } from "@/src/inference-lab/access";
import { sealHistoricalPart, verifyHistoryProof } from "@/src/inference-lab/automation";
import { readHistoricalEvidence } from "@/src/inference-lab/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const denied = () => NextResponse.json({ error: "history_unavailable" }, { status: 404, headers });

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (process.env.VERCEL_ENV !== "preview" || !historyDeploymentAllowed(url.origin)) return denied();
  const proof = verifyHistoryProof(url, process.env.MONITORIA_INFERENCE_AUTOMATION_GRANT,
    Math.floor(Date.now() / 1000), request.headers.get("authorization"),
    process.env.MONITORIA_INFERENCE_AUTOMATION_ALLOW_SIGNED_QUERY === "1");
  if (!proof) return denied();
  try {
    const scope = await getPausedHistoryPilot();
    if (!scope) return denied();
    const evidence = await readHistoricalEvidence(scope.id, proof.eventId, proof.part);
    if (!evidence) return denied();
    const { item, expectedFrames, readErrors, integrityErrors } = evidence;
    const content = proof.part === "all" || proof.part === "0" ? item : { eventId: item.eventId, frames: item.frames };
    const packet = { organizationId: scope.id, part: proof.part, expectedFrames, readErrors, integrityErrors, item: content };
    return new NextResponse(sealHistoricalPart(packet, proof), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  } catch {
    return NextResponse.json({ error: "recovery_unavailable" }, { status: 503, headers });
  }
}
