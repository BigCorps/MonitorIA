/** Private evidence for MonitorIA. Server-only. No bucket listing, delete, fallback,
 * routing policy, client configuration, authorization decision or database write.
 * The caller resolves current rights AND the immutable expected asset from the DB. */
import { createHash } from "node:crypto";

export const EVIDENCE_BUCKET = "monitoria-evidencias-privadas";
const classes = {
  "event-clip": "video/mp4", "sale-clip": "video/mp4",
  "event-keyframe": "image/jpeg", "analysis-frame": "image/jpeg",
  "sale-preview": "image/jpeg", "sale-gallery-frame": "image/jpeg",
  "temporal-frame": "image/jpeg",
} as const;
type Mime = (typeof classes)[keyof typeof classes];
export type Scope = Readonly<{
  organizationId: string; siteId: string; cameraId: string;
}>;
export type ExpectedEvidence = Scope & Readonly<{
  // A unique physical generation for each asset, including individual frames.
  assetId: string; generationId: string; kind: keyof typeof classes;
  byteSize: number; sha256: string; expiresAtMs: number;
}>;
export type Receipt = Readonly<{
  provider: "r2"; bucket: typeof EVIDENCE_BUCKET; key: string; etag: string;
  sha256: string; byteSize: number; verifiedAtMs: number;
}>;
export type Binding = Readonly<{key: string; mime: Mime; bytes: number}>;
export type Signature = Readonly<{
  object: Binding; issuedAtMs: number; ttl: number;
} & ({method: "PUT"} | {method: "GET"; etag: string})>;
export interface EvidenceTransport {
  sign(request: Signature): Promise<string>;
  put(object: Binding, data: Uint8Array, active: AbortSignal): Promise<string>;
  open(object: Binding, etag: string, active: AbortSignal): Promise<{
    status?: number; size?: number; type?: string; etag?: string;
    encodedOrPartial: boolean; body: AsyncIterable<Uint8Array>; close(): void;
  }>;
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const tag = /^"[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}"$/;
const bounded = (value: number) => Number.isSafeInteger(value) && value > 0;
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("evidence_r2_rejected");
}
const hash = (b: string | Uint8Array) => createHash("sha256").update(b).digest("hex");
const fields = ["organizationId", "siteId", "cameraId"] as const;
function bind(scope: Scope, e: ExpectedEvidence): Binding {
  check(fields.every(k => typeof e[k] === "string" && uuid.test(e[k]) && scope[k] === e[k]));
  check([e.assetId, e.generationId].every(x => typeof x === "string" && uuid.test(x)));
  check(typeof e.kind === "string" && Object.hasOwn(classes, e.kind));
  check(typeof e.sha256 === "string" && digest.test(e.sha256) && bounded(e.expiresAtMs));
  const mime = classes[e.kind], video = mime === "video/mp4";
  check(bounded(e.byteSize) && e.byteSize <= (video ? 256 : 8) * 1024 * 1024);
  // Expiry is mutable in the DB (evidence floors). Never derive it from the key.
  const id = hash(JSON.stringify(["monitoria-evidence-v1", ...fields.map(k => e[k]),
    e.assetId, e.generationId, e.kind, e.byteSize, e.sha256]));
  const key = "evidencias/v1/" + id + (video ? ".mp4" : ".jpg");
  return Object.freeze({key, mime, bytes: e.byteSize});
}

const allowedQuery = new Set(["X-Amz-Algorithm", "X-Amz-Credential", "X-Amz-Date",
  "X-Amz-Expires", "X-Amz-SignedHeaders", "X-Amz-Signature", "X-Amz-Content-Sha256", "x-id"]);
// Constrain output of the installed AWS SDK before issuing any bearer capability.
function checkUrl(signed: string, accountId: string, req: Signature) {
  const u = new URL(signed), p = u.searchParams, names = [...p.keys()];
  const date = new Date(req.issuedAtMs).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const put = req.method === "PUT";
  check(u.href === signed && !u.hash && !u.username && !u.password &&
    u.origin === "https://" + accountId + ".r2.cloudflarestorage.com" &&
    u.pathname === "/" + EVIDENCE_BUCKET + "/" + req.object.key &&
    names.every(k => allowedQuery.has(k)) && names.length === new Set(names).size &&
    p.get("X-Amz-Algorithm") === "AWS4-HMAC-SHA256" &&
    p.get("X-Amz-Date") === date && p.get("X-Amz-Expires") === String(req.ttl) &&
    /^[a-zA-Z0-9]+\/\d{8}\/auto\/s3\/aws4_request$/.test(p.get("X-Amz-Credential") ?? "") &&
    p.get("X-Amz-Credential")?.split("/")[1] === date.slice(0, 8) &&
    p.get("X-Amz-SignedHeaders") === (put ? "content-length;content-type;host;if-none-match" : "host;if-match") &&
    (!p.has("x-id") || p.get("x-id") === (put ? "PutObject" : "GetObject")) &&
    (!p.has("X-Amz-Content-Sha256") || p.get("X-Amz-Content-Sha256") === "UNSIGNED-PAYLOAD") &&
    digest.test(p.get("X-Amz-Signature") ?? ""));
}

