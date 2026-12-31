import {principal} from "@/src/cloud-assisted/http";
import {notFound} from "next/navigation";
import {createAdminClient} from "@/src/lib/supabase/admin";
import {liteRouting,liteDestination} from "@/src/lib/android-lite";
import {AdminShell} from "../admin-shell";
import {LiteControl} from "./control";
import css from "./control.module.css";

export const dynamic="force-dynamic";
const time=(value:string)=>new Date(value).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"});

export default async function AndroidLitePage() {
  const actor=await principal(true);
  if(actor.response) notFound();
  const operator=actor.user;
  const routing=liteRouting();
  const {data,error}=await createAdminClient().from("android_lite_relays")
    .select("id,agent_id,site_id,gateway_port,channels,revision,last_seen_at,last_status,expires_at,sites(name)")
    .eq("enabled",true).order("created_at",{ascending:false}).limit(100);
  const ready=!!routing&&!error;
  return <AdminShell admin={{email:operator.email??null}} active="cloud" eyebrow="PILOTO PRIVADO"
      title="Câmeras pelo Android" description="Consulte os envios da loja e ajuste a qualidade à distância. A senha do gravador fica na loja.">
    <div className={css.wrap}>
      {!ready&&<p role="alert">O piloto está desativado ou a configuração do ambiente está incompleta.</p>}
      {ready&&<details className={css.card}><summary>Vincular uma unidade</summary><LiteControl ready/></details>}
      {data?.map(row=>{
        const site=Array.isArray(row.sites)?row.sites[0]:row.sites;
        const target=liteDestination(routing,row.id);
        const routed=!!target&&(target.port===null||target.port===row.gateway_port);
        const expired=Date.parse(row.expires_at)<=Date.now();
        const fresh=routed && row.last_seen_at && Date.now()-Date.parse(row.last_seen_at)<125000;
        const health=row.last_status;
        return <section className={css.card} key={row.id}>
          <h2>{site?.name||"Unidade"} · {expired?"Acesso vencido":!routed?"Destino pendente":fresh?"Aparelho conectado":"Aguardando o aparelho"}</h2>
          <p>Porta {row.gateway_port} · Válido até {time(row.expires_at)} · Horário de Brasília</p>
          <code>{row.id}</code>
          {ready&&!routed&&<p role="alert">Confira o destino e a porta desta instalação antes de usar o código no aparelho.</p>}
          {row.last_seen_at&&<p>Última leitura em {time(row.last_seen_at)} · Memória do aplicativo {(health.pssKb/1024).toFixed(1)} MiB</p>}
          {fresh&&!expired&&ready&&health?.cooling&&<p>Vídeo pausado para preservar a memória do caixa.</p>}
          {fresh&&!expired&&ready&&health?.status?.map((s:{channel:number;live:boolean;bytes:number;retries:number})=>
            <p key={s.channel}>Canal {s.channel} · {s.live?"Enviando":"Sem envio confirmado"} · {(s.bytes/1048576).toFixed(1)} MiB na conexão · {s.retries} reconexões</p>)}
          <p>O envio indica atividade no aparelho. Confira o recebimento e a cobertura na VM.</p>
          <LiteControl row={{id:row.id,agent_id:row.agent_id,gateway_port:row.gateway_port,revision:row.revision,channels:row.channels}} ready={ready}/>
        </section>;
      })}
      {ready&&!data?.length&&<p>Nenhum aparelho vinculado a este piloto.</p>}
    </div>
  </AdminShell>;
}
