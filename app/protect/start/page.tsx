import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { appConfig } from "@/src/lib/app-config";
import { protectProductionEnabled } from "@/src/protect/release";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { createClient } from "@/src/lib/supabase/server";
import { requireProtectCommercial } from "../commercial";
import styles from "../protect.module.css";
import { createProtectWorkspace, signUpForProtect } from "./actions";

const notices = new Map([
  ["credentials", "Informe um e-mail válido e uma senha de pelo menos oito caracteres."],
  ["signup", "Não conseguimos criar sua conta agora. Se você já tem acesso, entre com sua conta MonitorIA."],
  ["confirm", "Confira seu e-mail e siga o link de confirmação. Se você já tem conta na MonitorIA, entre abaixo."],
  ["site", "Informe o nome do primeiro estabelecimento."],
  ["unavailable", "Não conseguimos preparar seu estabelecimento agora. Tente novamente em instantes."],
  ["restricted", "O cadastro está reservado à etapa de validação."],
]);

export const dynamic = "force-dynamic";
export const metadata = { title: "Experimente a proteção das suas maquininhas", robots: { index: false } };

export default async function ProtectStart({ searchParams }: { searchParams: Promise<{ status?: string; recover?: string }> }) {
  requireProtectCommercial();
  const origin = (await headers()).get("x-monitoria-origin");
  const query = await searchParams;
  if (protectProductionEnabled() && origin !== appConfig.url) redirect(appConfig.url + "/protect/start" + (query.recover === "1" ? "?recover=1" : ""));
  const user = await getAuthenticatedUser();
  if (user) {
    const supabase = await createClient();
    const membership = await supabase.from("organization_members").select("organization_id").eq("user_id", user.id).limit(1);
    if (membership.data?.length) {
      if (query.recover !== "1") redirect("/protect/central");
      return <main className={styles.shell}><section className={styles.section}>
        <h1>Retomar a configuração Protect</h1>
        <p>Sua conta já tem um estabelecimento. Abra a Central Protect para retomar ou encerre a sessão para trocar de conta.</p>
        <Link className={styles.primary} href="/protect/central" prefetch={false}>Abrir a Central Protect</Link>
        <form action="/auth/signout" method="post"><button type="submit">Encerrar sessão</button></form>
      </section></main>;
    }
    if (membership.error) return <main className={styles.shell}><h1>MonitorIA Protect</h1><p>Tente abrir sua conta novamente em instantes.</p></main>;
  }
  const notice = query.status && notices.get(query.status);
  return (
    <main className={styles.shell}>
      <section className={styles.section}>
        <h1>Experimente a proteção das suas maquininhas</h1>
        <p>Cadastre suas maquininhas e teste os avisos antes de contratar. O monitoramento contínuo começa após a confirmação do pagamento.</p>
        {notice && <p className={styles.notice} role="status">{notice}</p>}
        {user ? (
          <form action={createProtectWorkspace}>
            <label className={styles.field}>Primeiro estabelecimento<input name="site_name" required minLength={2} maxLength={160} autoComplete="organization" /></label>
            <button className={styles.primary}>Continuar</button>
          </form>
        ) : (
          <>
            <form action={signUpForProtect}>
              <label className={styles.field}>E-mail<input type="email" name="email" required maxLength={254} autoComplete="email" /></label>
              <label className={styles.field}>Senha<input type="password" name="password" required minLength={8} maxLength={128} autoComplete="new-password" /></label>
              <button className={styles.primary}>Criar minha conta</button>
            </form>
            <Link href="/login?next=%2Fprotect%2Fstart">Já tenho conta na MonitorIA</Link>
          </>
        )}
      </section>
    </main>
  );
}
