import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell } from "../admin-shell";
import { ManageUploads } from "./manage";
import styles from "./manage.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Envio de relatórios | Admin MonitorIA" };

export default async function ReportsAdminPage() {
  const actor = await requireInternalOperator();
  const { data, error } = await createAdminClient().from("pdv_upload_grants")
    .select("id,created_at,redeemed_at,expires_at")
    .eq("actor_id", actor.id)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });

  return (
    <AdminShell
      admin={actor}
      active="reports"
      eyebrow="INTEGRAÇÕES"
      title="Envio de relatórios"
      description="Autorize o envio de arquivos para todos os clientes com integração por relatório habilitada. A permissão é válida por 30 dias e não dá acesso ao painel administrativo."
    >
      {error || !data ? (
        <p role="alert" className={styles.error}>
          Não foi possível consultar os acessos. <a href="/dashboard/admin/relatorios">Tentar novamente</a>
        </p>
      ) : (
        <ManageUploads grants={data} />
      )}
    </AdminShell>
  );
}
