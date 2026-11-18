import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { b64u, openSealedLink } from "../src/cloud-assisted/sealed-link";

test("link selado pelo daemon Python abre só com a chave efêmera do navegador e o mesmo job", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const recipient = b64u(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jobId = "00000000-0000-4000-8000-000000000001";
  const url = `rtmp://45.231.133.85:21000/live/${"a".repeat(43)}`;
  const sealed = JSON.parse(execFileSync("python3", ["-c", `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('p','infra/cloud-assisted/provisionerd.py');p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
print(json.dumps(p.seal_for_browser(sys.argv[1],sys.argv[2],sys.argv[3])))`, url, recipient, jobId]).toString());
  assert.equal((await openSealedLink(pair.privateKey, jobId, sealed)), url);
  await assert.rejects(() => openSealedLink(pair.privateKey, "00000000-0000-4000-8000-000000000002", sealed));
  const other = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  await assert.rejects(() => openSealedLink(other.privateKey, jobId, sealed));
});
