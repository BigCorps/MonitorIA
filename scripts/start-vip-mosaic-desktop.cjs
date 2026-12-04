const { createInterface } = require("node:readline");
const { spawn } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");
const runtime = __dirname;
const { backend } = JSON.parse(readFileSync(path.join(runtime, "pilot.json"), "utf8"));
const tools = path.join(runtime, "..", "tools");
const windows = process.env.SystemRoot;
if (process.platform !== "win32" || !windows || !path.isAbsolute(windows)) process.exit(1);
const edge = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]
  .filter((folder) => folder && path.isAbsolute(folder))
  .map((folder) => path.join(folder, "Microsoft", "Edge", "Application", "msedge.exe"))
  .find(existsSync);
if (!edge || !process.env.LOCALAPPDATA) process.exit(1);
const editorProfile = path.join(process.env.LOCALAPPDATA, "MonitorIA-VIP", "EditorProfile");
let quitting = false;
let editorRequested = !process.argv.includes("--background");
let editorOpened = false;
const child = spawn(process.execPath, [path.join(runtime, "server.mjs")], {
  windowsHide: true,
  env: {
    SystemRoot: windows, LOCALAPPDATA: process.env.LOCALAPPDATA, TEMP: process.env.TEMP,
    MONITORIA_VIP_PACKAGED: "1", MONITORIA_VIP_EDITOR_PAIRING_ORIGIN: backend,
    MONITORIA_VIP_CAPTURE_EXECUTABLE: path.join(tools, "MonitorIA-VIP-CapturePreview.exe"),
    MONITORIA_VIP_FFMPEG: path.join(tools, "ffmpeg.exe"),
    MONITORIA_VIP_FFPROBE: path.join(tools, "ffprobe.exe"),
    MONITORIA_VIP_OCR_EXECUTABLE: path.join(tools, "ocr", "tesseract.exe"),
    MONITORIA_VIP_OCR_LANGUAGE: "por+eng", TESSDATA_PREFIX: path.join(tools, "ocr", "tessdata"),
  },
  stdio: ["ignore", "pipe", "ignore", "ipc"],
});
let address = "";
let lastEditorLaunch = -Infinity;
function showEditor() {
  if (!opened || quitting || performance.now() - lastEditorLaunch < 2_000) return;
  lastEditorLaunch = performance.now();
  const editor = spawn(edge, [`--app=${address}`, `--user-data-dir=${editorProfile}`, "--no-first-run", "--force-renderer-accessibility"],
    { detached: true, stdio: "ignore", windowsHide: true });
  editor.on("spawn", () => { editorOpened = true; });
  editor.on("error", () => child.kill());
  editor.unref();
}
const notices = new Map([["capture","C"],["connection","I"],["review","V"],["processing","P"],
  ["pending","E"],["partial","S"],["recovered","R"]]);
child.on("message", ({ notice } = {}) => {
  const code = notices.get(notice);
  if (code && !quitting) process.stdout.write(code);
});
process.stdout.on("error", () => undefined);
const commands = createInterface({ input: process.stdin, crlfDelay: Infinity });
commands.on("line", (line) => {
  if (line === "show") { editorRequested = true; showEditor(); }
  if (line === "quit" && !quitting) {
    quitting = true;
    if (child.connected) child.send("shutdown", (error) => { if (error) child.kill(); });
    else child.kill();
  }
});
let opened = false;
const timer = setTimeout(() => { if (!opened) child.kill(); }, 10_000);
child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  if (opened) return;
  address += chunk;
  if (address.length > 240) child.kill();
  else if (address.endsWith("\n")) {
    address = address.trim();
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/#sessao=[\w-]{43}&parear=1&captura=1$/.test(address)) {
      child.kill();
      return;
    }
    opened = true;
    if (editorRequested) showEditor();
    clearTimeout(timer);
  }
});
child.on("error", () => process.exit(1));
child.once("close", (code) => process.exit(quitting ? 0 : code || (editorOpened ? 0 : 1)));
process.once("exit", () => child.kill());
