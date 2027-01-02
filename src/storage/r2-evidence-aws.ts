/** Server-only transport, following the S3 configuration already used by
 * src/pdv-legal/rubi-visit-r2.ts. No default credentials, shared Rubi profile,
 * network discovery or startup side effects. */
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { EVIDENCE_BUCKET, evidenceAdapter, type EvidenceTransport, type Scope } from "./r2-evidence";

export function openEvidenceR2(authorized: Scope, deadline: AbortSignal) {
  if (typeof window !== "undefined" || deadline.aborted ||
      process.env.MONITORIA_EVIDENCE_R2_ENABLED !== "true") return null;
  const bucket = process.env.MONITORIA_EVIDENCE_R2_BUCKET;
  const accountId = process.env.MONITORIA_EVIDENCE_R2_ACCOUNT_ID;
  const accessKeyId = process.env.MONITORIA_EVIDENCE_R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.MONITORIA_EVIDENCE_R2_SECRET_ACCESS_KEY;
  if (bucket !== EVIDENCE_BUCKET || !accountId || !/^[a-f0-9]{32}$/.test(accountId) ||
      !accessKeyId || !/^[A-Za-z0-9]{16,128}$/.test(accessKeyId) ||
      !secretAccessKey || !/^[!-~]{32,256}$/.test(secretAccessKey)) return null;
  const client = new S3Client({
    region:"auto", endpoint:"https://" + accountId + ".r2.cloudflarestorage.com",
    credentials:{accessKeyId,secretAccessKey}, forcePathStyle:true, maxAttempts:1,
    requestChecksumCalculation:"WHEN_REQUIRED", responseChecksumValidation:"WHEN_REQUIRED",
  });
  const transport: EvidenceTransport = {
    async sign(req) {
      const input = {Bucket:bucket, Key:req.object.key};
      const options = {expiresIn:req.ttl, signingDate:new Date(req.issuedAtMs)};
      if (req.method === "PUT") {
        const cmd = new PutObjectCommand({...input, IfNoneMatch:"*",
          ContentType:req.object.mime, ContentLength:req.object.bytes});
        return getSignedUrl(client, cmd, {...options,
          signableHeaders:new Set(["if-none-match","content-type","content-length"])});
      }
      return getSignedUrl(client, new GetObjectCommand({...input, IfMatch:req.etag}),
        {...options, signableHeaders:new Set(["if-match"])});
    },
    async put(obj, data, abortSignal) {
      const result = await client.send(new PutObjectCommand({
        Bucket:bucket, Key:obj.key, Body:data, ContentLength:obj.bytes, ContentType:obj.mime,
        IfNoneMatch:"*", CacheControl:"private, no-store",
      }), {abortSignal});
      if (result.$metadata.httpStatusCode !== 200 || !result.ETag) throw Error("evidence_put_rejected");
      return result.ETag;
    },
    async open(obj, etag, abortSignal) {
      const result = await client.send(new GetObjectCommand({
        Bucket:bucket, Key:obj.key, IfMatch:etag,
      }), {abortSignal});
      const stream = result.Body;
      const close = () => {
        if (stream && "destroy" in stream && typeof stream.destroy === "function") stream.destroy();
      };
      if (!stream || !(Symbol.asyncIterator in stream)) {
        close();
        throw Error("evidence_get_rejected");
      }
      return {
        status:result.$metadata.httpStatusCode, size:result.ContentLength, type:result.ContentType,
        etag:result.ETag, encodedOrPartial:!!(result.ContentEncoding || result.ContentRange || result.DeleteMarker),
        body:stream as AsyncIterable<Uint8Array>, close,
      };
    },
  };
  const lifetime = new AbortController();
  const store = evidenceAdapter(accountId, authorized, transport,
    AbortSignal.any([deadline, lifetime.signal]));
  return {store, close() {lifetime.abort(); client.destroy();}};
}
