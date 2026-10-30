import { NextRequest, NextResponse } from "next/server";
import { POST as ingest } from "../../../../v2/cameras/[cameraId]/events/route";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
/** Existing ingestion owns authorization, entitlement, dedup and durable Storage ACK.
 * Android gets an explicit correlation receipt, never treats HTTP success alone as delivery. */
export async function POST(request: NextRequest, context: { params: Promise<{ cameraId: string }> }) {
  const clone = request.clone(); const reader = clone.body?.getReader();
  if (!reader) return NextResponse.json({ ok: false, error: "invalid_request" }, { status: 400 });
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) { const chunk = await reader.read(); if (chunk.done) break; size += chunk.value.length;
    if (size > 600_000) { void reader.cancel(); return NextResponse.json({ ok: false, error: "payload_too_large" }, { status: 413 }); }
    chunks.push(chunk.value);
  }
  let eventId: string;
  try { eventId = JSON.parse(Buffer.concat(chunks).toString("utf8")).eventId; }
  catch { return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 }); }
  if (typeof eventId !== "string" || !/^[a-f0-9-]{36}$/i.test(eventId)) return NextResponse.json({ ok: false, error: "invalid_event_id" }, { status: 400 });
  const response = await ingest(request, context);
  if (!response.ok) return response;
  const body = await response.json();
  if (body.ok !== true) return NextResponse.json(body, { status: response.status });
  const { cameraId } = await context.params;
  return NextResponse.json({ ...body, acceptedAgentEventId: eventId, acceptedCameraId: cameraId }, { status: response.status, headers: { "Cache-Control": "no-store" } });
}
