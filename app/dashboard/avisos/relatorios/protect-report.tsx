import Link from "next/link";
import type { ProtectDailyReport } from "@/src/protect/report";
import styles from "../avisos.module.css";

function duration(seconds: number) {
  if (seconds < 60) return seconds + " s";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " h " + minutes % 60 + " min";
}

export function ProtectReport({ sites, failed }: { sites: ProtectDailyReport; failed: boolean }) {
  if (!sites.length && !failed) return null;
  return <section className={styles.card} aria-labelledby="protect-report">
    <h2 id="protect-report">MonitorIA Protect</h2>
    {failed && <p>O resumo dos equipamentos está temporariamente indisponível.</p>}
    {sites.map(site => {
      const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: site.timezone });
      return <section key={site.siteId}>
        <h3>{site.name}</h3>
        <p>{site.contact ? "Comunicação registrada no dia." : "Sem comunicação registrada no dia."}</p>
        <div className={styles.overview}>
          <article><span>Equipamentos cadastrados</span><strong>{site.devices}</strong></article>
          <article><span>Ausências registradas</span><strong>{site.absences}</strong></article>
          <article><span>Reconexões registradas</span><strong>{site.returns}</strong></article>
          <article><span>Tempo de ausência registrado</span><strong>{duration(site.absenceSeconds)}</strong></article>
          <article><span>Monitoramento interrompido</span><strong>{duration(site.outageSeconds)}</strong></article>
          <article><span>Avisos aceitos pelo provedor</span><strong>{site.sent}</strong></article>
          <article><span>Ausências sem retorno registrado</span><strong>{site.pending}</strong></article>
        </div>
        {!!site.incidents.length && <>
          <h4>Períodos de interrupção</h4>
          <ul>{site.incidents.map(incident => <li key={incident.id}>
            <Link href={`/protect/central?incident=${incident.id}#incidente-${incident.id}`}>
              {incident.cause === "network" ? "Falha da rede" : "Computador sem comunicação"}
              {" · "}{clock.format(new Date(incident.starts))} · {duration(Math.max(0, Math.floor((Date.parse(incident.ends) - Date.parse(incident.starts)) / 1000)))}
              {incident.remains_open ? " · Em aberto" : ""}
            </Link>
          </li>)}</ul>
        </>}
        {!!site.top.length && <>
          <h4>Equipamentos com mais ausências</h4>
          <ul>{site.top.map(item => <li key={item.id}>{item.name} · {item.absences}</li>)}</ul>
        </>}
        {!!site.events.length && <>
          <h4>Acontecimentos do dia</h4>
          <ul>{site.events.map(event => <li key={event.id}>
            <Link href={`/protect/central?event=${event.id}#acontecimento-${event.id}`}>
              {clock.format(new Date(event.observed_at))} · {event.device_name} · {event.kind === "absent" ? "Ausência" : "Reconexão"}
            </Link>
          </li>)}</ul>
        </>}
      </section>;
    })}
  </section>;
}
