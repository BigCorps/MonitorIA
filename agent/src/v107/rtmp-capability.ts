export const rtmpSecretPattern = /^[A-Za-z0-9_-]{43}$/;
export const rtmpManagedPath = "~^live/[A-Za-z0-9_-]{43}(?:/liveStream_[A-Za-z0-9_-]{1,64})?$";

export function rtmpPublisherPath(secret: string) {
  if (!rtmpSecretPattern.test(secret)) throw new Error("invalid_path");
  return `~^live/${secret}(?:/liveStream_[A-Za-z0-9_-]{1,64})?$`;
}

export function matchesRtmpPublisher(path: unknown, secret: string) {
  return typeof path === "string" && new RegExp(rtmpPublisherPath(secret).slice(1)).test(path);
}

const encoder = new TextEncoder();

export function encodeRtmpBytes(bytes: Uint8Array) {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function decodeRtmpBytes(value: string) {
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
}

export async function createRtmpKey() {
  const key = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const publicKey = encodeRtmpBytes(new Uint8Array(await crypto.subtle.exportKey("raw", key.publicKey)));
  return { publicKey, privateKey: key.privateKey };
}

export async function deriveRtmpSession(privateKey: CryptoKey, peer: string, sessionId: string) {
  const publicKey = await crypto.subtle.importKey("raw", decodeRtmpBytes(peer), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveBits", "deriveKey"]);
  const salt = encoder.encode(sessionId);
  const options = { name: "HKDF", hash: "SHA-256", salt };
  const token = await crypto.subtle.deriveBits({ ...options, info: encoder.encode("MonitorIA RTMP publish v1") }, material, 256);
  const previewKey = await crypto.subtle.deriveKey(
    { ...options, info: encoder.encode("MonitorIA RTMP preview v1") },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
  );
  return { secret: encodeRtmpBytes(new Uint8Array(token)), previewKey };
}

export type RtmpPreview = { address: string; port: number; image?: string };

export async function sealRtmpPreview(key: CryptoKey, preview: RtmpPreview) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(preview))));
  return `${encodeRtmpBytes(iv)}.${encodeRtmpBytes(encrypted)}`;
}

export async function openRtmpPreview(key: CryptoKey, sealed: string): Promise<RtmpPreview> {
  const [iv, bytes] = sealed.split(".");
  if (!iv || !bytes) throw new Error("invalid_preview");
  const opened = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decodeRtmpBytes(iv) }, key, decodeRtmpBytes(bytes));
  return JSON.parse(new TextDecoder().decode(opened));
}
