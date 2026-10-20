/**
 * Only public MCP protocol discovery is anonymous. Never allow a tools/call,
 * batch with protected methods, or unrecognized JSON-RPC method through.
 * Clone reads leave the original body available to the MCP transport.
 */
const DISCOVERY_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "tools/list",
  "ping",
  "server/discover",
]);
const MAX_DISCOVERY_BYTES = 64 * 1024;

async function readBoundedBody(request: Request): Promise<string | null> {
  const claimedSize = Number(request.headers.get("content-length"));
  if (Number.isFinite(claimedSize) && claimedSize > MAX_DISCOVERY_BYTES) return null;
  const reader = request.clone().body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_DISCOVERY_BYTES) {
        // Do not await cancellation of a cloned tee stream: the other
        // branch is intentionally unread and could keep cancellation pending.
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    return body + decoder.decode();
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export async function isPublicMcpDiscoveryRequest(request: Request): Promise<boolean> {
  // Stateless Streamable HTTP returns 405 for a GET, never sensitive data.
  if (request.method === "GET") return true;
  if (request.method !== "POST") return false;
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return false;
  }
  const body = await readBoundedBody(request);
  if (!body) return false;
  try {
    const parsed: unknown = JSON.parse(body);
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    return messages.length > 0 && messages.every((message) => {
      if (!message || typeof message !== "object" || Array.isArray(message)) return false;
      const method = (message as { method?: unknown }).method;
      return typeof method === "string" && DISCOVERY_METHODS.has(method);
    });
  } catch {
    return false;
  }
}
