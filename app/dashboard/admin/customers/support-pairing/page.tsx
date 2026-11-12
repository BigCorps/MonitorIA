import Link from "next/link";
import { requireInternalOperator } from "@/src/lib/internal-operator";
import { createAdminClient } from "@/src/lib/supabase/admin";
import { AdminShell } from "../../admin-shell";
import { EMERSON_VM_SITE_ID, MEETING_ORGANIZATION_ID } from "./constants";
import { SupportPairingForm } from "./pairing-form";

export const dynamic = "force-dynamic";

export default async function EmersonSupportPairingPage() {
  const operator = await requireInternalOperator();
  const db = createAdminClient();
  const [site, agents, cameras] = await Promise.all([
    db.from("sites").select("id,name,organization_id")
      .eq("id", EMERSON_VM_SITE_ID)
      .eq("organization_id", MEETING_ORGANIZATION_ID)
      .maybeSingle(),
    db.from("agents").select("id")
      .eq("site_id", EMERSON_VM_SITE_ID)
      .neq("status", "disabled").limit(1),
    db.from("cameras").select("id")
      .eq("site_id", EMERSON_VM_SITE_ID).limit(1),
  ]);
  const ready = !site.error && Boolean(site.data) &&
    !agents.error && !cameras.error &&
    (agents.data?.length ?? 0) === 0 && (cameras.data?.length ?? 0) === 0;

  return (
    <AdminShell
      admin={{ email: operator.email }}
      active="customers"
      eyebrow="SUPORTE · MEETING · POSTO1"
      title="Pareamento da VM do Emerson"
      description="Emissão administrativa autenticada. Preserva os Agents existentes e evita acesso à conta pessoal do cliente."
      actions={<Link href="/dashboard/admin/customers">Voltar a Clientes</Link>}
    >
      <SupportPairingForm ready={ready} />
      <p style={{ marginTop: 24 }}>
        Depois do pareamento, valide o RTSP na VM. Somente após receber quadros
        reais, migrar a câmera posto1 e seu vínculo em uma transação revisada.
        Não mova a câmera agora.
      </p>
    </AdminShell>
  );
}
