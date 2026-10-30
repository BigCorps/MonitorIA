/** Select one producer so the same scene cannot enter paid analysis twice. */
export function pdvCaptureMode(env:Readonly<Record<string,string|undefined>>):"off"|"common_clip"|"activity"{
 if(env.MONITORIA_PDV_TEMPORAL_ENABLED!=="true")return "off";
 return env.MONITORIA_PDV_ACTIVITY_ENABLED==="true"?"activity":"common_clip";
}
