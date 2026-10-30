/** RFC3550 §6.4.1. Decoding a sender report is NOT clock verification:
 * sender NTP may be zero, relative uptime, inaccurate or unauthenticated.
 * Only a transport from the authorized camera/session may call this parser. */
export type RtcpSenderClock=Readonly<{ssrc:number;rtpTimestamp:number;reportedUtc:string}>;
const ERA=2**32,NTP_UNIX_OFFSET=2208988800;
function uint32(n:number){return Number.isInteger(n)&&n>=0&&n<ERA;}
export function parseRtcpSenderClocks(data:Uint8Array,eraReferenceMs:number):readonly RtcpSenderClock[]{
 if(data.byteLength<4||data.byteLength>65536||!Number.isFinite(eraReferenceMs))throw new Error("integration_rtcp_invalid");
 const buffer=Buffer.from(data.buffer,data.byteOffset,data.byteLength),reports:RtcpSenderClock[]=[];
 let offset=0,packets=0;
 while(offset<buffer.length){
  if(++packets>64||offset+4>buffer.length)throw new Error("integration_rtcp_invalid");
  const flags=buffer[offset]!,type=buffer[offset+1]!,size=(buffer.readUInt16BE(offset+2)+1)*4;
  if((flags>>6)!==2||size<4||offset+size>buffer.length)throw new Error("integration_rtcp_invalid");
  const padded=(flags&32)!==0;
  let usable=size;
  if(padded){
   const pad=buffer[offset+size-1]!;
   if(offset+size!==buffer.length||pad===0||pad>size-4)throw new Error("integration_rtcp_invalid");
   usable-=pad;
  }
  if(type===200){
   const count=flags&31;
   if(usable<28+count*24)throw new Error("integration_rtcp_invalid");
   const seconds=buffer.readUInt32BE(offset+8),fraction=buffer.readUInt32BE(offset+12);
   if(seconds!==0||fraction!==0){
    // Resolve the NTP era near an explicit reference. This does not certify UTC.
    const referenceSeconds=eraReferenceMs/1000+NTP_UNIX_OFFSET;
    const era=Math.round((referenceSeconds-seconds)/ERA);
    const ms=(seconds+era*ERA-NTP_UNIX_OFFSET+fraction/ERA)*1000;
    if(!Number.isFinite(ms)||Math.abs(ms-eraReferenceMs)>86400000)throw new Error("integration_rtcp_clock_unusable");
    reports.push(Object.freeze({ssrc:buffer.readUInt32BE(offset+4),rtpTimestamp:buffer.readUInt32BE(offset+16),reportedUtc:new Date(ms).toISOString()}));
   }
  }
  offset+=size;
 }
 return Object.freeze(reports);
}
/** Maps timestamps only; caller must independently verify sender clock accuracy.
 * A short explicit horizon prevents ambiguous half-wrap or restart extrapolation. */
export function mapReportedRtpTime(report:RtcpSenderClock,ssrc:number,timestamp:number,clockRate:number,maxDistanceMs:number):string|null{
 if(!uint32(report.ssrc)||!uint32(report.rtpTimestamp)||!uint32(ssrc)||!uint32(timestamp)||report.ssrc!==ssrc||
    !Number.isInteger(clockRate)||clockRate<1||clockRate>1000000||!Number.isFinite(maxDistanceMs)||maxDistanceMs<=0||maxDistanceMs>60000)return null;
 const utc=Date.parse(report.reportedUtc);if(!Number.isFinite(utc))return null;
 let ticks=timestamp-report.rtpTimestamp;
 if(ticks>=ERA/2)ticks-=ERA;if(ticks< -ERA/2)ticks+=ERA;
 const distance=ticks*1000/clockRate;
 if(Math.abs(distance)>maxDistanceMs)return null;
 return new Date(utc+distance).toISOString();
}
