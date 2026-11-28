import { createHmac, timingSafeEqual } from "node:crypto";

export function protectPilotToken(secret: string, siteId: string, pairingId: string, bindingId: string, expires: number) {
  const signature = createHmac("sha256", secret)
    .update(JSON.stringify(["protect-pilot-pairing-v1", siteId, pairingId, bindingId, expires]))
    .digest("hex");
  return [pairingId, expires, signature].join(".");
}

export function verifyProtectPilotToken(
  bearer: string, secret: string, siteId: string, bindingId: string, deadline: number, now: number,
) {
  const match = /^Bearer ([0-9a-f-]{36})\.([0-9]{13})\.([a-f0-9]{64})$/.exec(bearer);
  if (!match) return null;
  const expires = Number(match[2]);
  if (!(expires > now && expires <= deadline)) return null;
  const expected = protectPilotToken(secret, siteId, match[1], bindingId, expires);
  return timingSafeEqual(Buffer.from(bearer.slice(7)), Buffer.from(expected)) ? match[1] : null;
}
