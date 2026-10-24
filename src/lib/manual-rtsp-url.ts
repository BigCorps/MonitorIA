/**
 * Allows the customer to supply the path that their camera vendor documents.
 * This is local-device RTSP only. Credentials are kept in separate encrypted
 * fields, and the address may never target a public/cloud IP.
 */
export function parseManualRtspUrl(value: string): string | null {
  if (typeof value !== "string" || value.length > 512 || /[\u0000-\u0020\u007f]/.test(value)) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "rtsp:" || url.username || url.password || url.hash) return null;
  const parts=url.hostname.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n)=>!Number.isInteger(n) || n<0 || n>255) || url.hostname !== parts.join(".")) return null;
  const [a,b]=parts;
  if (!(a===10 || (a===172 && b>=16 && b<=31) || (a===192 && b===168))) return null;
  if (url.port && !(Number(url.port)>=1 && Number(url.port)<=65535)) return null;
  if (!url.pathname || url.pathname==="/") return null;
  return url.toString();
}
