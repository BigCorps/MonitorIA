// Test-only database/Storage simulator: refuses arbitrary containers and never connects to Supabase.
import {execFileSync} from 'node:child_process';
const name=process.env.PDV_RTSP_TEST_CONTAINER;
const env={...process.env};for(const key of ['DOCKER_HOST','DOCKER_CONTEXT','DOCKER_TLS','DOCKER_TLS_VERIFY','DOCKER_CERT_PATH'])delete env[key];
if (!/^pdv-rtsp-e2e-[a-f0-9]{12}$/.test(name ?? '')) throw Error('Isolated RTSP test container required');
const details=JSON.parse(execFileSync('docker',['--host=unix:///var/run/docker.sock','inspect',name],{encoding:'utf8',env}))[0];
if(details.Config.Labels?.['monitoria.synthetic']!=='pdv-rtsp'||details.HostConfig.NetworkMode!=='none'||(details.Mounts??[]).length||details.HostConfig.Privileged||Object.keys(details.HostConfig.PortBindings??{}).length)throw Error('Unsafe test container');
const q=v=>"'"+String(v).replaceAll("'","''")+"'";
function sql(s){return execFileSync('docker',['--host=unix:///var/run/docker.sock','exec','-i',name,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres'],{input:s,encoding:'utf8',maxBuffer:4*1024*1024,env}).trim();}
export const pgStorage={from:()=>({
 async upload(key,bytes){const inserted=sql(`INSERT INTO test_frame_objects(path,bytes) VALUES(${q(key)},decode(${q(Buffer.from(bytes).toString('base64'))},'base64')) ON CONFLICT DO NOTHING RETURNING 1;`);return {error:inserted?null:'exists'};},
 async download(key){const value=sql(`SELECT encode(bytes,'base64') FROM test_frame_objects WHERE path=${q(key)};`);return value?{error:null,data:new Blob([Buffer.from(value.replace(/\s/g,''),'base64')])}:{error:'missing',data:null};}
})};
export async function pgRpc(name,args){
 let s;if(name==='pdv_temporal_reserve_upload')s=`select public.pdv_temporal_reserve_upload(${q(args.p_org)}::uuid,${q(args.p_session)}::uuid,${q(args.p_digest)},${Number(args.p_bytes)},${q(JSON.stringify(args.p_frames))}::jsonb);`;
 else if(name==='pdv_temporal_register')s=`select public.pdv_temporal_register(${q(args.p_org)}::uuid,${q(args.p_session)}::uuid,${q(args.p_camera)}::uuid,${q(args.p_digest)},${q(JSON.stringify(args.p_sequence))}::jsonb,${q(JSON.stringify(args.p_frames))}::jsonb);`;
 else throw Error('Unexpected test RPC');
 return {data:sql('set role service_role;'+s)==='t',error:null};
}
export function verifyNativeRows(){return sql("SELECT count(*)||':'||count(distinct sequence->>'terminalId')||':'||(SELECT count(*) FROM test_frame_objects) FROM public.pdv_temporal_sessions;");}
export function seedFiscalRows(entries){
 const org='00000000-0000-4000-8000-000000000001',batch='00000000-0000-4000-8000-000000000099';
 const sales=entries.map(x=>x.sale),items=entries.flatMap(x=>x.items);
 sql(`insert into public.pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to) values(${q(batch)}::uuid,${q(org)}::uuid,'37766','2026-10-31T00:50:00Z','2026-10-31T01:05:00Z');`);
 const result=sql(`set role service_role;select public.pdv_legal_commit_prepared_batch(${q(org)}::uuid,'37766',${q(batch)}::uuid,${q(JSON.stringify(sales))}::jsonb,${q(JSON.stringify(items))}::jsonb);`);
 if(result!=='2')throw Error('Synthetic fiscal batch did not commit');
}
export function fiscalForTerminal(terminal){
 const raw=sql(`select coalesce(json_agg(json_build_object('record',row_to_json(r),'items',(select coalesce(json_agg(row_to_json(i)),'[]'::json) from public.pdv_legal_sale_items i where i.organization_id=r.organization_id and i.branch_code=r.branch_code and i.terminal_id=r.terminal_id and i.sale_id=r.sale_id))),'[]'::json) from public.pdv_legal_sale_records r where r.organization_id='00000000-0000-4000-8000-000000000001' and r.branch_code='37766' and r.terminal_id=${q(terminal)};`);
 return JSON.parse(raw);
}
