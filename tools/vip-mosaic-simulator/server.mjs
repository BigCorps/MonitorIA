import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const [{ outputFiles }, html] = await Promise.all([
  build({
    entryPoints: [fileURLToPath(new URL("./simulator.ts", import.meta.url))],
    platform: "browser",
    bundle: true,
    write: false,
  }),
  readFile(new URL("./index.html", import.meta.url)),
]);

const files = new Map([
  ["/", ["text/html; charset=utf-8", html]],
  ["/simulator.js", ["text/javascript; charset=utf-8", outputFiles[0].contents]],
]);
const server = createServer((request, response) => {
  const resource = files.get((request.url ?? "").split("?")[0]);
  if (!resource || request.method !== "GET") { response.writeHead(404).end(); return; }
  response.writeHead(200, {
    "Content-Type": resource[0], "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'",
    "X-Content-Type-Options": "nosniff",
  }).end(resource[1]);
});
server.listen(Number(process.env.VIP_SIMULATOR_PORT ?? 0), "127.0.0.1", () => {
  process.stdout.write(`http://127.0.0.1:${server.address().port}/\n`);
});
