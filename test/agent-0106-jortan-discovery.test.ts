import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";
import { readFileSync } from "node:fs";
import { buildCandidateUrl, candidatesFor, normalizeForRegistry, normalizeVendor } from "../agent/src/discovery/catalog";
import { describeStatusMessage, describeStream } from "../agent/src/discovery/rtsp";
const credentials={username:"camera.user",password:"Test!@:/?%"};

test("Jortan / Yoosee / OEM share the correct RTSP family",()=>{
 for(const name of ["Jortan","YOOSEE","Yoosee WiFi","Gwell OEM","YYP2P"])assert.equal(normalizeVendor(name),"yoosee");
 const matches=candidatesFor({vendor:"Jortan"});
 assert.ok(matches.some(c=>c.pathTemplate==="/onvif1"&&c.defaultPort===554));
 assert.ok(matches.some(c=>c.pathTemplate==="/onvif2"&&c.defaultPort===554));
 for(const candidate of matches.filter(c=>["/onvif1","/onvif2"].includes(c.pathTemplate))){
   assert.notEqual(candidate.validationLevel,"hardware_validated");
   assert.equal(candidate.testedModels.length,0);
 }
});
test("unknown cameras receive the ONVIF-named RTSP paths before generic fallbacks",()=>{
 const paths=candidatesFor({vendor:null}).map(c=>c.pathTemplate);
 assert.ok(paths.indexOf("/onvif1")>=0);
 assert.ok(paths.indexOf("/onvif2")>=0);
 assert.ok(paths.indexOf("/onvif1")<paths.indexOf("/stream0"));
 assert.ok(paths.indexOf("/onvif2")<paths.indexOf("/stream0"));
 assert.equal(paths.filter(path=>path==="/onvif1").length,1);
 assert.equal(paths.filter(path=>path==="/onvif2").length,1);
 const vendorPaths=candidatesFor({vendor:"Jortan"}).map(c=>c.pathTemplate);
 assert.equal(vendorPaths.filter(path=>path==="/onvif1").length,1);
 assert.equal(vendorPaths.filter(path=>path==="/onvif2").length,1);
});
test("RTSP credentials stay local, encoded, and never reach compatibility records",()=>{
 const candidate=candidatesFor({vendor:"Jortan"}).find(c=>c.pathTemplate==="/onvif1");
 assert.ok(candidate);
 const url=buildCandidateUrl({candidate,host:"192.168.0.15",credentials});
 assert.equal(url,`rtsp://camera.user:Test!%40%3A%2F%3F%25@192.168.0.15:554/onvif1`);
 const safe=normalizeForRegistry(candidate);
 assert.equal(safe,"rtsp://{USERNAME}:{PASSWORD}@{IP}:{PORT}/onvif1");
 assert.ok(!safe.includes(credentials.password)&&!safe.includes("192.168.0.15"));
});
test("400 identifies rejected video path rather than falsely reporting wrong password",async()=>{
 const server=net.createServer(socket=>{
   socket.once("data",()=>{
     socket.write("RTSP/1.0 400 Bad Request\r\nCSeq: 1\r\nContent-Length: 0\r\n\r\n");
     socket.end();
   });
 });
 await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
 try{
   const address=server.address();
   assert.ok(address&&typeof address==="object");
   const result=await describeStream(`rtsp://127.0.0.1:${address.port}/onvif1`,credentials);
   assert.equal(result.status,400);
   assert.equal(result.authenticated,false);
   assert.match(describeStatusMessage(400),/não aceitou este endereço de vídeo/);
   assert.doesNotMatch(describeStatusMessage(400),/senha incorret/i);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test("ONVIF fallback includes port 5000 but never confuses it with RTSP",()=>{
 const source=readFileSync("agent/src/discovery/index.ts","utf8");
 assert.match(source, /http:\/\/\$\{host\}:5000\/onvif\/device_service/);
 assert.match(source, /const candidates = candidatesFor\(/);
 assert.match(source, /const validation =\s*await validateStream\(/);
 assert.match(source, /if \(validation\.success\)/);
 const entry=readFileSync("agent/src/index-v106.ts","utf8");
 assert.match(entry,/enableV106RuntimeVersion/);
 assert.match(entry,/Autoteste MonitorIA Agent v1\.0\.6 aprovado/);
 assert.match(entry,/installV103Runtime\(\)/);
 assert.match(entry,/installV104Runtime\(\)/);
});

test("one 401 from alternate profile cannot abort discovery before /onvif1",()=>{
 const discovery=readFileSync("agent/src/discovery/index.ts","utf8");
 assert.match(discovery,/MAX_AUTH_REJECTIONS_PER_PORT = 2/);
 assert.match(discovery,/authRejectionsByPort/);
 assert.match(discovery,/if \(rejected>=MAX_AUTH_REJECTIONS_PER_PORT\)/);
 assert.match(discovery,/lastFailure=validation;\s*continue;/);
});

test("Installer 1.0.6 closes a running old tray before replacing signed files",()=>{
 const installer=readFileSync("installer/monitoria.iss","utf8");
 assert.match(installer,/#if AppVersion == "1\.0\.5" \|\| AppVersion == "1\.0\.6"/);
 const prepare=installer.indexOf("function PrepareToInstall");
 const close=installer.indexOf("'/F /IM monitoria-tray.exe'",prepare);
 const stop=installer.indexOf("'stop MonitorIAAgent'",prepare);
 assert.ok(prepare>0&&close>prepare&&stop>close,
   "the running tray must be closed before the service and file replacement");
 assert.match(installer,/Seus dados e cameras nao foram alterados/);
 assert.match(installer,/#if AppVersion == "1\.0\.6"(?: \|\| AppVersion == "1\.0\.7")?(?: \|\| AppVersion == "1\.0\.8")?(?: \|\| AppVersion == "1\.0\.9")?\s*#ifndef StoreBuild\s*CloseApplications=force\s*RestartApplications=no/);

});

test("failed ONVIF profile URIs cannot hide a failed real-video validation",()=>{
 const discovery=readFileSync("agent/src/discovery/index.ts","utf8");
 assert.match(discovery,/!result\.streams\.some\(\(entry\) => entry\.validation\.success\)/);
 assert.match(discovery,/const reason = lastFailure \?\? lastOnvifFailure/);
 assert.match(discovery,/message:\s*reason\?\.errorMessage/);
});
