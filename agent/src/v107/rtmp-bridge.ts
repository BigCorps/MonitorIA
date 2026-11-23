import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { writeFileAtomic, type PathLayout } from "../paths.js";
import type { Logger } from "../logger.js";

const pinnedBinaries: Record<string, string> = {
  "linux-x64": "2b45b2999f22c8a1ecd376ce407b6337b68466fdeac54a8fdc448a79f818474f",
  "linux-arm64": "08d61a4c07d8cf124e037a86af09e616fce132e9c1edbbc673caa72cf9794810",
  "win32-x64": "7de0b5c1060f716cc813c6fab302c938f1fe7faccbd92eba6567f3bf18c9054e",
};
const localNetworks = new BlockList();
localNetworks.addSubnet("10.0.0.0", 8, "ipv4");
localNetworks.addSubnet("172.16.0.0", 12, "ipv4");
localNetworks.addSubnet("192.168.0.0", 16, "ipv4");
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const passwordHash = /^[A-Za-z0-9+/]{43}=$/;
const localIPv4 = (value: unknown): value is string =>
  typeof value === "string" && isIPv4(value) && localNetworks.check(value, "ipv4");
const validPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1024 && value <= 65535;

/** Match the pinned upstream image before or after Windows release signing.
 * Authenticode may only change the checksum, security directory and final
 * certificate table here. The release gate validates the signature itself.
 */
export function windowsBridgeImageSha256(image: Buffer) {
  if (image.length < 512 || image.toString("ascii", 0, 2) !== "MZ") throw new Error("pe_header");
  const pe = image.readUInt32LE(60);
  const optional = pe + 24;
  if (optional + 152 > image.length || image.readUInt32LE(pe) !== 0x4550 ||
      image.readUInt16LE(pe + 20) < 152 || image.readUInt16LE(optional) !== 0x20b ||
      image.readUInt32LE(optional + 108) < 5) throw new Error("pe_header");
  const checksum = optional + 64;
  const certificate = optional + 144;
  const start = image.readUInt32LE(certificate);
  const size = image.readUInt32LE(certificate + 4);
  if ((start || size) && (start < optional + 152 || start % 8 !== 0 || size < 8 || start + size !== image.length)) {
    throw new Error("pe_certificate_table");
  }
  return createHash("sha256")
    .update(image.subarray(0, checksum)).update(Buffer.alloc(4))
    .update(image.subarray(checksum + 4, certificate)).update(Buffer.alloc(8))
    .update(image.subarray(certificate + 8, start || image.length)).digest("hex");
}

export function mediaMtxPushConfig(value: unknown, interfaces = networkInterfaces(), allowed?: ReadonlySet<string>) {
  if (!value || typeof value !== "object") throw new Error("config");
  const { bindAddress, publishPort = 1935, readPort = 8554, publishers } = value as Record<string, unknown>;
  if (!localIPv4(bindAddress) || !validPort(publishPort) || !validPort(readPort) ||
      !Array.isArray(publishers) || publishers.length < 1 || publishers.length > 16) throw new Error("config");
  const lan = Object.values(interfaces).flat().find(
    (entry) => entry && !entry.internal && entry.family === "IPv4" && entry.address === bindAddress && entry.cidr,
  );
  if (!lan?.cidr) throw new Error("interface");
  const subnet = new BlockList();
  subnet.addSubnet(bindAddress, Number(lan.cidr.split("/")[1]), "ipv4");

  const paths: Record<string, { source: string }> = {};
  const authInternalUsers = [];
  const usedHashes = new Set<string>();
  for (const publisher of publishers) {
    if (!publisher || typeof publisher !== "object") throw new Error("publisher");
    const { cameraId, address, publishPasswordSha256, readPasswordSha256 } = publisher as Record<string, unknown>;
    if (typeof cameraId !== "string" || !idPattern.test(cameraId) || !localIPv4(address) ||
        !subnet.check(address, "ipv4")) throw new Error("publisher");
    if (allowed && !allowed.has(cameraId)) continue;
    const cameraPath = `live/${cameraId}`;
    if (cameraPath in paths) throw new Error("duplicate_camera");
    for (const [action, digest, ip] of [
      ["publish", publishPasswordSha256, address],
      ["read", readPasswordSha256, "127.0.0.1"],
    ] as const) {
      if (typeof digest !== "string" || !passwordHash.test(digest) ||
          Buffer.from(digest, "base64").toString("base64") !== digest || usedHashes.has(digest)) {
        throw new Error("password_digest");
      }
      usedHashes.add(digest);
      authInternalUsers.push({
        user: `${action}-${cameraId}`,
        pass: `sha256:${digest}`,
        ips: [ip],
        permissions: [{ action, path: cameraPath }],
      });
    }
    paths[cameraPath] = { source: "publisher" };
  }

  return {
    logLevel: "error",
    logDestinations: ["stdout"],
    api: false, metrics: false, pprof: false, playback: false,
    hls: false, webrtc: false, srt: false, moq: false,
    rtsp: true, rtspAddress: `127.0.0.1:${readPort}`, rtspTransports: ["tcp"], rtspTrustedProxies: [],
    rtmp: true, rtmpAddress: `${bindAddress}:${publishPort}`, rtmpTrustedProxies: [],
    authMethod: "internal", authInternalUsers,
    pathDefaults: { overridePublisher: false, record: false, maxReaders: 6 },
    paths,
  };
}

