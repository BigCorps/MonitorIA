import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {pdvDisplayAspect,pdvGeometryForScope} from "../src/pdv-legal/media-geometry";

const first={moduleId:"module-one",cameraId:"camera-one"};
const second={moduleId:"module-two",cameraId:"camera-two"};
const config=(scope:typeof first)=>({version:1,enabled:true,...scope,sourceAspect:8/9,displayAspect:22/15});
const metadata={pdvMediaGeometry:config(first),pdvModuleProfiles:{
 [second.moduleId]:{...second,pdvMediaGeometry:config(second)},
}};

test("both independently provisioned fiscal cameras correct only their anamorphic source",()=>{
 for(const pair of [first,second]){
  const geo=pdvGeometryForScope(metadata,{cameraId:pair.cameraId,localReceipt:{moduleId:pair.moduleId}});
  assert.ok(geo);
  for(const [width,height] of [[960,1080],[568,640],[480,540]]) assert.equal(pdvDisplayAspect(geo,width!,height!),22/15);
  for(const [width,height] of [[352,240],[1280,720],[1080,1920],[0,1080]]) assert.equal(pdvDisplayAspect(geo,width!,height!),undefined);
 }
 assert.equal(pdvGeometryForScope(metadata,{cameraId:first.cameraId,localReceipt:{moduleId:second.moduleId}}),undefined);
 assert.equal(pdvGeometryForScope(metadata,{cameraId:"unrelated",localReceipt:{moduleId:second.moduleId}}),undefined);
 assert.equal(pdvDisplayAspect(undefined,960,1080),undefined);
});

test("event detail uses the authorized camera scope for both JPEG and MP4 playback; download remains raw",async()=>{
 const read=(path:string)=>readFile(new URL("../"+path,import.meta.url),"utf8");
 const [page,media]=await Promise.all([read("app/dashboard/events/[eventId]/page.tsx"),read("app/dashboard/events/[eventId]/event-media.tsx")]);
 assert.match(page,/if \(!event\) notFound\(\);[\s\S]*loadCameraDisplayGeometry\(organization\.id, \[event\.cameraId\]\)/);
 assert.match(page,/mediaGeometry=\{mediaGeometry\[event\.cameraId\]\}/);
 assert.match(media,/pdvDisplayAspect\(mediaGeometry, size\.width, size\.height\)/);
 assert.match(media,/rememberDimensions\(clip\.id, video\.videoWidth, video\.videoHeight\)/);
 assert.match(media,/rememberDimensions\(asset\.id, event\.currentTarget\.naturalWidth, event\.currentTarget\.naturalHeight\)/);
 assert.match(media,/style=\{clipRatio \? \{[\s\S]*objectFit: "fill",[\s\S]*\} : undefined\}/);
 assert.match(media,/style=\{ratio \? \{aspectRatio: ratio, objectFit: "fill", height: "auto"\} : mediaGeometry \? \{aspectRatio: "auto", objectFit: "contain", height: "auto"\} : undefined\}/);
 assert.match(media,/storage-assets\/\$\{clip\.id\}\?download=1/);
});
