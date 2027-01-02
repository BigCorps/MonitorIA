import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {EVIDENCE_BUCKET, evidenceAdapter, type EvidenceTransport, type ExpectedEvidence, type Signature} from "../src/storage/r2-evidence";

const uuid = (k:number) => "10000000-0000-4000-8000-" + k.toString().padStart(12, "0");
const account = "a".repeat(32);
const scope = {organizationId:uuid(1), siteId:uuid(2), cameraId:uuid(3)};
const time = Date.parse("2027-01-01T12:02:05.321Z");
const data = Buffer.from("synthetic\x00media");
const tag = '"fixture"';
const asset: ExpectedEvidence = {...scope, assetId:uuid(4), generationId:uuid(5),
  kind:"sale-clip", sha256:createHash("sha256").update(data).digest("hex"),
  byteSize:data.length, expiresAtMs:time + 600_000};
const denied = /evidence_r2_unavailable/;

// No credentials, SDK, file system or network. The URL only exercises SDK output validation.
function url(req: Signature) {
  const params = new URLSearchParams({
    "X-Amz-Algorithm":"AWS4-HMAC-SHA256", "X-Amz-Credential":"TEST/20270101/auto/s3/aws4_request",
    "X-Amz-Expires":String(req.ttl), "X-Amz-Date":"20270101T120205Z",
    "X-Amz-SignedHeaders":req.method === "GET" ? "host;if-match" : "content-length;content-type;host;if-none-match",
    "X-Amz-Signature":"1".repeat(64),
  });
  return "https://" + account + ".r2.cloudflarestorage.com/" + EVIDENCE_BUCKET + "/" +
    req.object.key + "?" + params.toString();
}
function lab() {
  const controller = new AbortController();
  const state = {time, closed:0, sent:0, opened:0, signed:0, size:data.length,
    stream:[data.subarray(0,3),data.subarray(3)], status:200, etag:tag, encoded:false, mime:"video/mp4"};
  const port: EvidenceTransport = {
    async sign(req) {state.signed++; return url(req);},
    async put(obj, bytes) {
      state.sent++;
      assert.deepEqual(bytes, data);
      assert.equal(obj.mime, state.mime);
      return tag;
    },
    async open(obj, etag) {
      state.opened++;
      assert.equal(etag,tag);
      return {status:state.status, size:state.size, etag:state.etag, type:state.mime,
        encodedOrPartial:state.encoded, body:(async function*(){yield* state.stream;})(),
        close(){state.closed++;}};
    },
  };
  return {controller,state,port,store:evidenceAdapter(account,scope,port,controller.signal,() => state.time)};
}

