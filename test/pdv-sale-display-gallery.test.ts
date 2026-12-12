import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {gunzipSync} from "node:zlib";
import {extractSaleDisplayFrames} from "../src/pdv-legal/recovered-video-frames";
import {parseSaleGallery,receiptGallery,saleGalleryPaths,SALE_GALLERY_ROLES} from "../src/pdv-legal/sale-display-gallery-policy";
import {selectPdvSaleThumbnailFrame} from "../src/pdv-legal/sale-evidence-presentation";
const hash="a".repeat(64),other="b".repeat(64);
function gallery(duration:number){return {version:1,videoSha256:hash,frames:SALE_GALLERY_ROLES.map((role,i)=>({role,offsetMs:[0,duration/2,duration-100][i],sha256:other,byteSize:2048}))};}
const start=Date.parse("2026-12-12T10:00:00Z");
const part=(id:string,a:number,b:number)=>({id,requested_start_at:new Date(start+a).toISOString(),requested_end_at:new Date(start+b).toISOString(),content_sha256:hash,display_gallery:gallery(b-a)});
test("sale gallery binds three ordered and valid frames to original video SHA",()=>{
 const g=gallery(8000);
 assert.ok(parseSaleGallery(g,hash));assert.equal(parseSaleGallery(g,other),null);
 assert.equal(parseSaleGallery({...g,frames:[g.frames[0],g.frames[0],g.frames[2]]},hash),null);
 assert.equal(parseSaleGallery({...g,frames:g.frames.slice(0,2)},hash),null);
 assert.deepEqual(saleGalleryPaths("org/cam/clip"),["org/cam/clip.gallery-start.jpg","org/cam/clip.gallery-middle.jpg","org/cam/clip.gallery-end.jpg"]);
});
test("single sale middle image is the cover; multipart uses whole-sale time",()=>{
 const one=receiptGallery([part("a",0,8000)]);
 assert.deepEqual(one.map(f=>f.galleryRole),["start","middle","end"]);
 assert.deepEqual(selectPdvSaleThumbnailFrame(one),{saleClipId:"a",galleryRole:"middle"});
 const multi=receiptGallery([part("a",0,180000),part("b",180000,200000)]);
 assert.equal(multi.length,3);assert.deepEqual(multi[0],{saleClipId:"a",galleryRole:"start"});
 assert.deepEqual(multi[1],{saleClipId:"a",galleryRole:"middle"});assert.deepEqual(multi[2],{saleClipId:"b",galleryRole:"end"});
 assert.deepEqual(receiptGallery([part("a",0,180000),{...part("b",180000,200000),display_gallery:null}]),[]);
});
const binary=resolve("runtime-assets/pdv/ffmpeg.gz");
test("actual MP4 decode provides start, midpoint and final distinct timestamps", {skip:!existsSync(binary)},async()=>{
 const root=mkdtempSync(join(tmpdir(),"pdv-display-gallery-test-"));
 try{
  const exe=join(root,"ffmpeg"),input=join(root,"video.mp4");
  writeFileSync(exe,gunzipSync(readFileSync(binary)),{mode:0o700});
  execFileSync(exe,["-nostdin","-loglevel","error","-f","lavfi","-i","testsrc2=size=640x360:rate=12","-t","8","-c:v","libx264","-threads","1",input],{timeout:15000});
  const f=await extractSaleDisplayFrames(readFileSync(input),8);
  assert.equal(f.length,3);assert.equal(f[0]!.offsetMs,0);
  assert.ok(Math.abs(f[1]!.offsetMs-4000)<=100);
  assert.ok(f[2]!.offsetMs>=7500&&f[2]!.offsetMs<8000);
  assert.ok(f.every(x=>x.bytes.length>=1024&&x.bytes.length<=81920&&x.bytes[0]===255&&x.bytes[1]===216));
  assert.notDeepEqual(f[0]!.bytes,f[1]!.bytes);assert.notDeepEqual(f[1]!.bytes,f[2]!.bytes);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test("gallery is independent from AI, private and coupled to original media retention",()=>{
 const recover=readFileSync("src/pdv-legal/sale-display-gallery.ts","utf8");
 assert.match(recover,/source.contentSha256!==c.content_sha256/);
 assert.match(recover,/authorizeLocalPdvClip/);assert.match(recover,/authorizeHistoricalOfficialClip/);
 assert.doesNotMatch(recover,/admitTemporalSubmission|analyzePdvTemporalSequence|visual_submitted|analysis_state/);
 const route=readFileSync("app/api/pdv/sale-clips/[clipId]/frame/route.ts","utf8");
 assert.match(route,/parseSaleGallery\(clip.display_gallery,clip.content_sha256\)/);
 assert.match(route,/getAuthenticatedUser\(/);assert.match(route,/authorizeHistoricalOfficialClip/);
 assert.match(readFileSync("src/pdv-legal/sale-clip-retention.ts","utf8"),/\.\.\.saleGalleryPaths\(base\)/);
 const evidence=readFileSync("src/pdv-legal/sale-visual-evidence.ts","utf8");
 assert.match(evidence,/gallery.length===3\?gallery:selectPdvRepresentativeFrames/);
 assert.match(evidence,/image:selectPdvSaleThumbnailFrame\(images/);
});
