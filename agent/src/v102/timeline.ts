import { createHash } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolvePaths } from "../paths.js";
import { sanitizeFfmpegError } from "../ffmpeg.js";
import { ffmpegRtspTransportArgs } from "../v106/rtsp-transport.js";
import { resolveFfprobe } from "../discovery/binaries.js";
import { MOTION_HEIGHT, MOTION_WIDTH } from "../motion.js";
import { shouldRestartStalledRtsp, v104RtspContinuityEnabled, RTSP_WATCHDOG_INTERVAL_MS } from "../v104/rtsp-continuity.js";
const MOTION_FRAME_BYTES = MOTION_WIDTH * MOTION_HEIGHT;
import type { CapturedFrame } from "../types.js";
import { beginRubiClosureJournal, rubiClosureEnabled } from "./rubi-closure-journal.js";
import { receiptHoldForEvidenceRoot } from "./receipt-evidence-hold.js";
import { GlobalVideoDiskBudget, protectVideoFiles } from "./disk-budget.js";
import {
  VIDEO_MAX_CLIP_BYTES,
  shouldPassthroughVideo,
  transcodeVideoArguments,
  type VideoProbe,
} from "./video-policy.js";

import { pinnedEventEnabled, allowPinnedRetry, shortPinnedCopy, pinnedVideoArgs } from "./pinned-copy.js";
import { probePinnedCadence } from "./pinned-cadence.js";

const SEGMENT_SECONDS = 3;
const KEEP_BUFFER_MS = 15 * 60_000;
/** Receipt-led video needs the full checkout window plus API sync delay.
 * Only the dedicated integration Agent keeps the longer source ring; disk
 * pressure still applies GlobalVideoDiskBudget's existing hard limits. */
function timelineRetentionMs(){
  // Ordinary Inference also needs closed source segments throughout its retry window.
  return process.env.MONITORIA_PDV_SALE_CLIPS_ENABLED==="true" ||
    (process.platform==="linux" && process.env.MONITORIA_ORDINARY_PROFILE_SYNC==="1")
    ?35*60_000:KEEP_BUFFER_MS;
}
const MIN_SEGMENT_BYTES = 188 * 4;

type Segment = { path: string; name: string; bytes: number; modifiedAt: number; startedAt: number };
export type TimelineRawFrame = { capturedAt: string; bytes: Uint8Array; generation?: number };
export type IntegrationTimelineFrame = TimelineRawFrame & { generation: number; monotonicMs: number };
export type TimelineEvidence = {
  source: "rtsp_timeline";
  segmentId: string;
  segmentStartedAt: string;
  sourceTimestamp: string;
  offsetMs: number;
  contentSha256: string;
};
export type TimelineCapturedFrame = CapturedFrame & { timeline: TimelineEvidence };

export type TimelineClipRequest = {
  requestId: string;
  eventId: string;
  clipStartsAt: string;
  clipEndsAt: string;
  durationSeconds: number;
};

export type TimelineBuiltClip = {
  path: string;
  byteSize: number;
  durationSeconds: number;
  generationMs: number;
  cpuTimeMs: number;
  segmentsUsed: number;
  transcoded: boolean;
  sourceBitrateKbps: number | null;
  outputBitrateKbps: number | null;
  segmentIds: string[];
};

type RunResult = { code: number; stdout: string; stderr: string };

