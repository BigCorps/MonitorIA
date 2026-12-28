import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";

export const WIDTH = 640;
export const HEIGHT = 360;
export const RGB_BYTES = WIDTH * HEIGHT * 3;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
const endPoint = "http://127.0.0.1:8788/v1/hybrid/capture";

type CaptureConfiguration = { token: string; cameras: Set<string> };
let configuration: CaptureConfiguration | undefined;

export async function installSharedCapture(path: string) {
  try {
    if ((await stat(path)).size > 16_384) return false;
    const object = JSON.parse(await readFile(path, "utf8")) as { capture?: { token?: string; cameras?: string[] } };
    const capture = object.capture;
    if (!capture?.token || !tokenFormat.test(capture.token) || !Array.isArray(capture.cameras) ||
        capture.cameras.length < 1 || capture.cameras.length > 2 ||
        !capture.cameras.every(id => uuid.test(id)) || new Set(capture.cameras).size !== capture.cameras.length) return false;
    configuration = { token: capture.token, cameras: new Set(capture.cameras) };
    return true;
  } catch {
    return false;
  }
}

export function pilotFilter() {
  // PTS selection retains real frames. Unlike fps, it cannot manufacture replicas.
  return `select=isnan(prev_selected_t)+gte(t-prev_selected_t\\,0.2),scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=rgb24`;
}

export function pilotMotionPixels(color: Buffer) {
  const gray = Buffer.alloc(160 * 90);
  for (let row = 0; row < 90; row++) {
    for (let column = 0; column < 160; column++) {
      const offset = ((row * 4 + 2) * WIDTH + column * 4 + 2) * 3;
      gray[row * 160 + column] = (77 * color[offset]! + 150 * color[offset + 1]! + 29 * color[offset + 2]!) >> 8;
    }
  }
  return gray;
}

export function sharedCaptureEnabled(cameraId: string) {
  return configuration?.cameras.has(cameraId) === true;
}

export function capturePilot(cameraId: string, sessionId: string | null | undefined) {
  const config = configuration;
  if (!sessionId || !uuid.test(sessionId) || !config?.cameras.has(cameraId)) return null;
  let generation = randomUUID();
  let previousWall: number | undefined;
  let previousClock = 0;
  let lastGray: Buffer | undefined;
  let lastSample = -Infinity;
  let boostUntil = 0;
  let sequence = 0;
  let sending = false;
  return (bytes: Buffer, gray: Buffer, capturedAt: number, clock: number) => {
    if (previousWall !== undefined && (capturedAt < previousWall ||
        Math.abs((capturedAt - previousWall) - (clock - previousClock)) > 3000)) {
      generation = randomUUID();
      sequence = 0;
      lastGray = undefined;
      lastSample = -Infinity;
      boostUntil = 0;
    }
    previousWall = capturedAt;
    previousClock = clock;
    if (lastGray) {
      let changed = 0;
      for (let i = 0; i < gray.length; i += 4) {
        if (Math.abs(gray[i]! - lastGray[i]!) >= 18) changed++;
      }
      if (changed / (gray.length / 4) >= .018) boostUntil = clock + 2000;
    }
    lastGray = gray;
    const interval = clock <= boostUntil ? 250 : 1400;
    if (clock - lastSample < interval) return;
    lastSample = clock;
    sequence++;
    if (sending) return; // No capture backpressure. The missing sequence is observable.
    sending = true;
    void fetch(endPoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(900),
      headers: {
        authorization: "Bearer " + config.token, "content-type": "application/octet-stream",
        "x-camera-id": cameraId, "x-capture-session": sessionId, "x-capture-generation": generation,
        "x-capture-sequence": String(sequence), "x-captured-at": new Date(capturedAt).toISOString(),
      },
      body: new Uint8Array(bytes),
    }).then(response => response.body?.cancel()).catch(() => undefined).finally(() => { sending = false; });
  };
}
