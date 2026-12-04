import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { MosaicWindow } from "../../agent/src/vip-mosaic/layout";

export type SimulatorFrame = Omit<MosaicWindow, "tiles"> & {
  assignments: MosaicWindow["tiles"];
  content: "mosaic" | "menu";
  jpeg: string;
};

export function simulatorChildEnvironment(): NodeJS.ProcessEnv {
  // Test provider keys and deployment credentials stay in the parent process.
  const inherited = new Set(["path", "systemroot", "windir", "systemdrive", "comspec", "pathext",
    "localappdata", "appdata", "userprofile", "home", "temp", "tmp", "tmpdir", "lang"]);
  return { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => inherited.has(name.toLowerCase()))), NODE_ENV: "test" };
}

async function readAddress(stream: NodeJS.ReadableStream, pattern: RegExp) {
  return new Promise<string>((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => { cleanup(); reject(new Error("mosaic_simulator_start_timeout")); }, 12_000);
    const listener = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4096);
      const match = output.match(pattern);
      if (match?.[0]) { cleanup(); resolve(match[0]); }
    };
    function cleanup() {
      clearTimeout(timer);
      stream.removeListener("data", listener);
    }
    stream.on("data", listener);
  });
}

export async function withSimulatorBrowser<T>(run: (capture: {
  open: (group: number, layout: string, dense?: boolean, resolution?: number) => Promise<void>;
  take: (time: number) => Promise<SimulatorFrame>;
  swap: () => Promise<void>;
  loseSignal: (lost: boolean, dense?: boolean) => Promise<void>;
}) => Promise<T>): Promise<T> {
  const profile = await mkdtemp(path.join(tmpdir(), "vip-mosaic-chromium-"));
  const env = simulatorChildEnvironment();
  const server = spawn(process.execPath, ["--import", "tsx", "tools/vip-mosaic-simulator/server.mjs"], { env, stdio: ["ignore", "pipe", "inherit"] });
  const browser = spawn(process.env.MONITORIA_VIP_CHROMIUM ?? "chromium", [
    "--headless", "--disable-dev-shm-usage", "--disable-background-networking", "--no-proxy-server",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { env, stdio: ["ignore", "ignore", "pipe"] });
  let socket: WebSocket | undefined;
  try {
    const [origin, endpoint] = await Promise.race([
      Promise.all([readAddress(server.stdout, /http:\/\/127\.0\.0\.1:\d+/),
        readAddress(browser.stderr, /ws:\/\/127\.0\.0\.1:\d+/)]),
      once(browser, "exit").then(() => { throw new Error("mosaic_simulator_browser_exited"); }),
      once(server, "exit").then(() => { throw new Error("mosaic_simulator_server_exited"); }),
    ]);
    const tabs = await (await fetch(endpoint.replace("ws:", "http:") + "/json/list", {
      signal: AbortSignal.timeout(5_000),
    })).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const page = tabs.find((tab) => tab.type === "page")?.webSocketDebuggerUrl;
    if (!page || new URL(page).hostname !== "127.0.0.1") throw new Error("mosaic_simulator_no_page");
    socket = new WebSocket(page);
    const connection = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("mosaic_simulator_debug_timeout")), 5000);
      connection.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      connection.addEventListener("error", () => { clearTimeout(timer); reject(new Error("mosaic_simulator_debug_failed")); }, { once: true });
    });

    let sequence = 0;
    async function execute<T>(method: string, params: object): Promise<T> {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { cleanup(); reject(new Error("mosaic_simulator_command_timeout")); }, 8_000);
        function cleanup() {
          clearTimeout(timer);
          connection.removeEventListener("message", onMessage);
        }
        function onMessage(message: MessageEvent) {
          const response = JSON.parse(String(message.data));
          if (response.id !== id) return;
          cleanup();
          if (response.error || response.result?.exceptionDetails) reject(new Error("mosaic_simulator_command_failed"));
          else resolve(response.result as T);
        }
        connection.addEventListener("message", onMessage);
        connection.send(JSON.stringify({ id, method, params }));
      });
    }

    async function evaluate<T>(expression: string) {
      return (await execute<{ result: { value: T } }>("Runtime.evaluate", { expression, returnByValue: true })).result.value;
    }
    return await run({
      open: async (group, layout, dense, resolution) => {
        const query = new URLSearchParams({ validation: "1", group: String(group), layout, scenario: dense ? "busy" : "barrier" });
        if (resolution) query.set("resolution",String(resolution));
        await execute("Page.navigate", { url: origin + "/?" + query });
        for (let attempt = 0; attempt < 40; attempt++) {
          if (await evaluate<boolean>(`location.search === ${JSON.stringify("?" + query)} && !!window.takeMosaicValidationFrame`)) return;
          await wait(100);
        }
        throw new Error("mosaic_simulator_canvas_unavailable");
      },
      take: (time) => evaluate<SimulatorFrame>(`window.takeMosaicValidationFrame(${JSON.stringify(time)})`),
      loseSignal: async (lost, dense) => { await evaluate(`document.querySelector('#scenario').value = ${JSON.stringify(lost ? "black" : dense ? "busy" : "barrier")}`); },
      swap: async () => { await evaluate("document.querySelector('#swap').click()"); },
    });
  } finally {
    socket?.close();
    server.kill();
    if (browser.exitCode === null && browser.signalCode === null && browser.pid) {
      const stopped = once(browser, "exit", { signal: AbortSignal.timeout(5_000) });
      browser.kill();
      await stopped.catch(() => undefined);
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