function run(executable: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c) => { stdout += String(c); });
    child.stderr?.on("data", (c) => { stderr += String(c); });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.once("error", (e) => { clearTimeout(timer); reject(e); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error("A operação do FFmpeg excedeu o limite."));
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function safeId(value: string) { return value.replace(/[^a-zA-Z0-9-]/g, ""); }
function concatPath(value: string) { return value.replace(/\\/g, "/").replace(/'/g, "'\\''"); }


let evidenceWorkersActive = 0;
const evidenceWorkerWaiters: Array<() => void> = [];
const fiscalEvidenceWaiters: Array<() => void> = [];
let lastEvidenceWakeWasFiscal = false;

function evidenceConcurrency() {
  const configured = Number(process.env.MONITORIA_LOCAL_VIDEO_CONCURRENCY ?? "");
  if (Number.isFinite(configured) && configured > 0) return Math.max(1, Math.min(4, Math.floor(configured)));
  const cpus = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(2, Math.floor(cpus / 4) || 1));
}

async function acquireEvidenceWorker(fiscal = false) {
  const limit = evidenceConcurrency();
  if (evidenceWorkersActive >= limit) {
    // Receipt-led capture has a finite source ring. Give it the next free
    // slot, alternating with ordinary evidence if both queues have work.
    await new Promise<void>((resolve) => (fiscal ? fiscalEvidenceWaiters : evidenceWorkerWaiters).push(resolve));
  } else {
    evidenceWorkersActive += 1;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const useFiscal = fiscalEvidenceWaiters.length > 0 &&
      (!lastEvidenceWakeWasFiscal || evidenceWorkerWaiters.length === 0);
    const next = (useFiscal ? fiscalEvidenceWaiters : evidenceWorkerWaiters).shift();
    if (next) {
      // Hand the occupied slot directly to the next waiter. A new caller
      // cannot steal that reservation before the resumed worker increments it.
      lastEvidenceWakeWasFiscal = useFiscal;
      next();
    } else {
      evidenceWorkersActive = Math.max(0, evidenceWorkersActive - 1);
    }
  };
}

const managers = new Map<string, GlobalVideoDiskBudget>();
function managerFor(root: string) {
  let manager = managers.get(root);
  if (!manager) { manager = new GlobalVideoDiskBudget(root); managers.set(root, manager); }
  return manager;
}

export class CameraTimeline {
  private process: ChildProcess | null = null;
  private directory = "";
  private dataRoot = "";
  private videoRoot = "";
  private evidenceRoot = "";
  private stopped = false;
  private refs = 0;
  private pending = Buffer.alloc(0);
  private lastSampleAt = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private stderr = "";
  private consecutiveFailures = 0;
  private generation = 0;
  private launchedAtMs = 0;
  private lastFrameAtMs = 0;
  private rtspWatchdog: NodeJS.Timeout | null = null;
  private stalledKillPending = false;
  private reconnects = 0;
  private evidenceRecoveryBusy = false;
  private readonly subscribers = new Set<(frame: TimelineRawFrame) => void>();
  private readonly errorSubscribers = new Set<(error: Error) => void>();
  private readonly interruptionSubscribers = new Set<() => void>();
  private readonly integrationSubscribers = new Map<(frame: IntegrationTimelineFrame) => void, number>();
  private readonly integrationInterruptionSubscribers = new Set<() => void>();
  private integrationSize: {generation:number;width:number;height:number}|null = null;
  private integrationSegmentPrefix = "";

  constructor(private readonly options: {
    cameraId: string;
    cameraName: string;
    ffmpegPath: string;
    rtspUrl: string;
    captureIntervalSeconds: number;
    log: (message: string) => void;
  }) {}

  addRef() { this.refs += 1; }
  async release() { this.refs = Math.max(0, this.refs - 1); if (this.refs === 0) await this.stop(); }
  isRunning() { return !this.stopped && Boolean(this.process); }
  reconnectCount() { return this.reconnects; }
  /** Only v104 uses decoded-frame health; a live process is not video. */
  frameHealth(nowMs = Date.now()) {
    const receivingFrames = !this.stopped && Boolean(this.process) &&
      !this.stalledKillPending && this.lastFrameAtMs > 0 &&
      !shouldRestartStalledRtsp({
        nowMs, launchedAtMs: this.launchedAtMs,
        lastFrameAtMs: this.lastFrameAtMs,
        captureIntervalSeconds: this.options.captureIntervalSeconds,
      });
    return {
      receivingFrames,
      lastFrameAt: this.lastFrameAtMs > 0
        ? new Date(this.lastFrameAtMs).toISOString() : null,
      reconnects: this.reconnects,
    };
  }
  subscribe(callback: (frame: TimelineRawFrame) => void) { this.subscribers.add(callback); return () => this.subscribers.delete(callback); }
  onError(callback: (error: Error) => void) { this.errorSubscribers.add(callback); return () => this.errorSubscribers.delete(callback); }
  onInterrupted(callback: () => void) { this.interruptionSubscribers.add(callback); return () => this.interruptionSubscribers.delete(callback); }
  /** Separate opt-in consumer of already decoded pixels. Ordinary motion cadence
   * and the single camera connection remain unchanged. No async callback queue. */
  subscribeIntegration(callback:(frame:IntegrationTimelineFrame)=>void){this.integrationSubscribers.set(callback,-Infinity);return ()=>this.integrationSubscribers.delete(callback);}
  onIntegrationInterrupted(callback:()=>void){this.integrationInterruptionSubscribers.add(callback);return ()=>this.integrationInterruptionSubscribers.delete(callback);}
  async integrationSourceSize(){
    if(this.integrationSize?.generation===this.generation)return this.integrationSize;
    const generation=this.generation,segments=(await this.segments()).filter(s=>s.name.startsWith(this.integrationSegmentPrefix));
    const segment=segments.at(-2);if(!segment)return null;
    const release=protectVideoFiles([segment.path]);
    try{const p=await this.probe(segment);if(generation!==this.generation||!p.width||!p.height)return null;
      return this.integrationSize={generation,width:p.width,height:p.height};
    }finally{release();}
  }
  async buildIntegrationClip(request:TimelineClipRequest & {timeBudgetMs?:number}){
    if(!/^[a-f0-9-]{36}$/i.test(request.requestId)||request.eventId!==request.requestId||!Number.isFinite(request.durationSeconds)||request.durationSeconds<=0||request.durationSeconds>200)throw new Error("pdv_capture_invalid");
    // The old motion-driven diagnostic stays capped at 30s. An explicit
    // receipt-led clip may need bounded H.265-to-H.264 transcoding on Linux.
    const budget=request.timeBudgetMs===120000?120000:30000;
    const deadline=Date.now()+budget;let cancelled=false;
    let timer:NodeJS.Timeout|undefined,release:(()=>void)|undefined,releaseSources:(()=>void)|undefined;
    const startMs=Date.parse(request.clipStartsAt),endMs=Date.parse(request.clipEndsAt);
    try{
      // For explicit fiscal jobs, select and protect the closed source files
      // BEFORE waiting for a shared FFmpeg slot. The budget manager still
      // controls unprotected files; no extra copy or decoder is needed.
      const select=async()=>{
        const all=await this.waitForSegments(endMs-500);
        return all.filter(segment=>segment.modifiedAt>=startMs-5000&&segment.startedAt<=endMs+5000);
      };
      let selected:Segment[]|undefined;
      if(budget===120000){
        selected=await select();
        if(!selected.length)throw new Error("pdv_capture_no_segments");
        releaseSources=protectVideoFiles(selected.map(segment=>segment.path));
      }
      const acquisition=acquireEvidenceWorker(budget===120000).then(unlock=>{if(cancelled){unlock();throw new Error("pdv_capture_deadline");}return unlock;});
      release=await Promise.race([acquisition,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{cancelled=true;reject(new Error("pdv_capture_deadline"));},30000);})]).finally(()=>clearTimeout(timer));
      selected??=await select();
      if(!selected.length)throw new Error("pdv_capture_no_segments");
      return await this.buildClipFromSegments(request,selected,deadline,budget===120000);
    }catch(error){
      await rm(path.join(os.tmpdir(),"MonitorIA","clips",request.requestId),{recursive:true,force:true}).catch(()=>undefined);
      const code=error instanceof Error&&["pdv_capture_no_segments","pdv_capture_deadline"].includes(error.message)?error.message:"pdv_capture_failed";
      throw new Error(code);
    }finally{releaseSources?.();release?.();}
  }

  async start() {
    if (this.process || this.stopped) return;
    const layout = await resolvePaths();
    this.dataRoot = layout.root;
    this.videoRoot = path.join(layout.root, "clip-buffer");
    this.evidenceRoot = path.join(layout.root, "event-video-evidence", safeId(this.options.cameraId));
    this.directory = path.join(this.videoRoot, safeId(this.options.cameraId));
    await Promise.all([
      mkdir(this.directory, { recursive: true }),
      mkdir(this.evidenceRoot, { recursive: true }),
    ]);
    try {
      await managerFor(this.dataRoot).prune(Date.now() - timelineRetentionMs());
    } catch (error) {
      if (!v104RtspContinuityEnabled()) throw error;
      this.options.log(`Limpeza local de vídeos adiada; a câmera seguirá monitorando: ${error instanceof Error ? error.message : String(error)}`);
    }
    void this.recoverPreservedEvidence();
    this.spawn();
    if (v104RtspContinuityEnabled()) {
      this.rtspWatchdog = setInterval(
        () => this.checkFrameContinuity(),
        RTSP_WATCHDOG_INTERVAL_MS,
      );
      this.rtspWatchdog.unref?.();
    }
    this.pruneTimer = setInterval(() => {
      const cleanup = managerFor(this.dataRoot).prune(Date.now() - timelineRetentionMs());
      if (v104RtspContinuityEnabled()) {
        void cleanup.catch((error) => {
          this.options.log(`Limpeza local de vídeos adiada; capturas mantidas: ${error instanceof Error ? error.message : String(error)}`);
        });
      } else {
        void cleanup;
      }
      void this.recoverPreservedEvidence();
    }, 60_000);
  }

  private checkFrameContinuity(nowMs = Date.now()) {
    if (!v104RtspContinuityEnabled()) return;
    const child = this.process;
    if (!child || this.stopped || this.stalledKillPending || !shouldRestartStalledRtsp({
      nowMs, launchedAtMs: this.launchedAtMs,
      lastFrameAtMs: this.lastFrameAtMs,
      captureIntervalSeconds: this.options.captureIntervalSeconds,
    })) return;
    this.stalledKillPending = true;
    this.options.log(`Timeline de "${this.options.cameraName}" sem quadros RTSP; reiniciando somente o decodificador desta câmera.`);
    child.kill();
    // SIGTERM may not close a hung decoder. Only the close handler schedules
    // the next spawn, so there cannot be two decoders for one timeline.
    const force = setTimeout(() => {
      if (!this.stopped && this.process === child) child.kill("SIGKILL");
    }, 5_000);
    force.unref?.();
  }

  private spawn() {
    if (this.stopped || this.process) return;
    const prefix = `${Date.now()}-%06d.ts`;
    this.integrationSegmentPrefix=prefix.split("%")[0]!;
    const output = path.join(this.directory, prefix);

    // The existing muxer reports completed segments through a separate
    // pipe only for the configured Rubi pair. These are close observations,
    // not independent civil timestamps. No second RTSP connection/decoder.
    const journal = rubiClosureEnabled(this.options.cameraId)
      ? beginRubiClosureJournal({cameraId:this.options.cameraId,directory:this.directory,
          prefix:this.integrationSegmentPrefix,protect:protectVideoFiles,
          report:()=>this.options.log("Observação privada de fechamento Rubi interrompida; sem prova civil.")})
      : null;

    // Um único input RTSP produz dois outputs: raw gray para movimento e
    // segmentos H.264/H.265 originais para a timeline. Não existe filtro fps:
    // o throttle é pelo relógio local, corrigindo repetição/congelamento da 1.0.1.
    const args = [
      "-hide_banner", "-loglevel", "warning", ...ffmpegRtspTransportArgs(this.options.rtspUrl), "-i", this.options.rtspUrl,
      "-map", "0:v:0", "-an",
      "-vf", `scale=${MOTION_WIDTH}:${MOTION_HEIGHT}:force_original_aspect_ratio=decrease,pad=${MOTION_WIDTH}:${MOTION_HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,format=gray`,
      "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1",
      "-map", "0:v:0", "-an", "-c:v", "copy",
      "-f", "segment", "-segment_time", String(SEGMENT_SECONDS), "-segment_format", "mpegts",
      "-reset_timestamps", "1",
      ...(journal ? ["-segment_list_type","csv","-segment_list","pipe:3"] : []),
      "-y", output,
    ];

    const child = spawn(this.options.ffmpegPath, args, {
      stdio: journal ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    if (journal) {
      const csv = child.stdio[3];
      if (csv) {
        csv.on("data",(chunk:Buffer)=>journal.ingest(chunk));
        csv.on("error",()=>journal.fail());
        csv.on("end",()=>{void journal.finish();});
      } else journal.fail();
      child.once("close",()=>{void journal.finish();});
    }
    this.process = child;
    this.stderr = "";
    this.pending = Buffer.alloc(0);
    this.generation += 1;
    this.launchedAtMs = Date.now();
    this.lastFrameAtMs = 0;
    this.stalledKillPending = false;

    child.stdout?.on("data", (chunk: Buffer) => {
      this.pending = Buffer.concat([this.pending, chunk]);
      while (this.pending.length >= MOTION_FRAME_BYTES) {
        if (v104RtspContinuityEnabled()) {
          this.lastFrameAtMs = Date.now();
          // Do not call a stalled decoder healthy merely because its PID
          // stayed alive for twenty seconds. Require actual decoded video.
          this.consecutiveFailures = 0;
        }
        const frame = Buffer.from(this.pending.subarray(0, MOTION_FRAME_BYTES));
        this.pending = this.pending.subarray(MOTION_FRAME_BYTES);
        const sampleAt = Date.now();
        if(this.integrationSubscribers.size){
          const monotonicMs=performance.now();
          for(const [subscriber,last] of this.integrationSubscribers){
            if(monotonicMs-last<250)continue;
            this.integrationSubscribers.set(subscriber,monotonicMs);
            try{subscriber({capturedAt:new Date(sampleAt).toISOString(),bytes:new Uint8Array(frame),generation:this.generation,monotonicMs});}catch{/* Optional consumer never interrupts the camera. */}
          }
        }
        const intervalMs = Math.max(200, this.options.captureIntervalSeconds * 1000);
        if (sampleAt - this.lastSampleAt < intervalMs) continue;
        this.lastSampleAt = sampleAt;
        const item: TimelineRawFrame = { capturedAt: new Date(sampleAt).toISOString(), bytes: new Uint8Array(frame),
          ...(v104RtspContinuityEnabled() ? { generation: this.generation } : {}) };
        for (const subscriber of this.subscribers) {
          try { subscriber(item); } catch { /* um consumidor não derruba a timeline */ }
        }
      }
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => { this.stderr = `${this.stderr}${String(chunk)}`.slice(-4000); });
    child.once("error", (error) => { this.stderr = error.message; });
    child.once("close", () => {
      if (this.process === child) this.process = null;
      for(const subscriber of this.integrationInterruptionSubscribers){try{subscriber();}catch{/* isolated */}}
      if (this.stopped) return;
      if (v104RtspContinuityEnabled()) {
        // Close pending motion on the last real frame even if the camera
        // never reconnects. No false Aviso is synthesized for missing video.
        for (const subscriber of this.interruptionSubscribers) {
          try { subscriber(); } catch { /* one detector never stops reconnect */ }
        }
      }
      this.reconnects += 1;
      this.consecutiveFailures += 1;
      const detail = sanitizeFfmpegError(this.stderr) || "stream interrompido";
      this.options.log(`Timeline de "${this.options.cameraName}" interrompida: ${detail}. Reconectando.`);
      if (this.consecutiveFailures >= 3) {
        const error = new Error(detail);
        for (const subscriber of this.errorSubscribers) subscriber(error);
      }
      this.restartTimer = setTimeout(() => this.spawn(), Math.min(15_000, 2_000 * this.consecutiveFailures));
    });

    // Preserve the already homologated 1.0.3 behavior. In 1.0.4 a PID
    // without decoded frames is never considered evidence of recovery.
    if (!v104RtspContinuityEnabled()) setTimeout(() => {
      if (this.process === child && !this.stopped) this.consecutiveFailures = 0;
    }, 20_000).unref?.();
  }

  private async segments(): Promise<Segment[]> {
    if (!this.directory) return [];
    let entries;
    try { entries = await readdir(this.directory, { withFileTypes: true }); }
    catch { return []; }
    const result: Segment[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      const full = path.join(this.directory, entry.name);
      try {
        const s = await stat(full);
        if (s.size < MIN_SEGMENT_BYTES || Date.now() - s.mtimeMs < 400) continue;
        result.push({
          path: full,
          name: entry.name,
          bytes: s.size,
          modifiedAt: s.mtimeMs,
          startedAt: s.mtimeMs - SEGMENT_SECONDS * 1000,
        });
      } catch { /* finalizando */ }
    }
    return result.sort((a, b) => a.modifiedAt - b.modifiedAt);
  }

  private async waitForSegments(targetMs: number) {
    const deadline = Date.now() + 5_000;
    let all: Segment[] = [];
    do {
      all = await this.segments();
      if (all.some((s) => targetMs >= s.startedAt - 1500 && targetMs <= s.modifiedAt + 1500)) return all;
      await new Promise((resolve) => setTimeout(resolve, 250));
    } while (Date.now() < deadline);
    return all;
  }

  async captureAt(targetAt: string, options: { maxWidth?: number; quality?: number; prefix?: string } = {}): Promise<TimelineCapturedFrame> {
    const targetMs = Date.parse(targetAt);
    const segments = await this.waitForSegments(targetMs);
    if (!segments.length) throw new Error("A timeline local ainda não possui segmento para a evidência.");

    const segment = [...segments].sort((a, b) => {
      const amid = (a.startedAt + a.modifiedAt) / 2;
      const bmid = (b.startedAt + b.modifiedAt) / 2;
      return Math.abs(amid - targetMs) - Math.abs(bmid - targetMs);
    })[0]!;

    const offsetMs = Math.max(0, Math.min(SEGMENT_SECONDS * 1000 - 50, targetMs - segment.startedAt));
    // Frames selecionados para um acontecimento nascem no diretório durável
    // do Agent, não no TEMP do sistema. Se o processo/reboot acontecer no
    // meio do commit da fila, o recovery.json continua apontando para uma
    // origem que sobrevive à reinicialização.
    const directory = path.join(
      this.dataRoot || (await resolvePaths()).root,
      "pending-event-frames",
      safeId(this.options.cameraId),
    );
    await mkdir(directory, { recursive: true });
    const safePrefix = String(options.prefix ?? "timeline").replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80);
    const output = path.join(directory, `${safeId(this.options.cameraId)}-${safePrefix}-${Date.now()}.jpg`);
    const maxWidth = Math.max(320, Math.min(1920, Math.floor(options.maxWidth ?? 1280)));
    const quality = Math.max(2, Math.min(12, Math.floor(options.quality ?? 3)));

    const releaseSegment = protectVideoFiles([segment.path]);
    let result: RunResult;
    let s;
    let bytes: Buffer;
    try {
      result = await run(this.options.ffmpegPath, [
        "-hide_banner", "-loglevel", "error", "-ss", (offsetMs / 1000).toFixed(3),
        "-i", segment.path, "-map", "0:v:0", "-frames:v", "1", "-an",
        // O MJPEG exige faixa JPEG/full-range. Alguns builds recentes do
        // FFmpeg recusam YUV limitado com EINVAL ("Non full-range YUV is
        // non-standard"). O pixel format yuv420p continua sendo tratado como
        // faixa limitada por alguns builds do encoder MJPEG mesmo com
        // color_range=pc. yuvj420p é o formato JPEG full-range explícito e
        // evita o EINVAL observado no FFmpeg distribuído no Windows.
        "-vf", `scale=${maxWidth}:-2:force_original_aspect_ratio=decrease:out_range=full,format=yuvj420p`,
        "-c:v", "mjpeg", "-color_range", "pc",
        "-q:v", String(quality), "-update", "1", "-y", output,
      ], 20_000);

      if (result.code !== 0) throw new Error(sanitizeFfmpegError(result.stderr) || "Falha ao extrair evidência da timeline.");
      s = await stat(output);
      if (s.size < 1024) throw new Error("A evidência extraída ficou vazia.");
      bytes = await readFile(output);
    } finally {
      releaseSegment();
    }
    const sha = createHash("sha256").update(bytes).digest("hex");

    return {
      path: output,
      width: null,
      height: null,
      byteSize: s.size,
      capturedAt: new Date(targetMs).toISOString(),
      timeline: {
        source: "rtsp_timeline",
        segmentId: segment.name,
        segmentStartedAt: new Date(segment.startedAt).toISOString(),
        sourceTimestamp: new Date(targetMs).toISOString(),
        offsetMs: Math.round(offsetMs),
        contentSha256: sha,
      },
    };
  }

  private async probe(segment: Segment): Promise<VideoProbe> {
    try {
      const ffprobe = await resolveFfprobe();
      const result = await run(ffprobe, [
        "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=codec_name,width,height,avg_frame_rate,bit_rate",
        "-of", "json", segment.path,
      ], 10_000);
      if (result.code !== 0) throw new Error(result.stderr);
      const stream = JSON.parse(result.stdout)?.streams?.[0] ?? {};
const [num = 0, den = 1] = String(stream.avg_frame_rate ?? "0/1").split("/").map(Number);
const fps = den ? num / den : null;
      return {
        codec: stream.codec_name ? String(stream.codec_name).toLowerCase() : null,
        width: Number.isFinite(Number(stream.width)) ? Number(stream.width) : null,
        height: Number.isFinite(Number(stream.height)) ? Number(stream.height) : null,
        fps: Number.isFinite(fps) ? fps : null,
        bitrateKbps: Number.isFinite(Number(stream.bit_rate)) && Number(stream.bit_rate) > 0
          ? Number(stream.bit_rate) / 1000 : null,
      };
    } catch {
      return { codec: null, width: null, height: null, fps: null, bitrateKbps: null };
    }
  }

  // A saved segment can retain the nominal 3 s start when its predecessor
  // is only found later. Check at most one ambiguous join per pinned clip.
  // PTS reset at each TS. Use only deltas within this file, never absolute
  // PTS or an inferred offset spanning different files.
  private async pinnedJoinMatches(s: Segment, elapsedMs: number): Promise<boolean> {
    if (!Number.isSafeInteger(s.bytes) || s.bytes < MIN_SEGMENT_BYTES ||
        s.bytes > 8 * 1024 ** 2 || s.bytes % 188 || elapsedMs <= 0 || elapsedMs > 10_000) return false;
    try {
      const probe = await resolveFfprobe();
      const result = await run(probe, [
        "-v", "error", "-threads", "1", "-err_detect", "explode", "-protocol_whitelist", "file",
        "-f", "mpegts", "-select_streams", "v:0", "-show_frames",
        "-show_entries", "frame=key_frame,pts_time", "-of", "json", s.path,
      ], 15_000);
      if (result.code !== 0 || result.stderr.trim() || result.stdout.length > 256 * 1024) return false;
      const frames: unknown = JSON.parse(result.stdout)?.frames;
      if (!Array.isArray(frames) || frames.length < 12 || frames.length > 600 ||
          frames[0]?.key_frame !== 1) return false;
      const times = frames.map(frame => typeof frame?.pts_time === "string" && frame.pts_time.trim()
        ? Number(frame.pts_time) * 1000 : NaN);
      if (!times.every(Number.isFinite)) return false;
      const steps = times.slice(1).map((time,i) => time - times[i]!).sort((a,b) => a-b);
      const typical = steps[Math.floor(steps.length / 2)]!;
      if (typical < 10 || typical > 100 || steps[0]! <= 0 ||
          steps.at(-1)! > 1.75 * typical) return false;
      // The final frame often has no duration in MPEG-TS. Estimate one
      // frame from this segment and allow less than a frame of clock jitter.
      const span = times.at(-1)! - times[0]! + typical;
      return Math.abs(span - elapsedMs) <= Math.min(50, typical * 0.8);
    } catch {
      return false;
    }
  }

  // The concat demuxer packs its inputs back-to-back. If a segment is
  // missing, the *next* event can otherwise make an 18 s MP4 look complete.
  // Retain only the continuous run covering the requested, half-open window.
  // Call while the original set is still protected by protectVideoFiles().
  private async ordinaryClipWindow(request: TimelineClipRequest, selected: Segment[], fromEarlyPins: boolean): Promise<Segment[]> {
    const start = Date.parse(request.clipStartsAt);
    const end = start + request.durationSeconds * 1000;
    const declaredEnd = Date.parse(request.clipEndsAt);
    const gap = () => new Error("clip_incomplete_coverage: ordinary_segment_gap");
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(declaredEnd) ||
        end <= start || declaredEnd <= start || Math.abs(end - declaredEnd) >= 1000) throw gap();
    const ordered = [...selected].sort((a, b) => a.modifiedAt - b.modifiedAt);
    const first = ordered.findIndex(s => s.modifiedAt > start);
    if (first < 0) throw gap();
    const id = (s: Segment) => /^(\d{13})-(\d{6,})\.ts$/i.exec(s.name);
    let checkedJoin = false;
    const window: Segment[] = [];
    for (let i = first; i < ordered.length; i++) {
      let s = ordered[i]!;
      if (!Number.isFinite(s.startedAt) || !Number.isFinite(s.modifiedAt) || s.modifiedAt <= s.startedAt) throw gap();
      const current = id(s);
      if (!current) throw gap();
      const prev = ordered[i - 1];
      const prior = prev && id(prev);
      const consecutive = prior && current && prior[1] === current[1] && Number(prior[2]) + 1 === Number(current[2]);
      if (i === first) {
        // If the predecessor was dropped before this visit, V103 may have
        // assigned a nominal 3 s offset to a longer GOP. Probe only this
        // ambiguous boundary, never the entire ring.
        if (current && Number(current[2]) > 0 && !consecutive) {
          const probe = await resolveFfprobe();
          const r = await run(probe, ["-v","error","-select_streams","v:0","-show_entries","stream=duration",
            "-of","default=noprint_wrappers=1:nokey=1",s.path], 15_000);
          const durations = r.stdout.trim().split(/\s+/).map(Number);
          const seconds = durations[0]!;
          if (r.code !== 0 || !Number.isFinite(seconds) || seconds <= 0 ||
              seconds > 120 || !durations.every(d => d === seconds)) throw gap();
          s = { ...s, startedAt: s.modifiedAt - Math.round(seconds * 1000) };
        }
      } else if (!prev || !consecutive) {
        throw gap();
      }
      // A predecessor recovered after the first pin can also change the
      // seek offset. Require the same proof and share the one-join budget.
      if (prev && consecutive && (i > first || fromEarlyPins) &&
          Math.abs(s.startedAt - prev.modifiedAt) > 1) {
        if (!fromEarlyPins || checkedJoin ||
            s.modifiedAt - s.startedAt !== SEGMENT_SECONDS * 1000 ||
            !await this.pinnedJoinMatches(s, s.modifiedAt - prev.modifiedAt)) throw gap();
        checkedJoin = true;
        // Only the in-memory window changes. Preserve the pin manifest.
        s = { ...s, startedAt: prev.modifiedAt };
      }
      if (i === first && s.startedAt > start) throw gap();
      window.push(s);
      if (s.modifiedAt >= end) return window;
    }
    // No post-roll after the last source can conceal a short tail here.
    // Keep the pre-existing V103 tolerance for the final timestamp.
    return window;
  }

  private async buildClipFromSegments(
    request: TimelineClipRequest,
    selected: Segment[],
    deadline?:number,
    accurateReceipt=false,
    fromEarlyPins=false,
  ): Promise<TimelineBuiltClip> {
    const started = Date.now();
    const cpuStarted = process.cpuUsage();
    const timeout=(normal:number)=>{if(deadline===undefined)return normal;const remaining=deadline-Date.now();if(remaining<=0)throw new Error("pdv_capture_deadline");return Math.min(normal,remaining);};
    if (!selected.length) throw new Error("A timeline local não possui segmentos para este acontecimento.");

    // A poda global conhece estes paths e os trata como in-flight até FFmpeg
    // terminar de ler todos eles. Isso vale tanto para ring quanto para cópias
    // fixadas de evidência.
    const releaseSources = protectVideoFiles(selected.map((segment) => segment.path));
    try {
      const pinnedEvent = deadline === undefined && !accurateReceipt &&
        pinnedEventEnabled(this.options.cameraId);
      if (pinnedEvent) {
        selected = await this.ordinaryClipWindow(request, selected, fromEarlyPins);
      }
      const work = path.join(os.tmpdir(), "MonitorIA", "clips", request.requestId);
      await rm(work, { recursive: true, force: true });
      await mkdir(work, { recursive: true,...(deadline!==undefined?{mode:0o700}:{}) });
      const concatFile = path.join(work, "segments.txt");
      const output = path.join(work, "clip.mp4");
      await writeFile(
        concatFile,
        `${selected.map((segment) => `file '${concatPath(segment.path)}'`).join("\n")}\n`,
        "utf8",
      );

      const totalSourceBytes = selected.reduce((sum, segment) => sum + segment.bytes, 0);
      const selectedSpanSeconds = Math.max(
        1,
        ((selected.at(-1)?.modifiedAt ?? Date.parse(request.clipEndsAt)) -
          (selected[0]?.startedAt ?? Date.parse(request.clipStartsAt))) / 1000,
      );
      const sourceKbpsFromBytes = (totalSourceBytes * 8) / selectedSpanSeconds / 1000;
      const probe = await this.probe(selected[0]!);
      if (probe.bitrateKbps === null) probe.bitrateKbps = sourceKbpsFromBytes;
      const passthrough = shouldPassthroughVideo(probe) && !(accurateReceipt && request.durationSeconds <= 25);

      // `selected` inclui uma pequena margem para tolerar timestamps de TS.
      // Sem este seek, o `-t` começava no primeiro segmento marginal e podia
      // encerrar o MP4 alguns segundos ANTES do fim real do acontecimento.
      // O offset mantém pré/pós-roll e garante cobertura até clipEndsAt.
      const requestedStartMs = Date.parse(request.clipStartsAt);
      const selectedStartMs = selected[0]?.startedAt ?? requestedStartMs;
      const seekSeconds = Number.isFinite(requestedStartMs)
        ? Math.max(0, (requestedStartMs - selectedStartMs) / 1000)
        : 0;
      const seekArgs = seekSeconds > 0.05 ? ["-ss", seekSeconds.toFixed(3)] : [];

      let transcoded = !passthrough;
      let result: RunResult;

      if (passthrough) {
        result = await run(this.options.ffmpegPath, [
          "-hide_banner", "-loglevel", "error", "-fflags", "+genpts",
          "-f", "concat", "-safe", "0", "-i", concatFile, ...seekArgs,
          "-map", "0:v:0", "-an", "-c:v", "copy",
          "-avoid_negative_ts", "make_zero", "-movflags", "+faststart",
          "-t", String(request.durationSeconds), "-y", output,
        ], timeout(90_000));
      } else {
        result = await run(this.options.ffmpegPath, [
          "-hide_banner", "-loglevel", "error", "-fflags", "+genpts",
          "-f", "concat", "-safe", "0", "-i", concatFile, ...seekArgs,
          "-map", "0:v:0", ...transcodeVideoArguments(),
          "-avoid_negative_ts", "make_zero", "-movflags", "+faststart",
          "-t", String(request.durationSeconds), "-y", output,
        ], timeout(5 * 60_000));
      }

      // A successful stream-copy can still start at the next GOP/keyframe.
      // Probe eligible copies and retry once with the same source list and
      // interval if coverage was shortened. Never stretch,
      // pad or lower the fiscal completion threshold.
      let copyIncomplete = false;
      let measured: number[] | null = null;
      const checkPinned = pinnedEvent && (fromEarlyPins || request.requestId.startsWith("local-")) &&
        passthrough && result.code === 0 &&
        allowPinnedRetry(selected, process.platform, process.env.MONITORIA_LINUX_PINNED_RETRY);
      if ((accurateReceipt || checkPinned) && passthrough && result.code === 0) {
        try {
          const ffprobe = await resolveFfprobe();
          const checked = await run(ffprobe, ["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",output], timeout(15_000));
          const duration = Number(checked.stdout.trim());
          const tolerance = Math.max(2,Math.min(5,request.durationSeconds*.06));
          copyIncomplete = checkPinned
            ? checked.code === 0 && shortPinnedCopy(request.durationSeconds, duration)
            : checked.code !== 0 || !Number.isFinite(duration) || duration+tolerance<request.durationSeconds || duration/request.durationSeconds<.94;
          if (checkPinned && copyIncomplete) {
            measured = await probePinnedCadence(ffprobe, concatFile, selected, Date.parse(request.clipEndsAt));
          }
        } catch { copyIncomplete = accurateReceipt; }
      }
      if ((result.code !== 0 || copyIncomplete) && passthrough) {
        // Reuse the same protected files, order, trim and VFR encoder.
        // Correct only the boundaries in the disposable retry list.
        if (measured) {
          const seconds = measured;
          await writeFile(concatFile, selected.map((s,i) =>
            `file '${concatPath(s.path)}'\nduration ${seconds[i]!.toFixed(9)}\n`).join(""), "utf8");
        }
        transcoded = true;
        result = await run(this.options.ffmpegPath, [
          "-hide_banner", "-loglevel", "error", "-fflags", "+genpts",
          ...(measured ? ["-xerror", "-err_detect", "explode"] : []),
          "-f", "concat", "-safe", "0", "-i", concatFile, ...seekArgs,
          "-map", "0:v:0", ...(checkPinned ? pinnedVideoArgs() : transcodeVideoArguments()),
          "-avoid_negative_ts", "make_zero", "-movflags", "+faststart",
          "-t", String(request.durationSeconds), "-y", output,
        ], timeout(5 * 60_000));
      }

      if (result.code !== 0) {
        throw new Error(sanitizeFfmpegError(result.stderr) || "Falha ao gerar clipe.");
      }
      // The local pre-upload path can commit its MP4 before the v103
      // integrity hook runs. Retain the sources if that copy is short.
      if (pinnedEvent && request.requestId.startsWith("local-")) {
        const ffprobe = await resolveFfprobe();
        const check = await run(ffprobe, ["-v","error","-show_entries","format=duration",
          "-of","default=noprint_wrappers=1:nokey=1",output], timeout(15_000));
        const seconds = Number(check.stdout.trim());
        if (check.code !== 0 || !(seconds > 0) || !Number.isFinite(seconds) ||
            request.durationSeconds > 310 || shortPinnedCopy(request.durationSeconds, seconds)) {
          await rm(output, {force:true}).catch(() => undefined);
          throw new Error("clip_incomplete_coverage: ordinary_local_short");
        }
      }
      const out = await stat(output);
      if (out.size < 10_000) throw new Error("O clipe ficou vazio ou incompleto.");
      if (out.size > VIDEO_MAX_CLIP_BYTES) throw new Error("O clipe ultrapassou o teto de 100 MB.");

      const cpu = process.cpuUsage(cpuStarted);
      return {
        path: output,
        byteSize: out.size,
        durationSeconds: request.durationSeconds,
        generationMs: Date.now() - started,
        cpuTimeMs: Math.round((cpu.user + cpu.system) / 1000),
        segmentsUsed: selected.length,
        transcoded,
        sourceBitrateKbps: probe.bitrateKbps,
        outputBitrateKbps: (out.size * 8) / Math.max(1, request.durationSeconds) / 1000,
        segmentIds: selected.map((segment) => segment.name),
      };
    } finally {
      releaseSources();
    }
  }

  async buildClip(request: TimelineClipRequest): Promise<TimelineBuiltClip> {
    const startMs = Date.parse(request.clipStartsAt);
    const endMs = Date.parse(request.clipEndsAt);
    const all = await this.waitForSegments(endMs - 500);
    const selected = all.filter((segment) =>
      segment.modifiedAt >= startMs - 5_000 && segment.startedAt <= endMs + 5_000
    );
    return this.buildClipFromSegments(request, selected);
  }

  private evidencePath(eventId: string) {
    return path.join(this.evidenceRoot, `${safeId(eventId)}.mp4`);
  }

  private evidenceSourceDirectory(eventId: string) {
    return path.join(this.evidenceRoot, `${safeId(eventId)}.sources`);
  }

  private clipWindow(startedAt: string, endedAt: string, maxAllowedSeconds?: number | null) {
    const startMs = Date.parse(startedAt);
    const endMs = Date.parse(endedAt);
    const eventSeconds = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? (endMs - startMs) / 1000
      : 15;
    const ceiling = Number.isFinite(Number(maxAllowedSeconds)) && Number(maxAllowedSeconds) > 0
      ? Math.min(310, Math.floor(Number(maxAllowedSeconds)))
      : 310;
    const durationSeconds = Math.max(15, Math.min(ceiling, Math.ceil(3 + eventSeconds + 2)));
    const clipStartsAt = new Date(startMs - 3_000).toISOString();
    const clipEndsAt = new Date(startMs - 3_000 + durationSeconds * 1000).toISOString();
    return { clipStartsAt, clipEndsAt, durationSeconds };
  }

  private async pinEvidenceSources(eventId: string, request: TimelineClipRequest) {
    const startMs = Date.parse(request.clipStartsAt);
    const endMs = Date.parse(request.clipEndsAt);
    const all = await this.waitForSegments(endMs - 500);
    const selected = all.filter((segment) =>
      segment.modifiedAt >= startMs - 5_000 && segment.startedAt <= endMs + 5_000
    );
    if (!selected.length) throw new Error("A timeline não possui segmentos para fixar a evidência.");

    const sourceDirectory = this.evidenceSourceDirectory(eventId);
    if (await receiptHoldForEvidenceRoot(this.evidenceRoot)) {
      // Cannot overwrite an earlier unresolved generation, even after restart.
      await mkdir(sourceDirectory, { recursive: false });
    } else {
      await rm(sourceDirectory, { recursive: true, force: true });
      await mkdir(sourceDirectory, { recursive: true });
    }
    await writeFile(path.join(sourceDirectory, ".building"), new Date().toISOString(), "utf8");

    // Protege os segmentos do ring durante a cópia. Sem isto, a poda global
    // poderia remover um arquivo entre o stat e o copyFile quando o disco
    // estivesse sob pressão.
    const releaseSources = protectVideoFiles(selected.map((segment) => segment.path));
    try {
      // O manifesto nasce ANTES das cópias. Se o processo cair entre dois
      // copyFile, a recuperação sabe quais destinos faltam e, enquanto o ring
      // ainda tiver a fonte, completa a evidência sem depender da IA.
      const manifestSegments = selected.map((segment, index) => ({
        file: `${String(index).padStart(4, "0")}-${segment.name}`,
        sourcePath: segment.path,
        name: segment.name,
        bytes: segment.bytes,
        modifiedAt: segment.modifiedAt,
        startedAt: segment.startedAt,
      }));
      await writeFile(
        path.join(sourceDirectory, "job.json"),
        `${JSON.stringify({ eventId, request, segments: manifestSegments }, null, 2)}\n`,
        "utf8",
      );

      const pinned: Segment[] = [];
      for (const segment of manifestSegments) {
        const destination = path.join(sourceDirectory, segment.file);
        // Cópia real, não hard-link: orçamento de disco e remoção passam a
        // refletir bytes efetivamente independentes em Windows e Linux.
        await copyFile(segment.sourcePath, destination);
        const info = await stat(destination);
        pinned.push({
          path: destination,
          name: segment.name,
          bytes: info.size,
          modifiedAt: segment.modifiedAt,
          startedAt: segment.startedAt,
        });
      }
      return pinned;
    } finally {
      releaseSources();
    }
  }

  private async buildPinnedClip(request: TimelineClipRequest, selected: Segment[]) {
    // Mesma política de codec/bitrate, mas sobre fontes fixadas fora do ring.
    return this.buildClipFromSegments(request, selected);
  }

  async preserveEventClip(
    eventId: string,
    startedAt: string,
    endedAt: string,
    maxAllowedSeconds?: number | null,
  ) {
    if (!this.evidenceRoot) return;
    const finalPath = this.evidencePath(eventId);
    try {
      const existing = await stat(finalPath);
      if (existing.size > 10_000) return;
    } catch { /* ainda não existe */ }

    const window = this.clipWindow(startedAt, endedAt, maxAllowedSeconds);
    const request: TimelineClipRequest = {
      requestId: `local-${safeId(eventId)}`,
      eventId,
      ...window,
    };
    const hold = await receiptHoldForEvidenceRoot(this.evidenceRoot);
    const sourceDirectory = this.evidenceSourceDirectory(eventId);
    let pinned: Segment[];
    try { pinned = await this.pinEvidenceSources(eventId, request); }
    catch (error) {
      if (hold && error && typeof error === "object" && "code" in error && error.code === "EEXIST") return;
      throw error;
    }
    if (hold || await receiptHoldForEvidenceRoot(this.evidenceRoot)) {
      // The receipt-aware generation assembler is not wired yet. The old
      // writer replaces the final path and discards source originals.
      await rm(path.join(sourceDirectory, ".building"), { force: true });
      return;
    }
    const releaseWorker = await acquireEvidenceWorker();
    let completed = false;

    try {
      const built = await this.buildPinnedClip(request, pinned);
      await mkdir(this.evidenceRoot, { recursive: true });
      if (await receiptHoldForEvidenceRoot(this.evidenceRoot)) throw new Error("receipt_hold_generation_pending");
      await rm(finalPath, { force: true });
      await rename(built.path, finalPath);
      await writeFile(`${finalPath}.json`, `${JSON.stringify({
        ...built,
        path: finalPath,
        eventId,
        clipStartsAt: request.clipStartsAt,
        clipEndsAt: request.clipEndsAt,
        createdAt: new Date().toISOString(),
      }, null, 2)}\n`, "utf8");
      await rm(path.dirname(built.path), { recursive: true, force: true });
      completed = true;
      this.options.log(`Vídeo local do evento ${eventId} fixado independentemente da IA.`);
    } finally {
      releaseWorker();
      if (completed && !await receiptHoldForEvidenceRoot(this.evidenceRoot)) {
        await rm(sourceDirectory, { recursive: true, force: true });
      } else {
        // Mantém TS + job.json para a recuperação periódica; remove apenas a
        // trava de build para permitir nova tentativa e poda em pressão real.
        await rm(path.join(sourceDirectory, ".building"), { force: true });
      }
      await managerFor(this.dataRoot).prune(Date.now() - timelineRetentionMs());
    }
  }

  private async recoverPreservedEvidence() {
    if (this.evidenceRecoveryBusy || !this.evidenceRoot) return;
    this.evidenceRecoveryBusy = true;
    try {
      if (await receiptHoldForEvidenceRoot(this.evidenceRoot)) return;
      let entries;
      try { entries = await readdir(this.evidenceRoot, { withFileTypes: true }); }
      catch { return; }
      for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.endsWith(".sources")) continue;
      const sourceDirectory = path.join(this.evidenceRoot, entry.name);
      try {
        await writeFile(path.join(sourceDirectory, ".building"), new Date().toISOString(), "utf8");
        const job = JSON.parse(await readFile(path.join(sourceDirectory, "job.json"), "utf8"));
        const metadata = Array.isArray(job.segments) ? job.segments : [];
        const selected: Segment[] = [];
        for (const [index, rawMeta] of metadata.entries()) {
          const meta = rawMeta && typeof rawMeta === "object" ? rawMeta as Record<string, unknown> : {};
          const file = typeof meta.file === "string" && meta.file.endsWith(".ts")
            ? meta.file
            : `${String(index).padStart(4, "0")}-${String(meta.name ?? `segment-${index}.ts`)}`;
          const full = path.join(sourceDirectory, path.basename(file));

          let info;
          try {
            info = await stat(full);
          } catch {
            const sourcePath = typeof meta.sourcePath === "string" ? meta.sourcePath : "";
            if (!sourcePath) throw new Error(`fonte ausente para ${file}`);
            const releaseSource = protectVideoFiles([sourcePath]);
            try {
              await copyFile(sourcePath, full);
              info = await stat(full);
            } finally {
              releaseSource();
            }
          }

          selected.push({
            path: full,
            name: String(meta.name ?? file),
            bytes: info.size,
            modifiedAt: Number(meta.modifiedAt ?? info.mtimeMs),
            startedAt: Number(meta.startedAt ?? (info.mtimeMs - SEGMENT_SECONDS * 1000)),
          });
        }
        if (!selected.length) throw new Error("sem segmentos fixados");
        const releaseWorker = await acquireEvidenceWorker();
        let built: TimelineBuiltClip;
        try {
          built = await this.buildPinnedClip(job.request as TimelineClipRequest, selected);
        } finally {
          releaseWorker();
        }
        const finalPath = this.evidencePath(String(job.eventId));
        if (await receiptHoldForEvidenceRoot(this.evidenceRoot)) throw new Error("receipt_hold_generation_pending");
        await rm(finalPath, { force: true });
        await rename(built.path, finalPath);
        await writeFile(`${finalPath}.json`, `${JSON.stringify({
          ...built,
          path: finalPath,
          eventId: String(job.eventId),
          clipStartsAt: job.request.clipStartsAt,
          clipEndsAt: job.request.clipEndsAt,
          recoveredAt: new Date().toISOString(),
        }, null, 2)}\n`, "utf8");
        await rm(path.dirname(built.path), { recursive: true, force: true });
        if (!await receiptHoldForEvidenceRoot(this.evidenceRoot)) await rm(sourceDirectory, { recursive: true, force: true });
        this.options.log(`Vídeo local ${job.eventId} recuperado após reinício.`);
      } catch (error) {
        await rm(path.join(sourceDirectory, ".building"), { force: true }).catch(() => undefined);
        this.options.log(`Evidência de vídeo pendente será mantida para nova recuperação: ${error instanceof Error ? error.message : String(error)}`);
      }
      }
    } finally {
      this.evidenceRecoveryBusy = false;
    }
  }

  async preservedClip(eventId: string): Promise<TimelineBuiltClip | null> {
    const file = this.evidencePath(eventId);
    try {
      const [info, raw] = await Promise.all([stat(file), readFile(`${file}.json`, "utf8")]);
      if (info.size < 10_000) return null;
      const metadata = JSON.parse(raw);
      return {
        path: file,
        byteSize: info.size,
        durationSeconds: Number(metadata.durationSeconds ?? 0),
        generationMs: Number(metadata.generationMs ?? 0),
        cpuTimeMs: Number(metadata.cpuTimeMs ?? 0),
        segmentsUsed: Number(metadata.segmentsUsed ?? 0),
        transcoded: Boolean(metadata.transcoded),
        sourceBitrateKbps: metadata.sourceBitrateKbps == null ? null : Number(metadata.sourceBitrateKbps),
        outputBitrateKbps: metadata.outputBitrateKbps == null ? null : Number(metadata.outputBitrateKbps),
        segmentIds: Array.isArray(metadata.segmentIds) ? metadata.segmentIds.map(String) : [],
      };
    } catch { return null; }
  }

  async removePreservedClip(eventId: string) {
    // Existing clip ACK is not an independently verified R2 receipt for
    // this generation and every consumer. Never release in hold mode yet.
    if (await receiptHoldForEvidenceRoot(this.evidenceRoot)) return;
    const file = this.evidencePath(eventId);
    await Promise.all([
      rm(file, { force: true }),
      rm(`${file}.json`, { force: true }),
      rm(this.evidenceSourceDirectory(eventId), { recursive: true, force: true }),
    ]);
  }

  async diskStats() {
    return managerFor(this.dataRoot).stats();
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    if (this.rtspWatchdog) clearInterval(this.rtspWatchdog);
    const child = this.process;
    this.process = null;
    child?.kill();
    await managerFor(this.dataRoot).prune(Date.now() - timelineRetentionMs());
  }
}

