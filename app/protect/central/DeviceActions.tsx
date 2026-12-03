"use client";
import { useActionState } from "react";
import { updateProtectDevice } from "./actions";
import styles from "../protect.module.css";
export function DeviceActions({ organizationId, siteId, deviceId, name }: { organizationId: string; siteId: string; deviceId: string; name: string }) {
  const [result, action, pending] = useActionState(updateProtectDevice, {});
  return <form action={action} data-protect-editing className={styles.deviceActions}>
    <input type="hidden" name="organization_id" value={organizationId} />
    <input type="hidden" name="site_id" value={siteId} />
    <input type="hidden" name="device_id" value={deviceId} />
    <label className={styles.field}>Nome do aparelho<input name="device_name" defaultValue={name} maxLength={80} /></label>
    <div className={styles.deviceButtons}>
      <button className={styles.primary} disabled={pending} name="operation" value="rename">{pending ? "Salvando…" : "Salvar nome"}</button>
      <button className={styles.secondary} disabled={pending} name="operation" value="pause_hour">Pausar por 1 hora</button>
      <button className={styles.secondary} disabled={pending} name="operation" value="pause_day">Pausar por 24 horas</button>
      <button className={styles.secondary} disabled={pending} name="operation" value="resume">Reativar</button>
    </div>
    {result.message && <p role="status">{result.message}</p>}
  </form>;
}
