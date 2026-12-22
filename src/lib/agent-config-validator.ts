import { createHash } from "node:crypto";

// The clock is refreshed separately on a validated response.
export function conditionalConfigHeaders(payload: object, serverTime: string) {
  return {
    ETag: 'W/"cfg1-' + createHash("sha256").update(JSON.stringify(payload)).digest("hex") + '"',
    "Cache-Control": "private, no-store",
    "X-Monitoria-Server-Time": serverTime,
    Vary: "Authorization, X-Monitoria-Config-Validator",
  };
}
