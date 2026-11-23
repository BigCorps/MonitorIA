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

function supportsTransportFallback(): boolean {
  const version = getReportedRuntimeVersion();
  return version === "1.0.6" || version === "1.0.7";
}

export function parseCameraSource(value: string): URL | null {
  try {
    const url = new URL(value);
    if (!url.hostname || /[\s\\]/.test(value) || url.hash) return null;
    if (url.protocol === "rtsp:") return url;
    if (getReportedRuntimeVersion() !== "1.0.7") return null;
    if ((url.protocol === "rtmp:" || url.protocol === "rtmps:") &&
        url.pathname.split("/").filter(Boolean).length >= 2) return url;
  } catch {
    // The caller reports a fixed diagnostic without echoing the address.
  }
  return null;
}

export function isRtmpSource(value: string): boolean {
  return /^rtmps?:\/\//i.test(value);
}

function rtspKey(rtspUrl: string): string {
  return createHash("sha256").update(rtspUrl).digest("hex");
}

export function rtspTransportOrder(rtspUrl: string): RtspTransport[] {
  if (!supportsTransportFallback()) return ["tcp"];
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
  if (!supportsTransportFallback()) return;
  if (learned.size >= MAX_LEARNED) learned.delete(learned.keys().next().value!);
  learned.set(rtspKey(rtspUrl), transport);
}

/** Single negotiated transport for runtime (never the error-prone tcp+udp mask). */
export function ffmpegRtspTransportArgs(rtspUrl = "", forced?: RtspTransport): string[] {
  if (getReportedRuntimeVersion() === "1.0.7" && isRtmpSource(rtspUrl)) {
    if (/^rtmps:/i.test(rtspUrl)) {
      return ["-protocol_whitelist", "rtmps,tls,tcp", "-tls_verify", "1", "-verifyhost", new URL(rtspUrl).hostname];
    }
    return ["-protocol_whitelist", "rtmp,tcp"];
  }
  if (!supportsTransportFallback()) return ["-rtsp_transport", "tcp"];
  return ["-rtsp_transport", forced ?? rtspTransportOrder(rtspUrl)[0]!];
}
