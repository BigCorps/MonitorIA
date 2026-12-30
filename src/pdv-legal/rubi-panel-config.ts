import "server-only";
import {authorityScopeDigest} from "./rubi-visit-authority";
import type {RubiCatalogConfig} from "./rubi-visit-catalog-service";
/** No defaults, no public variables, no lookup of a live profile or secret.
 * Existing sealed provisioning must supply explicit isolated read profiles.
 * Separate opt-ins; no environment is modified by this module. */
export function rubiPanelConfig():{config:RubiCatalogConfig;scopeDigest:string;preview:boolean}|null{
 if(process.env.MONITORIA_RUBI_PRIVATE_PANEL_ENABLED!=="true")return null;
 try{
  const raw=process.env.MONITORIA_RUBI_PRIVATE_PANEL_PROFILE;
  if(!raw||Buffer.byteLength(raw)>32768)return null;
  const v=JSON.parse(raw);
  if(typeof v.sealKeyHex!=="string"||!/^[a-f0-9]{64}$/.test(v.sealKeyHex)||
   typeof v.authorityPublicKeySpkiHex!=="string"||!/^[a-f0-9]{88}$/.test(v.authorityPublicKeySpkiHex))return null;
  const scope=v.scope as RubiCatalogConfig["scope"],bindings=v.bindings as RubiCatalogConfig["bindings"];
  const scopeDigest=authorityScopeDigest(scope,bindings);
  const profile=(p:unknown)=>{
   if(!p||typeof p!=="object")throw Error("rubi_panel_disabled");
   const q=p as Record<string,unknown>;
   if(typeof q.accountId!=="string"||!(/^[a-f0-9]{32}$/).test(q.accountId)||
    typeof q.bucket!=="string"||!(/^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/).test(q.bucket)||
    typeof q.accessKeyId!=="string"||!(/^[A-Za-z0-9]{16,128}$/).test(q.accessKeyId)||
    typeof q.secretAccessKey!=="string"||!(/^[A-Za-z0-9+/=]{32,256}$/).test(q.secretAccessKey))throw Error("rubi_panel_disabled");
   return {enabled:true,accountId:q.accountId,bucket:q.bucket,accessKeyId:q.accessKeyId,secretAccessKey:q.secretAccessKey};
  };
  const media={...profile(v.media),scope},catalog=profile(v.catalog),authority=profile(v.authority);
  if(catalog.accountId!==media.accountId||authority.accountId!==media.accountId||catalog.bucket!==media.bucket||
    authority.bucket!==media.bucket||new Set([media.accessKeyId,catalog.accessKeyId,authority.accessKeyId]).size!==3)return null;
  return {config:{enabled:true,scope,bindings,media,catalog,authority,sealKey:Buffer.from(v.sealKeyHex,"hex"),
   authorityPublicKeySpki:Buffer.from(v.authorityPublicKeySpkiHex,"hex")},
   scopeDigest,preview:process.env.MONITORIA_RUBI_APPROXIMATE_PREVIEW_ENABLED==="true"};
 }catch{return null;}
}