type RegistryEntry = {
  timeline: CameraTimeline;
  refs: number;
  signature: string;
  ready: Promise<void>;
};
const registry = new Map<string, RegistryEntry>();

function signature(input: { rtspUrl: string; ffmpegPath: string }) {
  return createHash("sha256").update(`${input.ffmpegPath}\0${input.rtspUrl}`).digest("hex");
}

export async function acquireTimeline(options: ConstructorParameters<typeof CameraTimeline>[0]) {
  const sig = signature(options);
  const existing = registry.get(options.cameraId);
  if (existing && existing.signature === sig) {
    existing.refs += 1;
    existing.timeline.addRef();
    await existing.ready;
    return existing.timeline;
  }
  if (existing) {
    registry.delete(options.cameraId);
    await existing.ready.catch(() => undefined);
    await existing.timeline.stop();
  }

  // Reserva a entrada ANTES do primeiro await. EventMonitor e ClipBuffer são
  // iniciados quase juntos pelo serviço; sem esta reserva, ambos podiam ver o
  // registry vazio e abrir duas sessões RTSP para a mesma câmera.
  const timeline = new CameraTimeline(options);
  timeline.addRef();
  const ready = timeline.start();
  registry.set(options.cameraId, { timeline, refs: 1, signature: sig, ready });

  try {
    await ready;
    return timeline;
  } catch (error) {
    if (registry.get(options.cameraId)?.timeline === timeline) {
      registry.delete(options.cameraId);
    }
    await timeline.stop().catch(() => undefined);
    throw error;
  }
}

export async function releaseTimeline(cameraId: string, timeline: CameraTimeline) {
  const entry = registry.get(cameraId);
  if (!entry || entry.timeline !== timeline) return timeline.release();
  entry.refs = Math.max(0, entry.refs - 1);
  await timeline.release();
  if (entry.refs === 0) registry.delete(cameraId);
}

export function activeTimeline(cameraId: string) {
  return registry.get(cameraId)?.timeline ?? null;
}
