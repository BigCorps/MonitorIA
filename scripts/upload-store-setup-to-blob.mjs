import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { put } from "@vercel/blob";

const filename = process.argv[2];
if (!filename) throw new Error("Caminho do EXE Store assinado obrigatorio.");
if (!/MonitorIA-Store-Setup\.exe$/i.test(filename)) throw new Error("Aceito apenas EXE da Store, nunca instalador Windows 24/7.");
const token = process.env.BLOB_READ_WRITE_TOKEN;
if (!token) throw new Error("BLOB_READ_WRITE_TOKEN nao configurado.");
if (statSync(filename).size < 5_000_000) throw new Error("Pacote Store incompleto.");

const bytes = readFileSync(filename);
if (bytes.subarray(0,2).toString("ascii") !== "MZ") throw new Error("Arquivo nao e executavel Windows.");
const sha = createHash("sha256").update(bytes).digest("hex");
const path = "agent/1.0.5/MonitorIA-Store-Setup.exe";
const { url } = await put(path, bytes, {
  token,
  access: "public",
  addRandomSuffix: false,
  allowOverwrite: false,
  multipart: true,
  contentType: "application/octet-stream"
});
if (!url || !url.startsWith("https://") || !url.endsWith("/" + path)) {
  throw new Error("O Blob retornou um caminho diferente do esperado; conferir manualmente.");
}
console.log("STORE_BLOB_URL=" + url);
console.log("STORE_SHA256=" + sha);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    "\n### Vercel Blob Store 1.0.5 publicado\nURL: " + url + "\nSHA256: " + sha + "\n");
}
