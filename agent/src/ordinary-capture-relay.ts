/** Candidate 1.1.0 Linux-only local transport. No credential, video or lease on disk. */
import net from "node:net";
import { lstat } from "node:fs/promises";
import { ApiError } from "./api.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const maxLeaseMs = 2 * 60 * 60 * 1000;
const transient = new Set([500, 502, 503, 504, 522, 524]);

export type OrdinaryCaptureScope = {
  purpose: "ordinary"; organizationId: string; agentId: string;
  cameraId: string; bindingId: string; revision: string;
};
export type RelayStatus = number | "timeout" | "network_unavailable" | "unknown";
type Lease = {
  schemaVersion: 1; capability: "private_capture_only"; scope: OrdinaryCaptureScope;
  issuedAtMs: number; expiresAtMs: number; captureFromMs: number; captureUntilMs: number;
};
export type RelayOutcome =
  | { scope: OrdinaryCaptureScope; outcome: "online"; requestWallMs: number; grant: Lease }
  | { scope: OrdinaryCaptureScope; outcome: "failure"; status: RelayStatus };
export interface CaptureRelay {
  readonly cameraId: string;
  send(outcome: RelayOutcome): Promise<void>;
  close(): void;
}
function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function keys(v: Record<string, unknown>, names: string[]) {
  return Object.keys(v).sort().join(",") === names.sort().join(",");
}
export function sameCaptureScope(a: OrdinaryCaptureScope, b: OrdinaryCaptureScope) {
  return a.purpose === b.purpose && a.organizationId === b.organizationId &&
    a.agentId === b.agentId && a.cameraId === b.cameraId &&
    a.bindingId === b.bindingId && a.revision === b.revision;
}

export function verifiedOrdinaryGrant(value: unknown, expected: OrdinaryCaptureScope,
    requestWallMs: number, now = Date.now()): Lease | null {
  if (!isRecord(value) || !keys(value, ["schemaVersion","capability","scope","issuedAtMs","expiresAtMs","captureFromMs","captureUntilMs"]) ||
      value.schemaVersion !== 1 || value.capability !== "private_capture_only" ||
      !isRecord(value.scope) || !keys(value.scope, ["purpose","organizationId","agentId","cameraId","bindingId","revision"])) return null;
  const s = value.scope;
  if (s.purpose !== "ordinary" || !["organizationId","agentId","cameraId","bindingId"].every(k=>typeof s[k]==="string" && uuid.test(s[k] as string)) ||
      typeof s.revision !== "string" || !digest.test(s.revision) ||
      !sameCaptureScope(s as OrdinaryCaptureScope, expected)) return null;
  const issue=value.issuedAtMs, expiry=value.expiresAtMs, start=value.captureFromMs, end=value.captureUntilMs;
  if (![issue,expiry,start,end,requestWallMs,now].every(x=>typeof x==="number" && Number.isSafeInteger(x) && x>0)) return null;
  if (now < requestWallMs || now-requestWallMs>60_000 || (issue as number)<requestWallMs-5000 ||
      (issue as number)>now+5000 || (start as number)>(issue as number) ||
      (expiry as number)<=Math.max(now+5000,issue as number) ||
      (expiry as number)>Math.min((issue as number)+maxLeaseMs,end as number)) return null;
  // Construct only the allowed fields; never relay credentials or the complete API response.
  return {schemaVersion:1,capability:"private_capture_only",scope:{...expected},
    issuedAtMs:issue as number,expiresAtMs:expiry as number,captureFromMs:start as number,captureUntilMs:end as number};
}
export function captureFailure(error: unknown): RelayStatus {
  if (error instanceof ApiError)
    return transient.has(error.status) || [401,403,404,409,429].includes(error.status) ? error.status : "unknown";
  if (!isRecord(error)) return "unknown";
  if (error.name === "AbortError" || error.name === "TimeoutError") return "timeout";
  const cause=isRecord(error.cause)?error.cause:error;
  if (cause.code==="UND_ERR_CONNECT_TIMEOUT" || cause.code==="ETIMEDOUT") return "timeout";
  if (["ECONNREFUSED","ECONNRESET","ENETUNREACH","EHOSTUNREACH","EAI_AGAIN"].includes(String(cause.code)))
    return "network_unavailable";
  // TLS/certificate, redirect, parse and arbitrary application failures are not evidence of an outage.
  return "unknown";
}

class UnixCaptureRelay implements CaptureRelay {
  private socket: net.Socket | null = null;
  private sequence = 0;
  private epoch = 0;
  constructor(readonly cameraId: string, private readonly target: string) {}
  close() {
    this.epoch++;
    this.socket?.destroy();
    this.socket=null;
    this.sequence=0;
  }
  async send(outcome: RelayOutcome) {
    const epoch=this.epoch;
    try {
      if (outcome.scope.cameraId!==this.cameraId) throw Error("relay_scope");
      if (!this.socket || this.socket.destroyed) {
        const parent=await lstat("/run/monitoria-capture");
        const endpoint=await lstat(this.target);
        if(this.epoch!==epoch) return;
        if (!parent.isDirectory() || parent.uid!==0 || (parent.mode&0o022)!==0 ||
            !endpoint.isSocket() || endpoint.uid!==0 || (endpoint.mode&0o007)!==0) throw Error("relay_path");
        const s=net.createConnection({path:this.target});
        this.socket=s; this.sequence=0;
        s.unref();
        // Close the transport on any local failure. The receiver revokes on EOF.
        s.on("error",()=>{if(this.socket===s)this.close();});
        s.on("close",()=>{if(this.socket===s)this.close();});
        s.on("data",()=>{if(this.socket===s)this.close();}); // one-way protocol
        await new Promise<void>((resolve,reject)=>{
          const timer=setTimeout(()=>{cleanup();reject(Error("relay_timeout"));},300);
          const cleanup=()=>{clearTimeout(timer);s.off("connect",connected);s.off("close",failed);};
          const connected=()=>{cleanup();resolve();};
          const failed=()=>{cleanup();reject(Error("relay_closed"));};
          s.once("connect",connected);s.once("close",failed);
        });
      }
      const s=this.socket;
      if (this.epoch!==epoch || !s || s.destroyed) return;
      const frame=JSON.stringify({schemaVersion:1,sequence:++this.sequence,...outcome})+"\n";
      if(Buffer.byteLength(frame)>4096) throw Error("relay_frame");
      await new Promise<void>((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error("relay_write_timeout")),300);
        s.write(frame,err=>{clearTimeout(timer);if(err)reject(err);else resolve();});
      });
    } catch {
      // Never let optional IPC block or fail the normal profile update.
      if(this.epoch===epoch)this.close();
    }
  }
}

export function configuredCaptureRelay(env: Readonly<Record<string, string | undefined>>=process.env, platform=process.platform): CaptureRelay | undefined {
  const id=env.MONITORIA_PRIVATE_CAPTURE_RELAY_CAMERA_ID;
  const socket=env.MONITORIA_PRIVATE_CAPTURE_RELAY_SOCKET;
  // One configured camera per candidate instance; explicit root-owned path.
  if(platform!=="linux" || env.MONITORIA_PRIVATE_CAPTURE_RELAY!=="1" ||
      !id || !uuid.test(id) || socket!==`/run/monitoria-capture/${id}.sock`) return undefined;
  return new UnixCaptureRelay(id,socket);
}
