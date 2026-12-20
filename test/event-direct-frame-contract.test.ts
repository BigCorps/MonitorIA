import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {EventSubmissionSchema,DirectEventSubmissionSchema,MAX_FRAME_BYTES} from "../src/lib/event-ingestion-frame-contract";
import {directFrameStagingPath,verifyDirectFrameBytes} from "../src/lib/event-direct-frame-verification";
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const bytes=Buffer.alloc(1024,42);bytes[0]=255;bytes[1]=216;bytes[1022]=255;bytes[1023]=217;
const frame={label:"start" as const,capturedAt:"2026-12-18T19:00:00.000Z",width:640,height:480,byteSize:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex")};
const event={eventId:id(1),sessionId:null,startedAt:"2026-12-18T19:00:00.000Z",endedAt:"2026-12-18T19:00:04.000Z",localMetrics:{peakMotionPercent:10,meanMotionPercent:5,durationSeconds:4,framesObserved:10,closeReason:"motion_end"},frames:[frame]};
const scope={organizationId:id(2),cameraId:id(3),agentId:id(4),eventId:id(1),grantId:id(5)};
test("direct manifest and existing Base64 contracts stay strict and distinct",()=>{
 const {sha256,...metadata}=frame;
 const legacy={...event,frames:[{...metadata,imageBase64:bytes.toString("base64")}]};
 assert.equal(EventSubmissionSchema.safeParse(legacy).success,true);
 assert.equal(EventSubmissionSchema.safeParse(event).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse(event).success,true);
 assert.equal(DirectEventSubmissionSchema.safeParse(legacy).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,frames:[{...frame,path:"foreign"}]}).success,false);
});
test("direct manifest rejects invalid sizes, aggregate budget, duplicate labels and time windows",()=>{
 for(const byteSize of [0,1023,MAX_FRAME_BYTES+1])assert.equal(DirectEventSubmissionSchema.safeParse({...event,frames:[{...frame,byteSize}]}).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,frames:[{...frame,byteSize:MAX_FRAME_BYTES},{...frame,label:"end",byteSize:MAX_FRAME_BYTES}]}).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,frames:[frame,frame]}).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,endedAt:"2026-12-18T19:20:00.000Z"}).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,endedAt:"2026-12-18T18:59:00.000Z"}).success,false);
 assert.equal(DirectEventSubmissionSchema.safeParse({...event,frames:[{...frame,sha256:"not-a-digest"}]}).success,false);
});
test("path is derived from the server grant and exact immutable frame identity",()=>{
 assert.equal(directFrameStagingPath(scope,frame),[scope.organizationId,scope.cameraId,scope.agentId,scope.eventId,scope.grantId,"start-"+frame.sha256+".jpg"].join("/"));
 assert.notEqual(directFrameStagingPath({...scope,organizationId:id(99)},frame),directFrameStagingPath(scope,frame));
 assert.notEqual(directFrameStagingPath({...scope,grantId:id(99)},frame),directFrameStagingPath(scope,frame));
 assert.throws(()=>directFrameStagingPath({...scope,cameraId:"../bad"},frame));
});
test("declared size, content type, JPEG sentinels and actual bytes must agree",()=>{
 assert.doesNotThrow(()=>verifyDirectFrameBytes(frame,bytes,"image/jpeg"));
 assert.throws(()=>verifyDirectFrameBytes(frame,bytes,"image/png"));
 assert.throws(()=>verifyDirectFrameBytes(frame,bytes.subarray(0,1023),"image/jpeg"));
 const altered=Buffer.from(bytes);altered[128]=0;
 assert.throws(()=>verifyDirectFrameBytes(frame,altered,"image/jpeg"));
 const notJpeg=Buffer.alloc(1024,42);
 assert.throws(()=>verifyDirectFrameBytes({...frame,sha256:createHash("sha256").update(notJpeg).digest("hex")},notJpeg,"image/jpeg"));
});
