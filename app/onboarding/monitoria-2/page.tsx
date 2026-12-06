import Link from "next/link";
import { z } from "zod";
import { requireCatalogPreview } from "@/src/billing/catalog-preview";
import { candidateCameraQuantity, catalogPlanCode, quoteCandidateCount } from "@/src/billing/catalog-v2";
import { formatBrl } from "@/src/billing/pricing";
import { getCurrentOrganization } from "@/src/lib/dashboard-data";
import styles from "@/app/vip/homologacao/history.module.css";
import { saveCandidateDraft } from "./actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Configuração assistida", robots: { index: false, follow: false } };

const draftSchema = z.object({
  plan: catalogPlanCode, quantity: candidateCameraQuantity, processing: z.enum(["local", "cloud"]),
  setup: z.enum(["self", "assisted"]), catalog: z.string(),
});

export default async function OnboardingCandidate({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user, catalog } = await requireCatalogPreview();
  const [params, organization] = await Promise.all([searchParams, getCurrentOrganization(user.id)]);
  const saved = draftSchema.safeParse(user.user_metadata.monitoria2_preview_draft);
  const previous = saved.success && saved.data.catalog === catalog.version ? saved.data : null;
  const inputPlan = catalogPlanCode.safeParse(params.plan);
  const inputQuantity = candidateCameraQuantity.safeParse(Number(params.quantidade));
  const plan = inputPlan.success ? inputPlan.data : previous?.plan ?? "basic";
  const quantity = inputQuantity.success ? inputQuantity.data : previous?.quantity ?? 1;
  const quote = quoteCandidateCount(catalog, plan, quantity);

  return <main className={styles.page}>
    <header><h1>Configurar a MonitorIA</h1><p>Prévia interna. A configuração abaixo salva suas escolhas para continuar depois.</p></header>
    <section className={styles.panel}>
      <form className={styles.comparison} action={saveCandidateDraft}>
        <fieldset>
          <legend>Plano e quantidade</legend>
          <label>Plano<select name="plan" defaultValue={plan}>{catalog.plans.map((entry) => <option key={entry.code} value={entry.code}>{entry.displayName}</option>)}</select></label>
          <label>Câmeras<input type="number" name="quantity" min={1} max={999} required defaultValue={quantity} /></label>
          <p>Última seleção · {formatBrl(quote.totalCents)} por mês na simulação</p>
        </fieldset>
        <fieldset>
          <legend>Conexão e processamento</legend>
          <label>Processamento<select name="processing" defaultValue={plan === "basic" ? "local" : previous?.processing ?? "local"}>
            <option value="local">No equipamento</option><option value="cloud">Na nuvem · Equilibrado e Detalhado</option>
          </select></label>
          <label>Instalação<select name="setup" defaultValue={previous?.setup ?? "self"}>
            <option value="self">Configurar pelo fluxo atual</option><option value="assisted">Solicitar instalação guiada</option>
          </select></label>
        </fieldset>
        <button type="submit">Salvar configuração</button>
      </form>
      {params.erro && <p role="status">{params.erro === "modalidade" ? "Selecione uma modalidade disponível no plano." : "A configuração não foi salva. Confira os valores."}</p>}
      {params.salvo === "1" && <p role="status">Configuração salva nesta conta.</p>}
    </section>
    {previous && <section className={styles.panel}>
      <h2>Conectar câmeras</h2>
      {previous.setup === "assisted"
        ? <Link href="/contato">Conversar sobre instalação guiada</Link>
        : <Link href={organization ? "/dashboard/cameras" : "/onboarding"}>Abrir a configuração de câmeras</Link>}
    </section>}
  </main>;
}
