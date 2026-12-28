import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { capturePilot, installSharedCapture, pilotFilter, pilotMotionPixels, RGB_BYTES } from "../agent/src/inference-pilot/shared-capture";

test("the shared decoder tap is opt-in and scoped to the authorized camera and session", async () => {
  const camera = "12345678-1234-1234-1234-123456789011";
  const session = "12345678-1234-1234-1234-123456789012";
  assert.equal(capturePilot(camera, session), null);
  const root = await mkdtemp(join(tmpdir(),"capture-pilot-"));
  try {
    const config=join(root,"config.json");
    await writeFile(config,JSON.stringify({capture:{token:"x".repeat(43),cameras:[camera]}}));
    assert.equal(await installSharedCapture(config),true);
    assert.equal(capturePilot(session,session),null);
    assert.equal(capturePilot(camera,null),null);
    assert.equal(typeof capturePilot(camera,session),"function");
    const gray=pilotMotionPixels(Buffer.alloc(RGB_BYTES,100));
    assert.equal(gray.length,160*90);
    assert.ok(gray.every(pixel=>pixel===100));
    assert.match(pilotFilter(),/select=.*prev_selected_t.*format=rgb24$/);
  } finally { await rm(root,{recursive:true,force:true}); }
});
