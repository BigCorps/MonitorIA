import { NextResponse } from "next/server";
import { getPausedHistoryPilot, historyDeploymentAllowed } from "@/src/inference-lab/access";
import { sealHistoricalPart, verifyHistoryProof } from "@/src/inference-lab/automation";
import { HISTORY_CLIP_CHUNK_BYTES, readHistoricalEvidence, readHistoryClipChunk, signHistoryStationAssets } from "@/src/inference-lab/history";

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
    const video = proof.part.startsWith("clip-");
    const evidence = await readHistoricalEvidence(scope.id, proof.eventId, video || proof.part === "station" ? "0" : proof.part);
    if (!evidence) return denied();
    const { item, expectedFrames, readErrors, integrityErrors, clipSource } = evidence;
    if (proof.part === "station") {
      const station = await signHistoryStationAssets(evidence, proof.grantExpiresAt);
      if (!station) return denied();
      const packet = { organizationId: scope.id, part: proof.part, ...station };
      return new NextResponse(sealHistoricalPart(packet, proof), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    }
    if (video) {
      if (!clipSource) return denied();
      const chunk = await readHistoryClipChunk(clipSource, Number(proof.part.slice(5)));
      if (!chunk) return denied();
      const packet = { organizationId: scope.id, part: proof.part, item: { eventId: item.eventId }, chunk };
      return new NextResponse(sealHistoricalPart(packet, proof), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
    }
    const content = proof.part === "all" || proof.part === "0" ? item : { eventId: item.eventId, frames: item.frames };
    const clipTransfer = clipSource ? { bytes: clipSource.byte_size, chunkBytes: HISTORY_CLIP_CHUNK_BYTES } : null;
    const packet = { organizationId: scope.id, part: proof.part, expectedFrames, readErrors, integrityErrors, item: content, clipTransfer };
    return new NextResponse(sealHistoricalPart(packet, proof), { headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  } catch {
    return NextResponse.json({ error: "recovery_unavailable" }, { status: 503, headers });
  }
}
