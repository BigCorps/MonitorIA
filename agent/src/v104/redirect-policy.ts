/**
 * V1.0.4 redirects must not disclose pairing codes, bearer tokens, request
 * bodies, camera evidence or installation proofs to arbitrary subdomains.
 *
 * The only allowed cross-origin hop is the known canonical www/main pair.
 * Other endpoints (including Preview) may redirect only within their exact
 * origin; existing v1.0.3 behavior remains frozen and unaffected.
 */
export function isTrustedV104AgentRedirect(current: URL, next: URL): boolean {
  if (current.origin === next.origin) return true;
  const trusted = new Set(["monitoria.cam", "www.monitoria.cam"]);
  return current.protocol === "https:" &&
    next.protocol === "https:" &&
    trusted.has(current.hostname.toLowerCase()) &&
    trusted.has(next.hostname.toLowerCase()) &&
    (current.port === "" || current.port === "443") &&
    (next.port === "" || next.port === "443");
}
