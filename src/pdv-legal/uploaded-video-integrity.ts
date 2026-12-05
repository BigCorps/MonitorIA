import {createHash} from "node:crypto";

/** Validate the complete, non-fragmented MP4 emitted by the fiscal muxer.
 * No trust in Storage metadata alone: check box boundaries, video track,
 * sample tables, chunk offsets within mdat, timing and full SHA-256.
 * This is structural validation, not a claim of full pixel decoding. */
export function inspectPdvUploadedVideo(data:Buffer,expected:number){
 if(data.length<10000||data.length>100*1024*1024||!Number.isFinite(expected)||expected<=0||expected>180)return null;
 try{
  type Box={type:string;start:number;end:number;payload:number};
  const boxes=(start:number,end:number):Box[]=>{
   const result:Box[]=[];
   for(let at=start;at<end;){
    if(at+8>end||result.length>=10000)throw Error("box");
    let size=data.readUInt32BE(at),header=8;
    const type=data.toString("ascii",at+4,at+8);
    if(size===1){if(at+16>end)throw Error("box");size=Number(data.readBigUInt64BE(at+8));header=16;}
    if(size===0)size=end-at;
    if(!Number.isSafeInteger(size)||size<header||at+size>end)throw Error("box");
    result.push({type,start:at,end:at+size,payload:at+header});at+=size;
   }
   return result;
  };
  const single=(list:Box[],type:string)=>{const v=list.filter(x=>x.type===type);if(v.length!==1)throw Error(type);return v[0]!;};
  const children=(b:Box)=>boxes(b.payload,b.end);
  const u32=(b:Box,off:number)=>{if(b.payload+off+4>b.end)throw Error("field");return data.readUInt32BE(b.payload+off);};
  const u64=(b:Box,off:number)=>{if(b.payload+off+8>b.end)throw Error("field");const v=Number(data.readBigUInt64BE(b.payload+off));if(!Number.isSafeInteger(v))throw Error("offset");return v;};
  const timing=(b:Box)=>{
   const version=data[b.payload];if(version!==0&&version!==1)throw Error("version");
   const scale=u32(b,version===1?20:12),units=version===1?u64(b,24):u32(b,16);
   if(!scale||!units)throw Error("timing");
   return {scale,seconds:units/scale};
  };
  const top=boxes(0,data.length);
  if(top[0]?.type!=="ftyp"||top.some(b=>b.type==="moof"))return null;
  const media=single(top,"mdat"),movie=children(single(top,"moov"));
  const movieTime=timing(single(movie,"mvhd"));
  const tracks=movie.filter(b=>b.type==="trak");
  if(tracks.length!==1)return null;
  const mdia=children(single(children(tracks[0]!),"mdia"));
  const handler=single(mdia,"hdlr");
  if(handler.payload+12>handler.end||data.toString("ascii",handler.payload+8,handler.payload+12)!=="vide")return null;
  const time=timing(single(mdia,"mdhd"));
  const table=children(single(children(single(mdia,"minf")),"stbl"));
  const desc=single(table,"stsd");
  if(u32(desc,4)!==1||desc.payload+16>desc.end||!["avc1","avc3","hvc1","hev1"].includes(data.toString("ascii",desc.payload+12,desc.payload+16)))return null;
  const sizes=single(table,"stsz"),fixed=u32(sizes,4),samples=u32(sizes,8);
  if(samples<1||samples>100000||(!fixed&&sizes.payload+12+samples*4>sizes.end))return null;
  const stts=single(table,"stts"),timings=u32(stts,4);
  if(!timings||timings>samples||stts.payload+8+timings*8>stts.end)return null;
  let timedSamples=0,ticks=0;
  for(let i=0;i<timings;i++){const n=u32(stts,8+i*8),delta=u32(stts,12+i*8);if(!n||!delta) return null;timedSamples+=n;ticks+=n*delta;}
  const actual=ticks/time.scale;
  if(timedSamples!==samples||!Number.isSafeInteger(ticks)||actual/expected<.94||actual+Math.max(2,Math.min(5,expected*.06))<expected||actual>expected+Math.max(5,expected*.1)||actual>200||Math.abs(time.seconds-actual)>2||Math.abs(movieTime.seconds-actual)>2)return null;
  const offsets=table.filter(b=>b.type==="stco"||b.type==="co64");
  if(offsets.length!==1)return null;
  const offsetBox=offsets[0]!,wide=offsetBox.type==="co64",width=wide?8:4,count=u32(offsetBox,4);
  if(!count||count>samples||offsetBox.payload+8+count*width>offsetBox.end)return null;
  const sc=single(table,"stsc"),entries=u32(sc,4);
  if(!entries||entries>count||sc.payload+8+entries*12>sc.end||u32(sc,8)!==1)return null;
  let entry=0,sample=0,lastEnd=media.payload;
  for(let chunk=1;chunk<=count;chunk++){
   if(entry+1<entries&&u32(sc,8+(entry+1)*12)===chunk)entry++;
   const first=u32(sc,8+entry*12),per=u32(sc,12+entry*12),descIndex=u32(sc,16+entry*12);
   if(first>chunk||!per||descIndex!==1||sample+per>samples)return null;
   const offset=wide?u64(offsetBox,8+(chunk-1)*width):u32(offsetBox,8+(chunk-1)*width);
   let bytes=0;for(let i=0;i<per;i++){const n=fixed||u32(sizes,12+(sample++)*4);if(fixed)sample++;if(!n)return null;bytes+=n;}
   if(offset<lastEnd||offset+bytes>media.end)return null;lastEnd=offset+bytes;
  }
  if(sample!==samples||entry!==entries-1)return null;
  return {byteSize:data.length,contentSha256:createHash("sha256").update(data).digest("hex"),actualDurationSeconds:Math.round(actual*1000)/1000};
 }catch{return null;}
}
