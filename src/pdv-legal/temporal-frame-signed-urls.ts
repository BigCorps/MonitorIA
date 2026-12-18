/** Batch signing for already authorized, manifest-bound private PDV frames.
 * This helper never accepts a caller-provided URL as an object identity.
 * Both the returned path and the signed URL must match the exact object. */
type SignBatch = (paths: string[], ttl: number) => PromiseLike<{data:unknown;error:unknown}>;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MANIFEST_PATH = new RegExp(`^${UUID}/${UUID}/${UUID}/[0-9a-f]{64}\\.jpg$`, "i");

export async function signTemporalFrameUrls(
  paths: readonly string[],
  ttl: number,
  storageOrigin: string,
  bucket: string,
  sign: SignBatch,
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, URL>> {
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 90 ||
      paths.length < 2 || paths.length > 64) {
    throw Error("joint_frame_sign_unavailable");
  }
  if (bucket !== "pdv-temporal-frames" || paths.some(path => !MANIFEST_PATH.test(path))) {
    throw Error("joint_frame_scope");
  }
  let base: URL;
  try { base = new URL(storageOrigin); }
  catch { throw Error("joint_frame_scope"); }
  if (base.protocol !== "https:" || base.username || base.password) throw Error("joint_frame_scope");

  const unique = [...new Set(paths)];
  const expected = new Set(unique);
  signal?.throwIfAborted();
  const result = await sign(unique, ttl);
  signal?.throwIfAborted();
  if (result.error || !Array.isArray(result.data) || result.data.length !== unique.length) {
    throw Error("joint_frame_sign_unavailable");
  }
  const urls = new Map<string, URL>();
  for (const row of result.data) {
    if (row === null || typeof row !== "object" ||
        typeof row.path !== "string" || !expected.has(row.path) || urls.has(row.path)) {
      throw Error("joint_frame_scope");
    }
    if (row.error || typeof row.signedUrl !== "string" || !row.signedUrl) {
      throw Error("joint_frame_sign_unavailable");
    }
    let target: URL;
    try { target = new URL(row.signedUrl); }
    catch { throw Error("joint_frame_scope"); }
    if (target.protocol !== "https:" || target.origin !== base.origin ||
        target.username || target.password || target.hash ||
        target.pathname !== `/storage/v1/object/sign/${bucket}/${row.path}` ||
        !target.searchParams.get("token")) {
      throw Error("joint_frame_scope");
    }
    urls.set(row.path, target);
  }
  return urls;
}
