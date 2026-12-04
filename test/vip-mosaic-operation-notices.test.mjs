import assert from "node:assert/strict";
import test from "node:test";
import { createOperationNotices, operationState } from "../tools/vip-mosaic-simulator/operation-notices.mjs";

test("notifica a perda após a tolerância e só confirma recuperação estável", () => {
  let now = 0;
  const messages = [];
  const notify = createOperationNotices((message) => messages.push(message), () => now);
  notify("capture");
  now = 59_999;
  notify("capture");
  assert.deepEqual(messages,[]);
  now++;
  notify("capture");
  notify("capture");
  assert.deepEqual(messages,["capture"]);
  notify("active");
  now += 29_999;
  notify("active");
  assert.deepEqual(messages,["capture"]);
  now++;
  notify("active");
  assert.deepEqual(messages,["capture","recovered"]);
});

test("o heartbeat sozinho não declara monitoramento ativo", () => {
  const connected = { paired:true,connection:"connected" };
  const permitted = { requestedRevision:"map",authorization:"allowed" };
  assert.equal(operationState({ready:false},null,connected,permitted),"capture");
  assert.equal(operationState({ready:true},null,connected,permitted),"waiting");
  assert.equal(operationState({ready:true},{observing:true,cameraSamples:[{status:"black"}]},connected,permitted),"partial");
});
