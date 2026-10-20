import Link from "next/link";
import type { AgentDiskWarning } from "@/src/lib/agent-storage-status";
import styles from "./agent-storage-warning.module.css";

export function AgentStorageWarning({ warnings }: { warnings: AgentDiskWarning[] }) {
  if (!warnings.length) return null;
  return (
    <section className={styles.warning} data-severity={warnings[0]?.level}
      role="status" aria-label="Aviso sobre armazenamento do computador">
      <div className={styles.heading}>
        <span aria-hidden="true">⚠</span>
        <div>
          <strong>{warnings.some(item => item.level !== "attention")
            ? "Atenção: o armazenamento pode comprometer os vídeos"
            : "Espaço do computador de monitoramento ficando baixo"}</strong>
          <p>Libere espaço em outros arquivos do computador para preservar os vídeos dos acontecimentos.
            Não apague a pasta do MonitorIA.</p>
        </div>
      </div>
      <ul className={styles.computers}>
        {warnings.map(item => (
          <li key={item.agentId}><span>{item.agentName}</span>
            <strong>{item.freeGb.toLocaleString("pt-BR", {
              minimumFractionDigits: 1, maximumFractionDigits: 1,
            })} GB livres</strong>
          </li>
        ))}
      </ul>
      <Link href="/dashboard/installer" className={styles.link}>Ver computadores conectados →</Link>
    </section>
  );
}
