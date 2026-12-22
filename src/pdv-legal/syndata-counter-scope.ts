export const BOM_PRECO_COUNTER_SCOPE={
 organizationId:"f7f8a517-9101-48c6-a352-f1c9144c2d15",
 moduleId:"0d785477-2698-4916-b5f1-b1c5ff0a4853",
 cameraId:"ae08e44e-537d-43bd-bf12-650744401047",
 agentId:"f17b478f-5284-409c-b751-3a7899e256da",
} as const;
const second={
 organizationId:BOM_PRECO_COUNTER_SCOPE.organizationId,
 moduleId:"a9d33d7c-c98c-4199-8de0-3db8fee7caf8",
 cameraId:"146e60d1-edee-4d7b-8cf0-8943969977b6",
 agentId:"366c6849-2646-450a-9f22-4c43afc157ba",
 terminalId:"2",zoneId:"7301abfd-2c26-43c1-bbe5-c4327a6463e2",
} as const;
type Clip={local_module_id:string|null;camera_id:string;agent_id:string;terminal_id:string;zone_id:string};
export function attendedSyndata(org:string,clip:Clip){
 return [BOM_PRECO_COUNTER_SCOPE,second].some(s=>org===s.organizationId&&clip.local_module_id===s.moduleId&&
   clip.camera_id===s.cameraId&&clip.agent_id===s.agentId&&
   (!("terminalId" in s)||(s.terminalId===clip.terminal_id&&s.zoneId===clip.zone_id)));
}
