import { candidatesFor } from "./catalog.js";
import { isLikelySameVisualStream } from "./frame-fingerprint.js";
import type { DiscoveryResult } from "./index.js";
import type { RtspCandidate, StreamValidationResult } from "./types.js";

type Stream = DiscoveryResult["streams"][number];

export function numberedStream(source: string | URL) {
  const url = typeof source === "string" ? URL.parse(source) : source;
  if (!url || url.protocol !== "rtsp:") return null;
  const path = url.pathname.toLowerCase();
  const channel =
    path === "/cam/realmonitor" ? url.searchParams.get("channel") :
    path.match(/^\/streaming\/channels\/(\d+)0[12]$/)?.[1] ??
    path.match(/^\/preview_(\d+)_(?:main|sub)$/)?.[1];
  const number = Number(channel);
  if (!Number.isInteger(number) || number < 1 || number > 64) return null;
  const family = path.split(/\/\d+|_\d+/)[0];
  return { channel: number, key: `${url.hostname}:${url.port || 554}${family}:${number}` };
}

export function discoveryStreamKeys(rtspUrl: string, physicalChannels: boolean) {
  const url = new URL(rtspUrl);
  url.username = "";
  url.password = "";
  const numbered = physicalChannels ? numberedStream(url) : null;
  return numbered ? [url.toString(), numbered.key] : [url.toString()];
}

function sameImage(a: Stream, b: Stream) {
  return isLikelySameVisualStream(a.validation.frameFingerprint, b.validation.frameFingerprint);
}

function distinctChannels(streams: Stream[], channelOf: (stream: Stream) => number) {
  const accepted: Stream[] = [];
  for (const stream of streams) {
    const channel = channelOf(stream);
    if (accepted.some((other) => other.channel !== channel && sameImage(other, stream))) continue;
    if (accepted.some((other) => other.rtspUrl === stream.rtspUrl)) continue;
    accepted.push({ ...stream, channel });
  }
  return accepted;
}

export async function scanPhysicalChannels(options: {
  result: DiscoveryResult;
  channels: number[];
  ports: number[];
  probe: (
    candidate: RtspCandidate,
    port: number,
    channel: number,
  ) => Promise<Pick<Stream, "rtspUrl" | "validation">>;
}) {
  const { result, ports, probe } = options;
  const requested = [...new Set(options.channels)].sort((a, b) => a - b);
  const onvif = result.streams.filter((stream) => stream.validation.success);
  const physicalNumber = (stream: Stream) => numberedStream(stream.rtspUrl)?.channel;
  const numberedOnvif = distinctChannels(
    onvif.filter((stream) => physicalNumber(stream) !== undefined),
    (stream) => physicalNumber(stream)!,
  );
  const accepted = [...numberedOnvif];
  const candidates = candidatesFor({ vendor: result.vendor, includeGeneric: false })
    .filter((candidate) => /\{channel2?\}/.test(candidate.pathTemplate));
  const authFailures = new Map<number, number>();
  const nonRtspPorts = new Set<number>();
  let lastFailure: StreamValidationResult | undefined;
  let preferredPort = numberedOnvif[0]?.port;

  for (const channel of requested) {
    if (accepted.some((stream) => stream.channel === channel)) continue;
    const orderedPorts = preferredPort === undefined ? ports : [preferredPort];
    channelSearch: for (const port of orderedPorts) {
      for (const candidate of candidates) {
        if (nonRtspPorts.has(port) || (authFailures.get(port) ?? 0) >= 2) break;
        const attempt = await probe(candidate, port, channel);
        if (!attempt.validation.success) {
          lastFailure = attempt.validation;
          if (attempt.validation.rtspStatus === 401 || attempt.validation.rtspStatus === 403) {
            authFailures.set(port, (authFailures.get(port) ?? 0) + 1);
          }
          if (attempt.validation.rtspStatus === 0) nonRtspPorts.add(port);
          continue;
        }
        preferredPort = port;
        const stream: Stream = {
          ...attempt,
          displayPath: candidate.pathTemplate,
          port,
          stream: candidate.stream,
          level: candidate.validationLevel,
          profileToken: null,
          channel,
          sourceKey: null,
        };
        if (accepted.some((other) => sameImage(other, stream))) continue;
        accepted.push(stream);
        break channelSearch;
      }
    }
  }

  if (accepted.length) {
    // A profile without a physical number can contribute a better rendition
    // only when it can be tied to an image already validated at a known channel.
    for (const stream of onvif) {
      if (physicalNumber(stream) !== undefined) continue;
      const matches = new Set(accepted.filter((other) => sameImage(other, stream)).map((other) => other.channel));
      if (matches.size === 1 && !accepted.some((other) => other.rtspUrl === stream.rtspUrl)) {
        accepted.push({ ...stream, channel: [...matches][0]! });
      }
    }
    return { streams: accepted, failure: null };
  }

  // Devices using a private ONVIF URL format may still have usable sources.
  // Use source-token order rather than the order of the firmware's response.
  const bySource = (stream: Stream) => stream.sourceKey ?? stream.rtspUrl;
  const keys = [...new Set(result.streams.map(bySource))].sort();
  const ordered = [...onvif].sort((a, b) => keys.indexOf(bySource(a)) - keys.indexOf(bySource(b)));
  const streams = distinctChannels(ordered, (stream) => keys.indexOf(bySource(stream)) + 1);
  const rejected = [...authFailures.values()].some((count) => count >= 2);
  const failure = rejected ? {
    code: "unauthorized",
    message: "A câmera recusou as credenciais ou o perfil de vídeo.",
  } : lastFailure ? {
    code: lastFailure.errorCode ?? "no_stream",
    message: lastFailure.errorMessage ?? "A câmera não entregou uma imagem válida.",
  } : null;
  return { streams, failure: streams.length ? null : failure };
}
