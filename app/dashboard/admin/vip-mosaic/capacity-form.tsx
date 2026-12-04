"use client";

import { useActionState } from "react";
import { saveVipMosaicCapacity } from "./capacity-actions";
import styles from "../admin.module.css";

export type MosaicCapacityFields = {
  revision: string;
  agent_id: string | null;
  mode: string;
  state: string;
  camera_limit: number;
  group_camera_limit: number;
  group_limit: number;
  duration_minutes: number;
  health_grace_seconds: number;
  budget_usd: number;
  window_start: string;
  window_end: string;
};

export function VipMosaicCapacityForm({ organization, defaults }: { organization: string; defaults: MosaicCapacityFields }) {
  const [message, save, saving] = useActionState(saveVipMosaicCapacity, "");
  return (
    <details>
      <summary>{organization} · {defaults.revision ? "Editar autorização" : "Configurar autorização"}</summary>
      <form action={save} className={styles.formGrid}>
        <input type="hidden" name="organization" value={organization} />
        <input type="hidden" name="revision" value={defaults.revision} />
        <label>Instalação opcional <input name="agentId" defaultValue={defaults.agent_id ?? ""} /></label>
        <label>Modalidade <select name="mode" defaultValue={defaults.mode}>
          <option value="homologation">Homologação</option><option value="contract">Contrato VIP</option>
        </select></label>
        <label>Estado <select name="state" defaultValue={defaults.state}>
          <option value="draft">Configuração</option><option value="active">Ativa</option>
          <option value="paused">Pausada</option><option value="ended">Encerrada</option>
        </select></label>
        <label>Total de câmeras <input name="cameraLimit" type="number" min="1" max="64" defaultValue={defaults.camera_limit} required /></label>
        <label>Câmeras por grupo <input name="groupCameraLimit" type="number" min="1" max="64" defaultValue={defaults.group_camera_limit} required /></label>
        <label>Grupos por instalação <input name="groupLimit" type="number" min="1" max="3" defaultValue={defaults.group_limit} required /></label>
        <label>Duração em minutos <input name="durationMinutes" type="number" min="1" max="10080" defaultValue={defaults.duration_minutes} required /></label>
        <label>Tolerância dos avisos em segundos <input name="healthGraceSeconds" type="number" min="30" max="1800" defaultValue={defaults.health_grace_seconds} required /></label>
        <label>Orçamento de IA em USD <input name="budgetUsd" type="number" min="0.00000001" step="0.00000001" defaultValue={defaults.budget_usd} required /></label>
        <label>Início da autorização (UTC) <input name="windowStart" defaultValue={new Date(defaults.window_start).toISOString()} required /></label>
        <label>Fim da autorização (UTC) <input name="windowEnd" defaultValue={new Date(defaults.window_end).toISOString()} required /></label>
        <button type="submit" disabled={saving}>{saving ? "Salvando…" : "Salvar autorização"}</button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}
