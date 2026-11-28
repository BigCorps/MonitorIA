/** Android private pilot is independent from desktop rollout/version and OFF by default. */
export function androidPilotEnabled(value = process.env.MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED): boolean {
  return value === "true";
}
export const ANDROID_AGENT_VERSION = "0.2.3-private";
export const ANDROID_CONVENTIONAL_MAX_CAMERAS = 2;
export function androidConventionalEnabled(value = process.env.MONITORIA_ANDROID_CONVENTIONAL_ENABLED): boolean {
  return value === "true";
}
function ordinaryAndroidPathAllowed(path: string): boolean {
  return path === "/api/agent/android/config" || path === "/api/agent/heartbeat" ||
    path === "/api/agent/v2/clips/pending" ||
    /^\/api\/agent\/clips\/[a-f0-9-]{36}\/complete$/i.test(path) ||
    /^\/api\/agent\/cameras\/[a-f0-9-]{36}\/(session|status)$/i.test(path) ||
    /^\/api\/agent\/android\/cameras\/[a-f0-9-]{36}\/events$/i.test(path);
}
export function androidConventionalPathAllowed(path: string): boolean {
  return ordinaryAndroidPathAllowed(path) || /^\/api\/agent\/cameras\/[a-f0-9-]{36}\/snapshot$/i.test(path);
}
export function androidPathAllowed(path: string): boolean {
  return ordinaryAndroidPathAllowed(path) || path === "/api/agent/pdv/sequences" ||
    path === "/api/agent/pdv/sale-clips/pending" || /^\/api\/agent\/pdv\/sale-clips\/[a-f0-9-]{36}\/complete$/i.test(path) ||
    /^\/api\/agent\/android\/cameras\/[a-f0-9-]{36}\/pdv\/sequences$/i.test(path);
}
export function validAndroidAuthorization(row: { enabled?: boolean; expires_at?: string; maximum_cameras?: number; camera_ids?: unknown; second_camera_validated_at?: string | null }, now = Date.now()): boolean {
  const ids = row.camera_ids;
  return row.enabled === true && Number.isFinite(Date.parse(row.expires_at ?? "")) && Date.parse(row.expires_at!) > now &&
    (row.maximum_cameras === 1 || (row.maximum_cameras === 2 && Boolean(row.second_camera_validated_at))) &&
    Array.isArray(ids) && ids.length >= 1 && ids.length <= row.maximum_cameras && new Set(ids).size === ids.length &&
    ids.every(id => typeof id === "string" && /^[a-f0-9-]{36}$/i.test(id));
}
