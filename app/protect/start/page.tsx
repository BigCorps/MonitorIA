import { ProtectAttributionFields } from "@/src/components/analytics/protect-attribution";
import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { appConfig } from "@/src/lib/app-config";
import { protectProductionEnabled } from "@/src/protect/release";
import { getAuthenticatedUser } from "@/src/lib/auth";
import { createClient } from "@/src/lib/supabase/server";
import { requireProtectCommercial } from "../commercial";
import loginStyles from "../../login/login-page.module.css";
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
  let recover = false;
  let membershipError = false;
  if (user) {
    const supabase = await createClient();
    const membership = await supabase.from("organization_members").select("organization_id").eq("user_id", user.id).limit(1);
    if (membership.data?.length) {
      if (query.recover !== "1") redirect("/protect/central");
      recover = true;
    }
    membershipError = Boolean(membership.error);
  }
  const notice = query.status && notices.get(query.status);
  return (
    <main className={`auth-page ${loginStyles.page}`}>
      <section className={`auth-intro ${loginStyles.intro}`}>
        <Link href="/protect" className="auth-brand" aria-label="MonitorIA Protect — página inicial">
          <span className="auth-logo-mark" aria-hidden="true">
            <img src="/favicon.svg" alt="" width={25} height={25} />
          </span>
          <span>Monitor<span>IA</span> Protect</span>
        </Link>
        <div>
          <span className="auth-kicker">PROTEÇÃO PARA O SEU NEGÓCIO</span>
          <h1>Suas maquininhas protegidas. Sua loja mais tranquila.</h1>
          <p>Receba avisos quando maquininhas e outros aparelhos compatíveis deixam de responder na rede do seu estabelecimento ou voltam a ser detectados.</p>
          <ul>
            <li>Funciona sem precisar de câmeras</li>
            <li>Avisos por Push, SMS e WhatsApp</li>
            <li>Monitoramento em segundo plano no Windows</li>
            <li>Uma assinatura por estabelecimento</li>
          </ul>
        </div>
        <small>Desenvolvido por {appConfig.company} · MonitorIA Protect</small>
      </section>
      <section className={`auth-form-shell ${loginStyles.formShell}`}>
        <div className={`auth-form-card ${loginStyles.formCard}`}>
          <Link href="/protect" className={loginStyles.mobileBrand} aria-label="MonitorIA Protect — página inicial">
            <img src="/favicon.svg" alt="" width={30} height={30} />
            <span>Monitor<em>IA</em> Protect</span>
          </Link>
          <div className="auth-form-heading">
            <span className={loginStyles.desktopKicker}>MonitorIA Protect</span>
            <h2>{recover ? "Retomar sua proteção" : membershipError ? "Não foi possível abrir sua conta" : user ? "Cadastre seu estabelecimento" : "Comece seu teste grátis"}</h2>
            <p>{recover ? "Sua conta já tem um estabelecimento. Retome a configuração ou encerre a sessão para trocar de conta." : membershipError ? "Tente abrir sua conta novamente em instantes." : user ? "Informe o nome do local que você quer proteger. Não é necessário cadastrar câmeras." : "Crie sua conta e configure a proteção dos seus aparelhos antes de contratar. O monitoramento contínuo começa após a confirmação do pagamento."}</p>
          </div>
          {notice && <div className={`form-alert ${query.status === "confirm" ? "success" : "error"}`} role="status">{notice}</div>}
          {membershipError ? (
            <Link href="/protect/start" className={loginStyles.switchLink}>Tentar novamente</Link>
          ) : recover ? (
            <div className="auth-form">
              <Link className={loginStyles.switchLink} href="/protect/central" prefetch={false}>Abrir a Central Protect</Link>
              <form action="/auth/signout" method="post" className="auth-form"><button className="auth-submit secondary" type="submit">Encerrar sessão</button></form>
            </div>
          ) : user ? (
            <form action={createProtectWorkspace} className="auth-form">
              <ProtectAttributionFields/>
              <label><span>Primeiro estabelecimento</span><input name="site_name" required minLength={2} maxLength={160} autoComplete="organization" placeholder="Ex.: Minha loja" /></label>
              <button className="auth-submit" type="submit">Continuar</button>
            </form>
          ) : (
            <>
              <form action={signUpForProtect} className="auth-form">
                <ProtectAttributionFields/>
                <label><span>E-mail</span><input type="email" name="email" required maxLength={254} autoComplete="email" placeholder="voce@empresa.com.br" /></label>
                <label><span>Senha</span><input type="password" name="password" required minLength={8} maxLength={128} autoComplete="new-password" placeholder="Mínimo de 8 caracteres" /></label>
                <button className="auth-submit" type="submit">Criar minha conta</button>
              </form>
              <div className="auth-divider"><span>já possui conta?</span></div>
              <Link className={loginStyles.switchLink} href="/login?next=%2Fprotect%2Fstart">Entrar com minha conta MonitorIA</Link>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