// Internal factory, also used for offline tests. In production call only through
// openEvidenceR2 and pass a fresh scope, expiry and receipt from authenticated DB reads.
export function evidenceAdapter(
  accountId: string, authorized: Scope, transport: EvidenceTransport,
  signal: AbortSignal, now: () => number = Date.now,
) {
  check(typeof window === "undefined" && /^[a-f0-9]{32}$/.test(accountId));
  const scope = Object.freeze({...authorized});
  function remaining(e: ExpectedEvidence) {
    const ms = e.expiresAtMs - now();
    check(!signal.aborted && ms > 0);
    return ms;
  }
  async function verify(e: ExpectedEvidence, object: Binding, etag: string): Promise<Receipt> {
    check(typeof etag === "string" && tag.test(etag));
    const active = AbortSignal.any([signal, AbortSignal.timeout(Math.min(120_000, remaining(e)))]);
    const r = await transport.open(object, etag, active);
    try {
      check(!active.aborted && r.status === 200 && r.etag === etag && !r.encodedOrPartial &&
        r.size === object.bytes && r.type === object.mime);
      const h = createHash("sha256");
      let size = 0;
      for await (const part of r.body) {
        check(!active.aborted && part instanceof Uint8Array && (size += part.byteLength) <= object.bytes);
        h.update(part);
      }
      check(!active.aborted && size === object.bytes && h.digest("hex") === e.sha256);
      const verifiedAtMs = now();
      check(verifiedAtMs < e.expiresAtMs);
      return Object.freeze({provider:"r2", bucket:EVIDENCE_BUCKET, key:object.key, etag,
        sha256:e.sha256, byteSize:size, verifiedAtMs} as const);
    } finally { r.close(); }
  }
  async function grant(e: ExpectedEvidence, receipt?: Receipt) {
    const object = bind(scope, e), issuedAtMs = now();
    const ttl = Math.min(receipt ? 60 : 300, Math.floor((e.expiresAtMs - issuedAtMs) / 1000));
    check(!signal.aborted && ttl > 0);
    if (receipt) {
      check(receipt.provider === "r2" && receipt.bucket === EVIDENCE_BUCKET &&
        receipt.key === object.key && typeof receipt.etag === "string" && tag.test(receipt.etag) &&
        receipt.sha256 === e.sha256 && receipt.byteSize === object.bytes &&
        bounded(receipt.verifiedAtMs) && receipt.verifiedAtMs <= issuedAtMs);
    }
    const req: Signature = Object.freeze({object, issuedAtMs, ttl, ...(receipt ?
      {method:"GET" as const,etag:receipt.etag} : {method:"PUT" as const})});
    const url = await transport.sign(req);
    checkUrl(url, accountId, req);
    const expiresAtMs = Math.floor(issuedAtMs / 1000) * 1000 + ttl * 1000;
    check(!signal.aborted && now() < expiresAtMs && expiresAtMs <= e.expiresAtMs);
    const headers: Record<string, string> = req.method === "GET"
      ? {"If-Match":req.etag}
      : {"If-None-Match":"*", "Content-Type":object.mime, "Content-Length":String(object.bytes)};
    return Object.freeze({method:req.method, url, headers:Object.freeze(headers), expiresAtMs});
  }
  // No raw SDK errors, URLs, credential details, or object paths in errors.
  async function safe<T>(fn: () => Promise<T>) {
    try {return await fn();} catch {throw Error("evidence_r2_unavailable");}
  }
  return Object.freeze({
    // Used only after negotiation with an Agent that sends a raw binary PUT.
    upload(expected: ExpectedEvidence) {return safe(() => grant({...expected}));},
    verify(expected: ExpectedEvidence, etag: string) {
      return safe(() => {
        const e = {...expected};
        return verify(e, bind(scope, e), etag);
      });
    },
    // Bounded server-side uploads (e.g. an already available JPEG). Never multipart.
    put(expected: ExpectedEvidence, data: Uint8Array) {
      return safe(async () => {
        const e = {...expected}, object = bind(scope, e);
        check(data instanceof Uint8Array && data.byteLength === object.bytes);
        const bytes = Buffer.from(data);
        check(hash(bytes) === e.sha256);
        const active = AbortSignal.any([signal, AbortSignal.timeout(Math.min(120_000, remaining(e)))]);
        const etag = await transport.put(object, bytes, active);
        check(!active.aborted);
        return verify(e, object, etag);
      });
    },
    read(expected: ExpectedEvidence, receipt: Receipt) {
      return safe(() => {
        check(receipt && typeof receipt === "object");
        return grant({...expected}, {...receipt});
      });
    },
  });
}
