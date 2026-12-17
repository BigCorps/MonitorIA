import { redirect } from "next/navigation";
import { createClient } from "@/src/lib/supabase/server";
import { OAuthConsentClient } from "./oauth-consent-client";
import styles from "./oauth-consent.module.css";

export const metadata = { title: "Autorizar integração · MonitorIA" };
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
function scalar(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

export default async function OAuthConsentPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const authorizationId = scalar(params.authorization_id);
  if (!authorizationId) {
    return <main className={styles.page}><section className={styles.card}>
      <h1>Solicitação inválida</h1>
      <p className={styles.lead}>Inicie uma nova conexão com a MonitorIA a partir do aplicativo de inteligência artificial que deseja utilizar.</p>
    </section></main>;
  }

  const supabase = await createClient();
  const { data: claimsData } = await supabase.auth.getClaims();
  const userId = claimsData?.claims?.sub;

  if (!userId) {
    const next = `/oauth/consent?authorization_id=${encodeURIComponent(authorizationId)}`;
    redirect(`/login?next=${encodeURIComponent(next)}`);
  }

  // Importante: getAuthorizationDetails pode APROVAR automaticamente a
  // solicitação se o cliente já tiver consentimento no Supabase. Essa chamada
  // NÃO pode acontecer durante Server Component render / prefetch / retry:
  // uma segunda renderização obtém HTTP 400 "request cannot be processed".
  // A etapa consumidora roda uma única vez no navegador.
  const { data: memberships, error: membershipsError } = await supabase
    .from("organization_members")
    .select("role,organization:organizations(id,name,slug)")
    .eq("user_id", String(userId))
    .order("created_at", { ascending: true });

  if (membershipsError) {
    return <main className={styles.page}><section className={styles.card}>
      <h1>Não foi possível carregar suas organizações</h1>
      <p className={styles.lead}>Atualize a página ou tente conectar novamente pelo aplicativo em que iniciou a conexão.</p>
    </section></main>;
  }

  const organizations = (memberships ?? []).flatMap((membership: any) => {
    const relation = membership.organization;
    const organization = Array.isArray(relation) ? relation[0] : relation;
    return organization
      ? [{ id: String(organization.id), name: String(organization.name), role: String(membership.role) }]
      : [];
  });

  return <OAuthConsentClient authorizationId={authorizationId} organizations={organizations} />;
}
