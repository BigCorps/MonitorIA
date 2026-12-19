/** Synthetic-only contract; never a real job, fiscal identity, storage path,
 * access credential, upload grant, or authorization for an existing clip. */
export const PHASE2D_SYNTHETIC_PATH="/api/internal/phase2d-synthetic";
export const PHASE2D_SYNTHETIC_FIXTURE={
 seconds:15,byteSize:1216332,videoSha256:"992548877fa98e783296b808a2446fbabe1195a1d50c41ade8cd9b6c53450078",
 gallery:{version:1,videoSha256:"992548877fa98e783296b808a2446fbabe1195a1d50c41ade8cd9b6c53450078",frames:[
  {role:"start",offsetMs:0,byteSize:28292,sha256:"12a11ede5aefb34f7e5a6ffeb1f5a8469d09dc89920f4ec531b7377b96801f7e"},
  {role:"middle",offsetMs:7533,byteSize:33024,sha256:"d846a037e8a6e9167ba9414a88609fb17e7a2e838b4c5107cdbf1d11841ef056"},
  {role:"end",offsetMs:14533,byteSize:31599,sha256:"ace32aa6510868424f971649fd0ed4304c7913beee1f5170cf3d24995d4747d7"},
 ]},
} as const;
export function phase2dSyntheticSigningMessage(timestamp:string,requestId:string,bodySha256:string){
 return ["monitoria-2d-synthetic-v1","POST",PHASE2D_SYNTHETIC_PATH,timestamp,requestId,bodySha256].join("\n");
}
