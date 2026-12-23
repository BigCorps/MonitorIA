import { test } from "node:test";
import assert from "node:assert/strict";
import { readAgentInstallation } from "../src/lib/agent-installation-read";

const key = { agent_id: "a", key_id: "k", public_key_pem: "fixture", installation_platform: "win32" };
const unexpected = async (): Promise<never> => { throw new Error("extra read"); };

test("embedded key and explicit missing key need no second lookup", async () => {
  assert.equal(await readAgentInstallation({id:"a",installation:key}, unexpected),key);
  assert.equal(await readAgentInstallation({id:"a",installation:null}, unexpected),null);
});
test("invalid embedded data never downgrades to bearer", async () => {
  for (const installation of [undefined, false, [], [key], {}, {...key,agent_id:"b"}, {...key,key_id:""}])
    assert.equal(await readAgentInstallation({id:"a",installation},unexpected),undefined);
});
test("missing projection requires authoritative lookup, including on error", async () => {
  const agent = {id:"a"};
  assert.equal(await readAgentInstallation(agent,async()=>({data:key,error:null})),key);
  assert.equal(await readAgentInstallation(agent,async()=>({data:null,error:true})),undefined);
  assert.equal(await readAgentInstallation(agent,async()=>({data:null,error:null})),null);
});
