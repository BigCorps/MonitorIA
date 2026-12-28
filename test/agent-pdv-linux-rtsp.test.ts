import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,readdir} from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import net from 'node:net';import {spawn,type ChildProcess} from 'node:child_process';
import {acquireTimeline,releaseTimeline} from '../agent/src/v102/timeline';import {enableV104RtspContinuity} from '../agent/src/v104/rtsp-continuity';
import {PdvActivityCaptureManager} from '../agent/src/integrations/activity-capture';import {PdvSequenceOutbox} from '../agent/src/integrations/sequence-outbox';import {samplePdvSequence} from '../agent/src/integrations/sequence-sampler';
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(f:()=>boolean|Promise<boolean>,ms:number){const end=Date.now()+ms;while(Date.now()<end){if(await f())return;await wait(250);}throw new Error('Synthetic RTSP gate deadline');}
async function stop(p:ChildProcess|null){if(!p||p.exitCode!==null)return;p.kill();await Promise.race([new Promise(r=>p.once('exit',r)),wait(2000)]);if(p.exitCode===null)p.kill('SIGKILL');}
async function port(){const server=net.createServer();await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const n=(server.address() as net.AddressInfo).port;await new Promise<void>(r=>server.close(()=>r()));return n;}
test('Linux real RTSP -> activity -> durable clip -> 64 JPEGs; lost upload, recovery and reconnect remain bounded', {timeout:150000,skip:!process.env.MONITORIA_SYNTHETIC_RTSP_SERVER},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'monitoria-linux-rtsp-'));const old=process.env.MONITORIA_CONFIG_DIR;process.env.MONITORIA_CONFIG_DIR=root;enableV104RtspContinuity();
 const id='00000000-0000-4000-8000-000000000001',url=`rtsp://127.0.0.1:${await port()}/synthetic`;let server:ChildProcess|null=null,publisher:ChildProcess|null=null,timeline:Awaited<ReturnType<typeof acquireTimeline>>|null=null,manager:PdvActivityCaptureManager|null=null;
 try{
  const cfg=path.join(root,'rtsp.yml');await writeFile(cfg,`logLevel: error\nrtspAddress: 127.0.0.1:${new URL(url).port}\nrtspTransports: [tcp]\nrtmp: no\nhls: no\nwebrtc: no\nsrt: no\nmoq: no\npaths:\n  synthetic:\n    source: publisher\n`);
  server=spawn(process.env.MONITORIA_SYNTHETIC_RTSP_SERVER!,[cfg],{stdio:'ignore',cwd:root});await wait(800);assert.equal(server.exitCode,null);
  const ffmpeg=process.env.MONITORIA_FFMPEG_PATH!;assert.ok(path.isAbsolute(ffmpeg));
  const publish=()=>spawn(ffmpeg,['-nostdin','-v','error','-re','-f','lavfi','-i',"nullsrc=s=320x180:r=10,geq=lum='if(between(T,12,16)*between(X,mod(T*80,250),mod(T*80,250)+60)*between(Y,30,140),230,80+mod(X*13+Y*17,30))':cb=128:cr=128",'-c:v','libopenh264','-g','10','-b:v','200k','-rtsp_transport','tcp','-f','rtsp',url],{stdio:'ignore'});
  publisher=publish();await wait(600);assert.equal(publisher.exitCode,null);
  timeline=await acquireTimeline({cameraId:id,cameraName:'synthetic',ffmpegPath:ffmpeg,rtspUrl:url,captureIntervalSeconds:1,log:()=>{}});
  let ordinaryFrames=0,temporalFrames=0;timeline.subscribe(()=>ordinaryFrames++);timeline.subscribeIntegration(()=>temporalFrames++);
  let queued=0;const queueDir=path.join(root,'durable');let attempts=0;const outbox=new PdvSequenceOutbox(queueDir,{upload:async()=>{attempts++;return {status:'unavailable'};}});
  const now=Date.now();const camera={id,activeProfileId:id,monitoringEnabled:true,clipEnabled:true,integrationCaptureAssignment:{contractVersion:1,integrationId:id,organizationId:id,cameraId:id,zoneId:id,branchId:'37766',terminalId:'8CFE728B0857',enabled:true,validFrom:new Date(now-1000).toISOString(),expiresAt:new Date(now+180000).toISOString(),capabilities:['pdv_temporal_v1'],consentReference:'synthetic',maxGapMs:500},integrationCaptureZone:{version:1,zoneId:id,profileId:id,polygon:[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}]}};
  manager=new PdvActivityCaptureManager({enabled:()=>true,cameraFor:()=>camera,sourceFor:()=>timeline,outbox:async()=>outbox});
  await until(async()=>{await manager!.sync([camera]);return manager!.snapshot().watching===1;},20000);
  await until(()=>manager!.snapshot().queued>0,40000);await manager.drain();queued=manager.snapshot().captured;assert.equal(queued,1,JSON.stringify(manager.snapshot()));
  const ids=await readdir(queueDir);assert.equal(ids.length,1);const clip=path.join(queueDir,ids[0]!,'clip.mp4');const sampled=await samplePdvSequence(clip,64);
  assert.equal(sampled.frames.length,64);assert.equal(sampled.coverageClaim,'sampled_not_complete');assert.ok(sampled.frames.at(-1)!.offsetMs>4000);assert.ok(sampled.byteSize<=2500*1024);
  for(const [i,f] of sampled.frames.entries()){assert.equal(f.sequence,i);assert.ok(Buffer.from(f.imageBase64,'base64').length>100);if(i)assert.ok(f.offsetMs>sampled.frames[i-1]!.offsetMs);}
  const context={enabled:true,apiBaseUrl:'https://synthetic.invalid',agentToken:'synthetic-never-sent',assignmentFor:()=>camera.integrationCaptureAssignment};
  assert.equal((await outbox.drain(context)).status,'unavailable');assert.equal(attempts,1);
  const restored=new PdvSequenceOutbox(queueDir,{upload:async()=>{throw new Error('Retry deadline must survive restart');}});assert.equal((await restored.drain(context)).status,'idle');assert.ok((await readFile(clip)).length>0);
  const before=timeline.reconnectCount();await stop(publisher);publisher=null;await until(()=>timeline!.reconnectCount()>before,15000);publisher=publish();await until(()=>timeline!.frameHealth().receivingFrames,20000);
  manager.stop();assert.equal(manager.snapshot().watching,0);assert.ok(ordinaryFrames>0&&temporalFrames>ordinaryFrames*2);
  console.log(JSON.stringify({syntheticOnly:true,rtsp:true,ordinaryFrames,temporalFrames,activityWindows:queued,temporalJpegs:sampled.frames.length,jpegBytes:sampled.byteSize,coverage:sampled.coverageClaim,sourceMaximumGapMs:sampled.sourceMaximumGapMs,selectedMaximumGapMs:sampled.maximumGapMs,reconnectObserved:true,queueRetainedAfterLostUpload:true,realPurchaseValidated:false}));
 }finally{manager?.stop();if(timeline)await releaseTimeline(id,timeline);await stop(publisher);await stop(server);if(old===undefined)delete process.env.MONITORIA_CONFIG_DIR;else process.env.MONITORIA_CONFIG_DIR=old;await rm(root,{recursive:true,force:true});}
});

test('Linux dense synthetic evidence over the existing 2.5MiB budget is rejected, never silently called complete', {timeout:30000,skip:!process.env.MONITORIA_SYNTHETIC_RTSP_SERVER},async()=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'monitoria-linux-bytecap-'));
 try{
  const file=path.join(root,'dense.mp4');const {execFileSync}=await import('node:child_process');
  execFileSync(process.env.MONITORIA_FFMPEG_PATH!,['-nostdin','-v','error','-f','lavfi','-i',"nullsrc=s=320x180:r=10,geq=lum='80+mod(X*13+Y*17,100)':cb=128:cr=128",'-t','12','-c:v','libopenh264','-g','10',file],{timeout:10000,stdio:'ignore'});
  await assert.rejects(()=>samplePdvSequence(file,64),/^Error: pdv_sequence_sampling_failed$/);
 }finally{await rm(root,{recursive:true,force:true});}
});
