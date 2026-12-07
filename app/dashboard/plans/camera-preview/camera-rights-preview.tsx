"use client";
import { useState } from "react";
import Link from "next/link";
import { candidateCameraRights, type CandidateAssignment } from "@/src/billing/camera-rights-candidate";
import styles from "../../avisos/avisos.module.css";

const initial: CandidateAssignment = { planCode: "off", processing: "local", noticesAddOn: false };
const labels = { off: "Sem monitoramento", basic: "Econômico", standard: "Equilibrado", intensive: "Detalhado" } as const;

export function CameraRightsPreview({ cameras }: { cameras: { id: string; name: string }[] }) {
  const [draft, setDraft] = useState<Record<string, CandidateAssignment>>({});
  const change = (id: string, next: CandidateAssignment) => setDraft(before => ({ ...before, [id]: next }));
  const rows = cameras.map(camera => {
    const assignment = draft[camera.id] ?? initial;
    return { ...camera, assignment, rights: candidateCameraRights(assignment) };
  });
  const monitored = rows.filter(row => row.rights?.monitoring);
  return <>
    <section className={styles.card}><h2>Escolha uma combinação</h2>
      <p>Todos os controles desta tela são simulações. Nada é salvo e as escolhas não representam o estado atual das câmeras.</p>
      {!cameras.length && <p>Nenhuma câmera cadastrada para esta prévia.</p>}
      {rows.map(({ id, name, assignment, rights }) => <article className={styles.card} key={id}>
        <h3>{name}</h3>
        <div className={styles.formGrid}>
          <label className={styles.field}>Plano<select value={assignment.planCode} onChange={event => {
            const planCode = event.target.value as CandidateAssignment["planCode"];
            change(id, { ...assignment, planCode, processing: planCode === "basic" || planCode === "off" ? "local" : assignment.processing,
              noticesAddOn: planCode === "off" || planCode === "intensive" ? false : assignment.noticesAddOn });
          }}>{Object.entries(labels).map(([code,label]) => <option key={code} value={code}>{label}</option>)}</select></label>
          {rights?.monitoring && <>
            <label className={styles.field}>Processamento<select value={assignment.processing}
              onChange={event => change(id, { ...assignment, processing: event.target.value === "cloud" ? "cloud" : "local" })}>
              <option value="local">Local</option>{assignment.planCode !== "basic" && <option value="cloud">Nuvem</option>}
            </select></label>
            {rights.noticesIncluded ? <p>Avisos incluídos</p> :
              <label><input type="checkbox" checked={assignment.noticesAddOn} onChange={event => change(id, { ...assignment, noticesAddOn: event.target.checked })} /> Adicionar Avisos a esta câmera</label>}
          </>}
        </div>
        {rights?.monitoring ? <p>Pesquisa IA e aplicativo · Evidências: {rights.evidenceDays} dias · Dados: {rights.metadataDays} dias · Avisos: {rights.notices ? "sim" : "não"} · Integração de vendas: {rights.pdv ? "sim" : "não"} · Relatórios avançados: {rights.advancedReports ? "sim" : "não"}</p> : <p>Sem monitoramento na simulação.</p>}
      </article>)}
    </section>
    <section className={styles.card} aria-live="polite"><h2>Resumo da seleção</h2>
      <p>{monitored.length} câmera(s) com monitoramento · {monitored.filter(row => row.rights?.notices).length} com Avisos · {monitored.filter(row => row.rights?.pdv).length} com integração de vendas · {monitored.filter(row => row.rights?.advancedReports).length} com relatórios avançados.</p>
      <p>Valores sob consulta. A conexão com o fornecedor de vendas pode ser compartilhada, mas a conferência visual e os recursos avançados são individuais.</p>
      <Link href="/contato" className="panel-secondary-action">Consultar condições</Link>
    </section>
  </>;
}
