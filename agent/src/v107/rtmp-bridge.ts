import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { matchesRtmpPublisher, rtmpPublisherPath } from "./rtmp-capability.js";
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

export function mediaMtxPushConfig(value: unknown, interfaces = networkInterfaces(), allowed?: ReadonlySet<string>, allowEmpty = false) {
  if (!value || typeof value !== "object") throw new Error("config");
  const { bindAddress, publishPort = 1935, readPort = 8554, publishers } = value as Record<string, unknown>;
  if (!localIPv4(bindAddress) || !validPort(publishPort) || !validPort(readPort) ||
      !Array.isArray(publishers) || (!allowEmpty && publishers.length < 1) || publishers.length > 16) throw new Error("config");
  const lan = Object.values(interfaces).flat().find(
    (entry) => entry && !entry.internal && entry.family === "IPv4" && entry.address === bindAddress && entry.cidr,
  );
  if (!lan?.cidr) throw new Error("interface");
  const subnet = new BlockList();
  subnet.addSubnet(bindAddress, Number(lan.cidr.split("/")[1]), "ipv4");

  const paths: Record<string, { source: string }> = {};
  const authInternalUsers: { user: string; pass: string; ips: string[]; permissions: { action: string; path: string }[] }[] = [];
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

export type ManagedRtmpPublisher = { secret: string; readPassword: string; expiresAt?: number };
export type RtmpLan = { address: string; subnet: string; publishPort: number };
const adminPort = 19996;
const readUser = (secret: string) => `monitoria-read-${createHash("sha256").update(secret).digest("hex").slice(0, 24)}`;

export function addManagedRtmp(
  config: ReturnType<typeof mediaMtxPushConfig>,
  publishers: ManagedRtmpPublisher[],
  subnet: string,
  adminPassword: string,
) {
  const digest = (password: string) => `sha256:${createHash("sha256").update(password).digest("base64")}`;
  config.api = true;
  config.authInternalUsers.push({
    user: "monitoria-admin", pass: digest(adminPassword), ips: ["127.0.0.1"],
    permissions: [{ action: "api", path: "" }],
  });
  for (const publisher of new Map(publishers.map((item) => [item.secret, item])).values()) {
    const path = rtmpPublisherPath(publisher.secret);
    config.paths[path] = { source: "publisher" };
    config.authInternalUsers.push(
      { user: "any", pass: "", ips: [subnet], permissions: [{ action: "publish", path }] },
      { user: readUser(publisher.secret), pass: digest(publisher.readPassword), ips: ["127.0.0.1"], permissions: [{ action: "read", path }] },
    );
  }
  return { ...config, apiAddress: `127.0.0.1:${adminPort}`, apiTrustedProxies: [], rtmpEncryption: "no" };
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
  private managed: ManagedRtmpPublisher[] = [];
  private lan: RtmpLan | null = null;
  private adminPassword = randomBytes(32).toString("base64url");
  private reconcile = Promise.resolve(false);
  private appliedAt = 0;
  private applied = "";
  private address = "";
  private appliedPaths = new Set<string>();
  private leaseActive = false;
  private publisherExpiry: NodeJS.Timeout | null = null;

  async configureManaged(lan: RtmpLan | null, publishers: ManagedRtmpPublisher[]) {
    this.lan = lan;
    this.managed = publishers;
    if (this.publisherExpiry) clearTimeout(this.publisherExpiry);
    const expires = Math.min(...publishers.flatMap((item) => item.expiresAt ? [item.expiresAt] : []));
    if (Number.isFinite(expires)) {
      this.publisherExpiry = setTimeout(() => {
        this.managed = this.managed.filter((item) => !item.expiresAt || item.expiresAt > Date.now());
        void this.configureManaged(this.lan, this.managed);
      }, Math.max(0, expires - Date.now()));
    }
    return this.refreshManaged();
  }

  private refreshManaged() {
    this.reconcile = this.reconcile.catch(() => false).then(() => this.applyManaged());
    return this.reconcile;
  }

  async managedReadUrl(publisher: ManagedRtmpPublisher) {
    if (!this.child || !this.leaseActive) return null;
    const result = await this.admin("/v3/paths/list?itemsPerPage=100").catch(() => null) as
      { items?: Array<{ name: string; ready: boolean }> } | null;
    const paths = result?.items?.filter((entry) => entry.ready && matchesRtmpPublisher(entry.name, publisher.secret));
    if (paths?.length !== 1) return null;
    return `rtsp://${readUser(publisher.secret)}:${publisher.readPassword}@127.0.0.1:${this.readPort}/${paths[0]!.name}`;
  }

  private readPort = 8554;

  private async admin(route: string) {
    const auth = Buffer.from(`monitoria-admin:${this.adminPassword}`).toString("base64");
    const response = await fetch(`http://127.0.0.1:${adminPort}${route}`, {
      headers: { authorization: `Basic ${auth}` }, signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) throw new Error("receiver_unavailable");
    return response.json() as Promise<Record<string, unknown>>;
  }

  private async applyManaged() {
    if (this.stopped || !this.leaseActive) return false;
    let removing = false;
    try {
      const manual = await this.operatorConfig();
      const lan = this.lan;
      if (!manual && !lan) {
        if (this.child) {
          await new Promise<void>((resolve) => {
            this.child!.once("close", () => resolve());
            this.child!.kill();
          });
        }
        return true;
      }
      const config = mediaMtxPushConfig(
        manual ?? { bindAddress: lan!.address, publishPort: lan!.publishPort, publishers: [] },
        networkInterfaces(), this.cameraIds, true,
      );
      if (lan && config.rtmpAddress !== `${lan.address}:${lan.publishPort}`) return false;
      this.readPort = Number(config.rtspAddress.split(":").at(-1));
      const merged = addManagedRtmp(config, lan ? this.managed.filter((item) => !item.expiresAt || item.expiresAt > Date.now()) : [], lan?.subnet ?? "", this.adminPassword);
      const nextPaths = new Set(Object.keys(merged.paths));
      removing = [...this.appliedPaths].some((previous) => !nextPaths.has(previous));
      const serialized = JSON.stringify(merged);
      if (this.child && serialized === this.applied) return true;
      const generated = path.join(this.layout.root, "rtmp-mediamtx.json");
      const executable = await this.verifiedExecutable();
      if (this.child && config.rtmpAddress !== this.address) {
        // A socket bound to a vanished address cannot be reused.
        await new Promise<void>((resolve) => {
          this.child!.once("close", () => resolve());
          this.child!.kill();
        });
      }
      if (this.child) await sleep(Math.max(0, this.appliedAt + 1_250 - Date.now()));
      if (this.stopped || !this.leaseActive) return false;
      await writeFileAtomic(generated, serialized);
      this.appliedAt = Date.now();
      if (!this.child) {
        this.address = config.rtmpAddress;
        this.launch(executable, generated, () => { this.applied = ""; });
      }
      const visible = ({ user, ips, permissions }: typeof merged.authInternalUsers[number]) => ({
        user, ips: ips.map((ip) => ip.includes("/") ? ip : `${ip}/32`), permissions,
      });
      const expectedUsers = merged.authInternalUsers.map(visible);
      for (let attempt = 0; attempt < 15 && this.child; attempt++) {
        const current = await this.admin("/v3/config/global/get").catch(() => null);
        if (current && Array.isArray(current.authInternalUsers) &&
            JSON.stringify(current.authInternalUsers.map(visible)) === JSON.stringify(expectedUsers)) {
          this.applied = serialized;
          this.appliedPaths = nextPaths;
          return true;
        }
        await sleep(180);
      }
    } catch {
      // MediaMTX logs may contain the publication path. Keep only a fixed diagnostic.
      this.logger.warn("A recepção local está indisponível. Confira a rede privada e o firewall.");
    }
    // If revocation could not be verified, close the receiver rather than
    // permit a previously authorized path to remain reachable indefinitely.
    if (removing) this.child?.kill();
    return false;
  }

  constructor(private readonly layout: PathLayout, private readonly logger: Logger, private readonly dynamic = false) {}

  authorize(cameraIds: string[], online = cameraIds.length > 0) {
    if (this.dynamic) {
      this.cameraIds = new Set(cameraIds);
      this.leaseActive = online;
      if (this.lease) clearTimeout(this.lease);
      if (online) {
        this.lease = setTimeout(() => this.authorize([], false), 300_000);
      } else {
        this.child?.kill();
      }
      if (online && (this.lan || cameraIds.length)) void this.refreshManaged();
      return;
    }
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
      const executable = await this.verifiedExecutable();
      if (this.stopped || this.generation !== generation) return;
      const generated = path.join(this.layout.root, "rtmp-mediamtx.json");
      await writeFileAtomic(generated, JSON.stringify(config));
      if (this.stopped || this.generation !== generation) return;
      const child = this.spawnReceiver(executable, generated);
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

  private async operatorConfig() {
    const operatorConfig = path.join(this.layout.root, "rtmp-publishers.json");
    try {
      const info = await lstat(operatorConfig);
      if (!info.isFile() || info.size > 32_768 || this.layout.restricted !== true ||
          (process.platform !== "win32" && (info.mode & 0o077) !== 0)) throw new Error("permissions");
      return JSON.parse(await readFile(operatorConfig, "utf8")) as unknown;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  private async verifiedExecutable() {
    if (this.layout.restricted !== true) throw new Error("permissions");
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
    return executable;
  }

  private spawnReceiver(executable: string, generated: string) {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^MTX_/i.test(key)) delete env[key];
    if (this.dynamic && process.platform === "win32") {
      const watcher = path.join(path.dirname(process.execPath), "monitoria-dpapi.exe");
      return spawn(watcher, ["supervise-media", String(process.pid), executable, generated], {
        stdio: "ignore", windowsHide: true, env,
      });
    }
    return spawn(executable, [generated], { stdio: "ignore", windowsHide: true, env });
  }

  private launch(executable: string, generated: string, onClose: () => void) {
    const child = this.spawnReceiver(executable, generated);
    this.child = child;
    child.once("error", () => this.logger.warn("Não foi possível iniciar o receptor de vídeo local."));
    child.once("close", () => {
      if (this.child === child) this.child = null;
      onClose();
    });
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
    if (this.publisherExpiry) clearTimeout(this.publisherExpiry);
    this.child?.kill();
  }
}
