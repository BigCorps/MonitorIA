import test from "node:test";
import assert from "node:assert/strict";
import {parseRtcpSenderClocks,mapReportedRtpTime} from "../agent/src/integrations/rtcp-clock";
const time=Date.parse("2026-10-28T12:00:00.000Z");
function sr(ms=time,rtp=0xffffff00){const b=Buffer.alloc(28);b[0]=0x80;b[1]=200;b.writeUInt16BE(6,2);b.writeUInt32BE(123,4);const ntp=ms/1000+2208988800;b.writeUInt32BE(Math.floor(ntp)%(2**32),8);b.writeUInt32BE(Math.floor((ntp-Math.floor(ntp))*2**32),12);b.writeUInt32BE(rtp,16);return b;}
test("real SR layout decodes clock pairing and RTP wrap within one SSRC",()=>{
 const [r]=parseRtcpSenderClocks(sr(),time);assert.ok(r);assert.equal(r.reportedUtc,new Date(time).toISOString());
 assert.equal(mapReportedRtpTime(r,123,(0xffffff00+90000)%(2**32),90000,2000),new Date(time+1000).toISOString());
 assert.equal(mapReportedRtpTime(r,124,0,90000,2000),null);
 assert.equal(mapReportedRtpTime(r,123,900000,90000,1000),null);
});
test("NTP era rollover is decoded from explicit reference, zero/relative clocks are not certified",()=>{
 const future=Date.parse("2040-01-01T00:00:00Z");assert.equal(parseRtcpSenderClocks(sr(future),future)[0]?.reportedUtc,new Date(future).toISOString());
 const zero=sr();zero.fill(0,8,16);assert.deepEqual(parseRtcpSenderClocks(zero,time),[]);
 const uptime=sr();uptime.writeUInt32BE(500,8);assert.throws(()=>parseRtcpSenderClocks(uptime,time),/clock_unusable/);
});
test("truncated, invalid version, corrupt length and padding are rejected",()=>{
 assert.throws(()=>parseRtcpSenderClocks(sr().subarray(0,27),time),/invalid/);
 for(const mutate of [(b:Buffer)=>{b[0]=0;},(b:Buffer)=>{b.writeUInt16BE(100,2);},(b:Buffer)=>{b[0]=0xa0;b[27]=0;}]){const b=sr();mutate(b);assert.throws(()=>parseRtcpSenderClocks(b,time),/invalid/);}
 const rr=Buffer.from([0x80,201,0,1,0,0,0,0]);assert.equal(parseRtcpSenderClocks(Buffer.concat([sr(),rr]),time).length,1);
});
