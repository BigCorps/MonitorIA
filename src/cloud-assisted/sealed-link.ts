/** Abre no navegador o link RTMP cifrado pela VM para a chave efêmera do operador. */
export type SealedLink = { epk: string; iv: string; ct: string };

export const b64u = (data: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(data as ArrayBuffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const fromB64u = (value: string) => Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4)), (c) => c.charCodeAt(0));

/** ECDH P-256 + HKDF-SHA256 + AES-256-GCM, espelho de seal_for_browser() no daemon. */
export async function openSealedLink(privateKey: CryptoKey, jobId: string, sealed: SealedLink) {
  const peer = await crypto.subtle.importKey("raw", fromB64u(sealed.epk), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, privateKey, 256);
  const hkdf = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode(jobId), info: new TextEncoder().encode("monitoria-cloud-link/v1") },
    hkdf, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64u(sealed.iv), additionalData: new TextEncoder().encode(jobId) }, key, fromB64u(sealed.ct));
  return new TextDecoder().decode(plain);
}
