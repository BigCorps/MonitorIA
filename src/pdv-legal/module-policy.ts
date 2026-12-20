/** A per-installation policy replaces the legacy account policy for that
 * module only. No per-field inheritance: a cutover/allowlist from another
 * installation must never grant access to a fiscal sale with the same ID. */
export function policyObject(value:unknown):Record<string,unknown>|undefined{
 return value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}
export function pdvModulePolicy(metadata:unknown,moduleId:string|undefined,cameraId:string):Record<string,unknown>|undefined{
 const root=policyObject(metadata);
 if(!root||!moduleId||!cameraId)return;
 if(!Object.hasOwn(root,"pdvModuleProfiles"))return root;
 const map=policyObject(root.pdvModuleProfiles);
 if(!map)return;
 if(!Object.hasOwn(map,moduleId))return root;
 const entry=policyObject(map[moduleId]);
 return entry?.moduleId===moduleId&&entry.cameraId===cameraId?entry:undefined;
}

/** Only exact camera/module pairs are candidates. All callers still validate
 * the actual profile schema and existing fiscal authorization. */
export function pdvPolicyScopes(metadata:unknown,key:string):{moduleId:string;cameraId:string}[]{
 const root=policyObject(metadata);if(!root)return [];
 const map=policyObject(root.pdvModuleProfiles);
 if(Object.hasOwn(root,"pdvModuleProfiles")&&!map)return [];
 const possible=[policyObject(root[key]),...Object.entries(map??{}).flatMap(([key,value])=>{const entry=policyObject(value);return entry?.moduleId===key?[entry]:[];})];
 const result=new Map<string,{moduleId:string;cameraId:string}>();
 for(const p of possible){
  if(typeof p?.moduleId!=="string"||typeof p.cameraId!=="string")continue;
  const v=policyObject(pdvModulePolicy(metadata,p.moduleId,p.cameraId)?.[key]);
  if(v?.enabled===true&&v.moduleId===p.moduleId&&v.cameraId===p.cameraId)result.set(p.moduleId+":"+p.cameraId,{moduleId:p.moduleId,cameraId:p.cameraId});
 }
 return [...result.values()];
}
