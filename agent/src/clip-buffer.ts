import type { ClipUploadRequest } from "./types.js";
import {
  acquireTimeline,
  releaseTimeline,
  type CameraTimeline,
  type TimelineBuiltClip,
} from "./v102/timeline.js";

export type BuiltClip = TimelineBuiltClip;

/**
 * 1.0.2: compatibilidade de interface com o serviço antigo, mas sem abrir uma
 * segunda conexão RTSP. O EventMonitor e o clip buffer recebem a mesma
 * CameraTimeline do registry e apenas mantêm referências independentes.
 */
export class CircularClipBuffer {
  private timeline: CameraTimeline | null = null;
  private stopped = false;

  constructor(private readonly options: {
    cameraId: string;
    cameraName: string;
    ffmpegPath: string;
    rtspUrl: string;
    log: (message: string) => void;
  }) {}

  async start() {
    if (this.timeline || this.stopped) return;
    this.timeline = await acquireTimeline({
      ...this.options,
      captureIntervalSeconds: 1,
    });
    this.options.log(`Timeline compartilhada de vídeo ativa em "${this.options.cameraName}".`);
  }

  /**
   * Retorna a evidência de vídeo já preservada para um acontecimento.
   *
   * O runtime 1.0.2 consulta este método antes de montar um clipe novo. A
   * CameraTimeline já possui a implementação durável; este wrapper apenas
   * expõe a mesma operação na interface do CircularClipBuffer.
   *
   * Manter essa distinção é importante: quando o clipe vem da área de
   * evidência preservada, o service-runtime não pode apagar o diretório pai
   * como faz com os clipes temporários gerados sob %TEMP%.
   */
  async preservedClip(agentEventId: string) {
    if (!this.timeline) return null;
    return this.timeline.preservedClip(agentEventId);
  }

  async buildClip(request: ClipUploadRequest & { signal?: AbortSignal; claimToken?: string; agentEventId?: string }) {
    request.signal?.throwIfAborted();
    if (!this.timeline) throw new Error("A timeline de vídeo não está disponível.");
    const agentEventId = "agentEventId" in request ? request.agentEventId : undefined;
    if (agentEventId) {
      const preserved = await this.timeline.preservedClip(agentEventId);
      if (preserved) return preserved;
    }
    return this.timeline.buildClip({
      signal: request.signal,
      requestId: request.requestId,
      eventId: request.eventId,
      clipStartsAt: request.clipStartsAt,
      clipEndsAt: request.clipEndsAt,
      durationSeconds: request.durationSeconds,
    });
  }

  async removePreservedClip(agentEventId: string) {
    await this.timeline?.removePreservedClip(agentEventId);
  }

  reconnectCount() { return this.timeline?.reconnectCount() ?? 0; }

  async diskStats() {
    return this.timeline?.diskStats() ?? null;
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timeline) await releaseTimeline(this.options.cameraId, this.timeline);
    this.timeline = null;
  }
}
