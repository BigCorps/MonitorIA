import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import OpenAI from "openai";
import { challengePng, matchesChallenge, probeLightning } from "../src/vision/deepinfra-image-probe";
const expected = { background: "red", shape: "circle", count: 3 } as const;
test("probe PNG is a valid RGB image with visible black shapes and no answer text", () => {
  const png = challengePng(expected);
  assert.deepEqual([...png.subarray(0,8)], [137,80,78,71,13,10,26,10]);
  assert.equal(png.readUInt32BE(16), 256);
  let at=8; const parts: Buffer[]=[];
  while(at<png.length){ const size=png.readUInt32BE(at); const type=png.subarray(at+4,at+8).toString();if(type==="IDAT")parts.push(png.subarray(at+8,at+8+size));at+=12+size; }
  const pixels=inflateSync(Buffer.concat(parts));
  assert.deepEqual([...pixels.subarray(1,4)], [255,60,60]);
  assert.deepEqual([...pixels.subarray(128*769+1+64*3,128*769+1+64*3+3)], [0,0,0]);
});
test("generic acknowledgements and wrong image facts fail the objective gate", () => {
  assert.equal(matchesChallenge("I can see it", expected), false);
  assert.equal(matchesChallenge('{"background":"blue","shape":"circle","count":3}', expected), false);
  assert.equal(matchesChallenge(JSON.stringify(expected), expected), true);
});
test("image request rejection is persisted without treating it as vision success", async () => {
  const client=new OpenAI({apiKey:"mock",baseURL:"https://api.deepinfra.com/v1/openai",maxRetries:0,fetch:async(_url,init)=>{
    const body=JSON.parse(String(init?.body));
    assert.equal(body.model,"nvidia/NVIDIA-Nemotron-3.5-Lightning");
    assert.ok(body.messages[0].content[1].image_url.url.startsWith("data:image/png;base64,"));
    assert.ok(!body.messages[0].content[0].text.includes('"background":"red"'));
    return new Response(JSON.stringify({error:{message:"model does not support image input",type:"invalid_request_error"}}),{status:400,headers:{"content-type":"application/json"}});
  }});
  const result=await probeLightning(client,expected);
  assert.equal(result.passed,false);assert.equal(result.status,"request_error");assert.equal(result.estimatedCostUsd,null);
  assert.equal((result as any).httpStatus,400);
});
