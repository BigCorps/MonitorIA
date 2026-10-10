/** Prepared integration runner. Only explicitly approved LOCAL synthetic runtimes. */
import { readFile,writeFile } from "node:fs/promises";
import { runIntegratedSmoke } from "../src/assistant/integrated-smoke-v3";
try {
  const path=process.env.MONITORIA_SMOKE_MANIFEST;
  if(!path)throw new Error("local_manifest_required");
  const report=await runIntegratedSmoke(JSON.parse(await readFile(path,"utf8")),process.env);
  await writeFile('work/integrated-smoke-v3-results.json',JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
} catch {
  // Never serialize cookies, tokens, request/response bodies or signed URLs.
  console.error("Smoke integrado não aprovado/concluído; conferir configuração local e asserções sem publicar credenciais.");
  process.exitCode=1;
}