test("disabled by an aborted request before any I/O", async () => {
  const {store,state,controller} = lab();
  controller.abort();
  await assert.rejects(store.upload(asset), denied);
  await assert.rejects(store.put(asset,data), denied);
  await assert.rejects(store.verify(asset,tag), denied);
  assert.equal(state.sent + state.opened + state.signed,0);
});
test("raw binary only, write-once and bounded upload", async () => {
  const {store,state} = lab();
  const grant = await store.upload(asset);
  assert.equal(grant.method, "PUT");
  assert.deepEqual(grant.headers,{"If-None-Match":"*", "Content-Type":"video/mp4", "Content-Length":String(data.length)});
  assert.equal(grant.expiresAtMs, Math.floor(time/1000)*1000 + 300_000);
  assert.equal(state.sent,0);
  const verified = await store.put(asset,data);
  assert.equal(verified.sha256,asset.sha256);
  assert.equal(verified.byteSize,data.length);
  assert.match(verified.key,/^evidencias\/v1\/[0-9a-f]{64}\.mp4$/);
  assert.ok(grant.url.includes(verified.key));
  assert.equal(state.sent,1); assert.equal(state.opened,1); assert.equal(state.closed,1);
});
test("reject mismatched caller scope, unsupported or malformed rows", async () => {
  const {store,state} = lab();
  const bad = [{organizationId:uuid(8)}, {siteId:uuid(8)}, {cameraId:uuid(8)},
    {generationId:"../x"}, {assetId:"?"}, {kind:"constructor"}, {kind:"live"},
    {byteSize:0},{byteSize:2**30},{byteSize:1.5}, {sha256:"foo"}, {expiresAtMs:NaN}];
  for (const change of bad) await assert.rejects(store.upload({...asset,...change} as ExpectedEvidence),denied);
  assert.equal(state.signed,0);
});
test("generation, digest, kind and asset ID are bound independently", async () => {
  const {store} = lab();
  const variants: ExpectedEvidence[] = [asset,{...asset,assetId:uuid(7)},
    {...asset,generationId:uuid(8)},{...asset,sha256:"a".repeat(64)},
    {...asset,kind:"event-clip"},{...asset,kind:"sale-preview"}];
  const urls = await Promise.all(variants.map(x => store.upload(x)));
  assert.equal(new Set(urls.map(x => new URL(x.url).pathname)).size, variants.length);
  assert.equal(urls.at(-1)?.headers["Content-Type"],"image/jpeg");
});
test("wrong input never reaches the object store",async()=>{
  const {store,state} = lab();
  await assert.rejects(store.put(asset,Buffer.alloc(data.length)),denied);
  await assert.rejects(store.put(asset,data.subarray(1)),denied);
  await assert.rejects(store.verify(asset,"*"),denied);
  assert.equal(state.sent+state.opened,0);
});
test("truncated, extended and hash-mismatched streams are closed and rejected", async () => {
  for (const stream of [[data.subarray(1)],[data,data],[Buffer.alloc(data.length)]]) {
    const {store,state} = lab();
    state.stream = stream;
    await assert.rejects(store.verify(asset,tag),denied);
    assert.equal(state.closed,1);
  }
});
test("wrong response headers or partial objects never qualify",async()=>{
  for(const change of [{mime:"text/plain"},{size:data.length+1},{status:206},{encoded:true},{etag:'"other"'}]){
    const {store,state} = lab();
    Object.assign(state,change);
    await assert.rejects(store.verify(asset,tag),denied);
    assert.equal(state.closed,1);
  }
});
test("no automatic replacement or retry on a failed put",async()=>{
  const {store,state,port} = lab();
  port.put=async()=>{state.sent++;throw Error("412 do not expose transport details");};
  await assert.rejects(store.put(asset,data),{message:"evidence_r2_unavailable"});
  assert.equal(state.sent,1); assert.equal(state.opened,0);
});
test("read requires matching private receipt and honors shorter live rights",async()=>{
  const {store,state} = lab();
  const receipt = await store.verify(asset,tag);
  const result = await store.read(asset,receipt);
  assert.equal(result.method,"GET"); assert.deepEqual(result.headers,{"If-Match":tag});
  assert.equal(result.expiresAtMs,Math.floor(time/1000)*1000+60_000);
  const short = await store.read({...asset,expiresAtMs:time+2722},receipt);
  assert.equal(short.expiresAtMs,Math.floor(time/1000)*1000+2000);
  await assert.rejects(store.read({...asset,generationId:uuid(7)},receipt),denied);
  await assert.rejects(store.read({...asset,expiresAtMs:time+999},receipt),denied);
  await assert.rejects(store.read(asset,{...receipt,sha256:"2".repeat(64)}),denied);
  await assert.rejects(store.read(asset,undefined as never),denied);
  assert.equal(state.signed,2);
});
test("grant is withheld if expiration passes during signing",async()=>{
  const {store,state,port} = lab();
  port.sign=async (req)=>{state.time=asset.expiresAtMs;return url(req);};
  await assert.rejects(store.upload(asset),denied);
  await assert.rejects(store.verify(asset,tag),denied);
  assert.equal(state.opened,0);
});
test("reject expiration at streamed read-back and close the body",async()=>{
  const {store,state,port} = lab();
  const open=port.open;
  port.open=async(...args)=>{const response=await open(...args);state.time=asset.expiresAtMs;return response;};
  await assert.rejects(store.verify(asset,tag),denied);
  assert.equal(state.closed,1);
});
test("signer cannot redirect, change path, omit the precondition or extend TTL", async()=>{
  for(const replace of [
    (s:string)=>s.replace(account,"b".repeat(32)),
    (s:string)=>s.replace(EVIDENCE_BUCKET,"other"),
    (s:string)=>s.replace("if-none-match","other"),
    (s:string)=>s.replace("Expires=300","Expires=301"),
    (s:string)=>s.replace("20270101T120205Z","20270101T120305Z"),
    (s:string)=>s+"&X-Amz-Expires=300",
    (s:string)=>s+"&other=bad",
    (s:string)=>s+"#extra",
  ]){
    const {store,port}=lab();
    port.sign=async(req)=>replace(url(req));
    await assert.rejects(store.upload(asset),denied);
  }
});
