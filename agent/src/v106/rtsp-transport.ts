/**
 * Agent 1.0.6: allow RTSP interleaved TCP first, then RTP over UDP.
 * The previous agents keep their original TCP-only behavior. FFmpeg
 * accepts a flag mask of transports separated by '+', and prefer_tcp
 * preserves existing working streams before trying UDP.
 */
import { getReportedRuntimeVersion } from "../v104/signer-state.js";

export function ffmpegRtspTransportArgs(): string[] {
  return getReportedRuntimeVersion() === "1.0.6"
    ? ["-rtsp_transport", "tcp+udp", "-rtsp_flags", "prefer_tcp"]
    : ["-rtsp_transport", "tcp"];
}