/** Optional same-host pass-through. MediaMTX never records or handles events. */
export class RtmpBridge {
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lease: NodeJS.Timeout | null = null;
  private stopped = false;
  private delayMs = 5_000;
  private enabled = false;
  private generation = 0;
  private cameraIds = new Set<string>();

  constructor(private readonly layout: PathLayout, private readonly logger: Logger) {}

  authorize(cameraIds: string[]) {
    if (this.stopped) return;
    if (this.lease) clearTimeout(this.lease);
    if (cameraIds.length) this.lease = setTimeout(() => this.authorize([]), 300_000);
    const next = new Set(cameraIds);
    if (next.size === this.cameraIds.size && cameraIds.every((id) => this.cameraIds.has(id))) return;
    this.cameraIds = next;
    this.generation += 1;
    if (this.timer) clearTimeout(this.timer);
    if (this.child) this.child.kill();
    else if (next.size) void this.start(this.generation);
  }

  private async start(generation: number) {
    if (this.stopped || !this.cameraIds.size || this.generation !== generation) return;
    const operatorConfig = path.join(this.layout.root, "rtmp-publishers.json");
    try {
      const info = await lstat(operatorConfig);
      if (!info.isFile() || info.size > 32_768 || this.layout.restricted !== true ||
          (process.platform !== "win32" && (info.mode & 0o077) !== 0)) throw new Error("permissions");
      this.enabled = true;
      const config = mediaMtxPushConfig(JSON.parse(await readFile(operatorConfig, "utf8")), networkInterfaces(), this.cameraIds);
      if (!Object.keys(config.paths).length) return;
      const suffix = process.platform === "win32" ? ".exe" : "";
      const executable = process.env.MONITORIA_MEDIAMTX_PATH ?? path.join(path.dirname(process.execPath), `mediamtx${suffix}`);
      const expected = pinnedBinaries[`${process.platform}-${process.arch}`];
      if (!expected) throw new Error("platform");
      let actual: string;
      if (process.platform === "win32") {
        if ((await lstat(executable)).size > 64 * 1024 * 1024) throw new Error("integrity");
        actual = windowsBridgeImageSha256(await readFile(executable));
      } else {
        const hash = createHash("sha256");
        for await (const data of createReadStream(executable)) hash.update(data);
        actual = hash.digest("hex");
      }
      if (actual !== expected) throw new Error("integrity");
      if (this.stopped || this.generation !== generation) return;
      const generated = path.join(this.layout.root, "rtmp-mediamtx.json");
      await writeFileAtomic(generated, JSON.stringify(config));
      if (this.stopped || this.generation !== generation) return;
      const env = { ...process.env };
      for (const key of Object.keys(env)) {
        if (/^MTX_/i.test(key)) delete env[key];
      }
      const child = spawn(executable, [generated], { stdio: "ignore", windowsHide: true, env });
      const launchedAt = Date.now();
      this.child = child;
      child.once("close", () => {
        this.child = null;
        if (Date.now() - launchedAt >= 60_000) this.delayMs = 5_000;
        if (this.stopped || !this.cameraIds.size) return;
        if (this.generation !== generation) {
          void this.start(this.generation);
        } else {
          this.logger.warn("Recepção RTMP interrompida. Confira a rede local e se as portas configuradas estão livres.");
          this.retry(generation);
        }
      });
      child.once("error", () => this.logger.warn("Não foi possível executar o receptor RTMP verificado."));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !this.enabled) return;
      this.logger.warn("Recepção RTMP indisponível. Confira a configuração local, as permissões e a integridade do receptor.");
      this.retry(generation);
    }
  }

  private retry(generation: number) {
    if (this.stopped || !this.cameraIds.size || this.generation !== generation) return;
    this.timer = setTimeout(() => void this.start(generation), this.delayMs);
    this.delayMs = Math.min(this.delayMs * 2, 60_000);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.lease) clearTimeout(this.lease);
    this.child?.kill();
  }
}
