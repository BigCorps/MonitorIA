import Link from "next/link";
import {notFound} from "next/navigation";
import {principal} from "@/src/cloud-assisted/http";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {ApprovalForm} from "./approval-form";
import styles from "../cloud-connections/operator-console.module.css";

export const dynamic="force-dynamic";
export const metadata={title:"Integrações PDV Legal | Operação interna"};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function OfficialPdvOperatorPage({searchParams}:{searchParams:Promise<{organizationId?:string;search?:string}>}){
 const actor=await principal(true);
 if(actor.response)notFound();
 const params=await searchParams;
 const search=typeof params.search==="string"?params.search.trim().slice(0,100):"";
 const org=typeof params.organizationId==="string"&&uuid.test(params.organizationId)?params.organizationId:"";
 const admin=createAdminClient();
 const searchQuery=admin.from("organizations").select("id,name").order("name").limit(100);
 const organizations=search?await searchQuery.ilike("name","%"+search.replace(/[%_]/g,"")+"%"):await searchQuery;
 const [selected,sites,cameras,profiles,branches]=org?await Promise.all([
  admin.from("organizations").select("id,name").eq("id",org).maybeSingle(),
  admin.from("sites").select("id,name,pdv_legal_branch_code").eq("organization_id",org).limit(100),
  admin.from("cameras").select("id,name,site_id").eq("organization_id",org).eq("pairing_status","paired").limit(100),
  admin.from("camera_profiles").select("id,camera_id").eq("organization_id",org).eq("is_active",true).limit(100),
  admin.from("pdv_legal_official_branches").select("branch_code,site_id,status,terminal_ids,validated_at").eq("organization_id",org).order("branch_code").limit(100),
 ]):[null,null,null,null,null];
 const profileIds=(profiles?.data??[]).map(p=>p.id);
 const zones=profileIds.length?await admin.from("camera_zones").select("id,name,camera_profile_id")
   .eq("organization_id",org).eq("zone_type","service").in("camera_profile_id",profileIds).limit(200):null;
 const siteNames=new Map((sites?.data??[]).map(s=>[s.id,s.name]));
 const siteCodes=new Map((sites?.data??[]).map(s=>[s.id,s.pdv_legal_branch_code]));
 const targets=(zones?.data??[]).flatMap(z=>{
   const profile=profiles?.data?.find(p=>p.id===z.camera_profile_id);
   const camera=cameras?.data?.find(c=>c.id===profile?.camera_id);
   return camera&&siteNames.has(camera.site_id)?[{id:[camera.site_id,camera.id,z.id].join(":"),label:[siteNames.get(camera.site_id),siteCodes.get(camera.site_id)?`Filial ${siteCodes.get(camera.site_id)}`:null,camera.name,z.name].filter(Boolean).join(" · ")}]:[];
 });
 const loaded=!!selected?.data&&!selected.error&&!!sites&&!sites.error&&!!cameras&&!cameras.error&&!!profiles&&!profiles.error&&!!branches&&!branches.error&&(!zones||!zones.error);
 return <main className={styles.page}>
   <header className={styles.header}><div><span className={styles.eyebrow}>MONITORIA · OPERAÇÃO INTERNA</span><h1>Integrações PDV Legal</h1><p>Autorize o local e a zona do caixa. O cliente cadastra sua própria credencial no dashboard.</p></div><Link href="/internal/cloud-connections">Conexões em nuvem</Link></header>
   <section className={styles.panel}>
     <form method="get" style={{display:"flex",gap:12,flexWrap:"wrap"}}><label>Buscar empresa <input name="search" defaultValue={search}/></label><button type="submit">Buscar</button></form>
     <form method="get" style={{display:"flex",gap:12,flexWrap:"wrap",marginTop:12}}><input type="hidden" name="search" value={search}/><select aria-label="Empresa" name="organizationId" defaultValue={org} required><option value="">Selecione a empresa</option>{(organizations.data??[]).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select><button type="submit">Abrir empresa</button></form>
   </section>
   {org&&loaded?<section className={styles.panel}><h2>{selected!.data!.name}</h2>
     {(branches!.data??[]).map(b=><p key={b.branch_code}>{siteNames.get(b.site_id)} · {b.branch_code} · {b.status==="enabled"?"Credencial validada":b.status==="paused"?"Pausada":"Aguardando token"} · {b.terminal_ids?.length??0} caixa(s)</p>)}
     <h3>Locais cadastrados</h3>
     {(sites!.data??[]).filter(s=>s.pdv_legal_branch_code).map(s=><p key={s.id}>{s.name} · Código {s.pdv_legal_branch_code}{(branches!.data??[]).some(b=>b.site_id===s.id)?"":" · Cadastro de referência (não ativa integração)"}</p>)}
     <h3>Autorizar filial com um caixa</h3>
     <ApprovalForm organizationId={org} targets={targets}/>
     <p>Para mais de um caixa, a vinculação individual é necessária. Não reutilize a zona de outro terminal.</p>
   </section>:org?<p role="status">Não foi possível carregar a empresa.</p>:null}
 </main>;
}
