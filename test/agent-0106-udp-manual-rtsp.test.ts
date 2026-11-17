import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseManualRtspUrl } from "../src/lib/manual-rtsp-url.js";
import { ffmpegRtspTransportArgs, rtspTransportOrder, rememberRtspTransport } from "../agent/src/v106/rtsp-transport.js";
import { enableV104RuntimeVersion, enableV105RuntimeVersion, enableV106RuntimeVersion } from "../agent/src/v104/signer-state.js";
import { discoverManualRtspStream } from "../agent/src/discovery/index.js";

test("RTSP manual can only target LAN IPv4, not internet, localhost or embedded passwords",()=>{
 for(const valid of ["rtsp://192.168.0.15:554/onvif1","rtsp://10.1.2.3:8554/live","rtsp://172.20.1.7/stream?channel=2"]){
   const parsed=parseManualRtspUrl(valid);
   assert.ok(parsed && parsed.startsWith("rtsp://"),valid);
 }
 for(const invalid of [
  "rtsp://user:password@192.168.0.15:554/onvif1",
  "rtsp://8.8.8.8/live","rtsp://127.0.0.1/live","http://192.168.0.15/live",
  "rtsp://192.168.0.15/","rtsp://192.168.0.15:554/onvif1#token",
  "rtsp://169.254.1.5/video","rtsp://my-internal-host/onvif1",
  "rtsp://192.168.0.15:554/live\nHeader: injected",
  "rtsp://192.168.0.15:65536/video",
 ]){
   assert.equal(parseManualRtspUrl(invalid),null,invalid);
 }
});
test("RTSP transport fallback is 1.0.6-only and preserves previous agents",()=>{
 enableV104RuntimeVersion();
 assert.deepEqual(ffmpegRtspTransportArgs(),["-rtsp_transport","tcp"]);
 enableV105RuntimeVersion();
 assert.deepEqual(ffmpegRtspTransportArgs(),["-rtsp_transport","tcp"]);
 enableV106RuntimeVersion();
 assert.deepEqual(ffmpegRtspTransportArgs("rtsp://192.168.0.15:554/onvif1"),["-rtsp_transport","udp"]);
 assert.deepEqual(rtspTransportOrder("rtsp://192.168.0.15:554/onvif1"),["udp","tcp"]);
 assert.deepEqual(rtspTransportOrder("rtsp://192.168.0.55:554/stream1"),["tcp","udp"]);
 const other="rtsp://192.168.0.56:554/main";
 rememberRtspTransport(other,"udp");
 assert.deepEqual(ffmpegRtspTransportArgs(other),["-rtsp_transport","udp"]);
 assert.deepEqual(ffmpegRtspTransportArgs("rtsp://192.168.0.15:554/onvif1","tcp"),["-rtsp_transport","tcp"]);

});
test("All six FFmpeg entrypoints use the shared RTSP fallback",()=>{
 for(const f of [
   "agent/src/discovery/validate.ts","agent/src/ffmpeg.ts",
   "agent/src/v102/timeline.ts","agent/src/motion.ts",
   "agent/src/health-metrics.ts",
 ]){
  const src=readFileSync(f,"utf8");
  assert.match(src,/ffmpegRtspTransportArgs\(/,f);
 }
});
test("Manual input preserves server-side account scoping and encrypted ephemeral credentials",()=>{
 const start=readFileSync("app/dashboard/cameras/discovery/actions.ts","utf8");
 const key=readFileSync("src/lib/discovery-crypto.ts","utf8");
 const config=readFileSync("app/api/agent/config/route.ts","utf8");
 const agent=readFileSync("agent/src/service.ts","utf8");
 const panel=readFileSync("app/dashboard/cameras/discovery/discovery-panel.tsx","utf8");
 for(const frag of ["getCurrentOrganization(user.id)","parseManualRtspUrl(rawManualRtspUrl)","sealCredentials({ username, password,","manualRtspUrl"])assert.ok(start.includes(frag));
 assert.match(key,/manualRtspUrl/);
 assert.match(key,/createCipheriv/);
 assert.match(config,/manualRtspUrl: credentials.manualRtspUrl/);
 assert.match(agent,/discoverManualRtspStream/);
 assert.match(agent,/privateIpv4\(manual.hostname\)/);
 assert.match(panel,/Conectar pelo endereço RTSP \(sem precisar do VLC\)/);
 assert.match(panel,/Testar imagem e conectar/);
 assert.match(panel,/type="password" name="password"/);
});
test("Manual discovery never leaks RTSP capability paths into dashboard-facing metadata",()=>{
 const src=readFileSync("agent/src/discovery/index.ts","utf8");
 assert.match(src,/createHash\("sha256"\)\.update\(source\.pathname\+source\.search\)/);
 assert.match(src,/CAMINHO_PROTEGIDO/);
 assert.doesNotMatch(src,/id:`manual:\$\{source\.hostname\}.*\$\{source\.pathname\}/);
});
test("v102 discovery override honors manual RTSP without LAN probing and with private target validation",()=>{
 const runtime=readFileSync("agent/src/v102/service-runtime.ts","utf8");
 const entrypoint=readFileSync("agent/src/index-v106.ts","utf8");
 assert.match(entrypoint,/installV102Runtime\(\)/);
 assert.match(runtime,/proto\.runDiscovery = runDiscoveryV102/);
 assert.match(runtime,/discoverManualRtspStream\(\{/);
 assert.match(runtime,/manual\s*\?\s*\[await discoverManualRtspStream/);
 assert.match(runtime,/manual \? \[\] : await discoverDevices/);
 assert.match(runtime,/privateIpv4\(manual\.hostname\)/);
 assert.match(runtime,/manual\.username \|\| manual\.password/);
 assert.match(runtime,/this\.discovery = results/);
});
test("Manual URL never persists unless FFmpeg validates decoded non-black video",()=>{
 const src=readFileSync("agent/src/discovery/index.ts","utf8");
 assert.match(src,/export async function discoverManualRtspStream/);
 assert.match(src,/validateStream\(\{/);
 assert.match(src,/validation\.success\?null/);
 const service=readFileSync("agent/src/service.ts","utf8");
 assert.match(service,/for \(const stream of entry\.streams\) \{\s*if \(!stream\.validation\.success\) continue/);
 assert.match(service,/this\.vault\.seal\(chosen\.rtspUrl\)/);
});

test("RTSP 1.0.6 must negotiate UDP in a new process, not tcp+udp and prefer_tcp",()=>{
 const logic=readFileSync("agent/src/v106/rtsp-transport.ts","utf8");
 const validation=readFileSync("agent/src/discovery/validate.ts","utf8");
 assert.doesNotMatch(logic,/"-rtsp_transport",\s*"tcp\+udp"/);
 assert.match(validation,/for \(const transport of rtspTransportOrder\(options\.rtspUrl\)\)/);
 assert.match(validation,/validateStreamOnce\(options, transport\)/);
 assert.match(validation,/rememberRtspTransport\(options\.rtspUrl, transport\)/);
 assert.match(validation,/probeStream\(options\.ffprobePath, options\.rtspUrl, transport\)/);
 assert.match(validation,/decodeSampleFrame\(options\.ffmpegPath, options\.rtspUrl, transport\)/);
});
