/**
 * RTSP transport negotiation, Agent 1.0.6 only.
 *
 * Some Yoosee/Jortan firmwares reply with UDP even when FFmpeg requested TCP.
 * Their reply produces "Nonmatching transport in server reply": the FFmpeg
 * tcp+udp mask does NOT recover from that response. Negotiate with a single
 * transport per process, retrying the other transport as a separate process.
 *
 * Prior Agent versions remain TCP only. No credentials are logged or persisted
 * by this module; the learned cache holds a SHA-256 digest of the local URI.
 */
import { createHash } from "node:crypto";
import { getReportedRuntimeVersion } from "../v104/signer-state.js";

export type RtspTransport = "tcp" | "udp";
const learned = new Map<string, RtspTransport>();
const MAX_LEARNED = 256;

function rtspKey(rtspUrl: string): string {
  return createHash("sha256").update(rtspUrl).digest("hex");
}

export function rtspTransportOrder(rtspUrl: string): RtspTransport[] {
  if (getReportedRuntimeVersion() !== "1.0.6") return ["tcp"];
  const known = learned.get(rtspKey(rtspUrl));
  if (known) return [known, known === "udp" ? "tcp" : "udp"];
  let preferUdp = false;
  try {
    const url = new URL(rtspUrl);
    preferUdp = /^\/onvif[12](?:\/|$)/i.test(url.pathname);
  } catch { /* A later URL/FFmpeg validation will report invalid addresses. */ }
  return preferUdp ? ["udp", "tcp"] : ["tcp", "udp"];
}

export function rememberRtspTransport(rtspUrl: string, transport: RtspTransport): void {
  if (getReportedRuntimeVersion() !== "1.0.6") return;
  if (learned.size >= MAX_LEARNED) learned.delete(learned.keys().next().value!);
  learned.set(rtspKey(rtspUrl), transport);
}

/** Single negotiated transport for runtime (never the error-prone tcp+udp mask). */
export function ffmpegRtspTransportArgs(rtspUrl = "", forced?: RtspTransport): string[] {
  if (getReportedRuntimeVersion() !== "1.0.6") return ["-rtsp_transport", "tcp"];
  return ["-rtsp_transport", forced ?? rtspTransportOrder(rtspUrl)[0]!];
}
