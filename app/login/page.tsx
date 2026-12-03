import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  getAuthenticatedUser,
  normalizeNextPath,
} from "@/src/lib/auth";
import { sendMagicLink } from "./actions";
import { AuthButtons } from "./auth-buttons";
import { PasswordLoginForm } from "./password-login-form";
import { SignupWizard } from "./signup-wizard";
import { appConfig } from "@/src/lib/app-config";
import {
  PASSKEY_LOGIN_HINT_COOKIE,
} from "@/src/lib/passkey-login-hint";
import loginStyles from "./login-page.module.css";
import { protectPreviewAuthOrigin } from "@/src/protect/installation";

export const metadata = { title: "Entrar" };
export const dynamic = "force-dynamic";

type LoginPageProps = {
  searchParams: Promise<
    Record<string, string | string[] | undefined>
  >;
};

function Logo() {
  return (
    <span className="auth-logo-mark" aria-hidden="true">
      <img src="/favicon.svg" alt="" width={25} height={25} />
    </span>
  );
}

function MobileBrand({ protect = false }: { protect?: boolean }) {
  return (
    <Link
      href={protect ? "/protect" : "/"}
      className={loginStyles.mobileBrand}
      aria-label={protect ? "MonitorIA Protect — página inicial" : "MonitorIA.cam — página inicial"}
    >
      <img src="/favicon.svg" alt="" width={30} height={30} />
      <span>
        Monitor<em>IA</em>{protect ? " Protect" : ".cam"}
      </span>
    </Link>
  );
}

function firstValue(value: string | string[] | undefined) {
  return typeof value === "string" ? value : null;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const message = firstValue(params.message);
  const error = firstValue(params.error);
  const next = normalizeNextPath(firstValue(params.next) ?? "/dashboard");
  const protectOrigin = protectPreviewAuthOrigin(next);
  const wantsSignup = params.criar === "1";
  const isProtectLogin = ["/protect/start", "/protect/central", "/dashboard/protect"].includes(next.split(/[?#]/, 1)[0]);
  const isVipLogin = next.startsWith("/vip/");

  const user = await getAuthenticatedUser();
  if (user) redirect(next);
  if (isProtectLogin && wantsSignup) redirect("/protect/start");

  const cookieStore = await cookies();
  const showPasskey =
    cookieStore.get(PASSKEY_LOGIN_HINT_COOKIE)?.value === "1";

  return (
    <main className={`auth-page ${loginStyles.page} ${isVipLogin ? loginStyles.vipContext : ""}`}>
      <section className={`auth-intro ${loginStyles.intro}`}>
        <Link href={isProtectLogin ? "/protect" : "/"} className="auth-brand">
          <Logo />
          <span>
            Monitor<span>IA</span>{isProtectLogin ? " Protect" : ".cam"}
          </span>
        </Link>

        <div>
          <span className="auth-kicker">{isProtectLogin ? "ACESSO MONITORIA PROTECT" : isVipLogin ? "ACESSO MONITORIA VIP" : "ACESSO SEGURO"}</span>
          <h1>{isProtectLogin ? "Suas maquininhas protegidas. Sua loja mais tranquila." : isVipLogin ? "Seu Projeto VIP continua aqui." : "Sua memória visual começa aqui."}</h1>
          {isProtectLogin ? <>
            <p>Entre para acompanhar seus aparelhos, configurar os avisos e gerenciar a proteção do seu estabelecimento.</p>
            <ul>
              <li>Funciona sem precisar de câmeras</li>
              <li>Avisos por Push, SMS e WhatsApp</li>
              <li>Monitoramento em segundo plano no Windows</li>
            </ul>
          </> : <>
            <p>Entre para configurar seus locais, suas câmeras e por quanto tempo cada coisa fica guardada.</p>
            <ul>
              <li>Os dados de cada empresa ficam separados</li>
              <li>As senhas das câmeras não saem do seu computador</li>
              <li>Entre com Google, senha ou link no e-mail</li>
            </ul>
          </>}
        </div>

        <small>
          Desenvolvido por {appConfig.company} · {isProtectLogin ? "MonitorIA Protect" : appConfig.slogan}
        </small>
      </section>

      <section className={`auth-form-shell ${loginStyles.formShell}`}>
        <div className={`auth-form-card ${loginStyles.formCard}`}>
          <MobileBrand protect={isProtectLogin} />

          <div className="auth-form-heading">
            <span className={loginStyles.desktopKicker}>{isProtectLogin ? "MonitorIA Protect" : isVipLogin ? "MonitorIA VIP" : "MonitorIA.cam"}</span>
            <h2>
              {wantsSignup ? "Começar seu teste grátis" : isProtectLogin ? "Entrar na MonitorIA Protect" : isVipLogin ? "Entrar na MonitorIA VIP" : "Entrar no painel"}
            </h2>
            <p>
              {wantsSignup
                ? "Vamos fazer três passos rápidos e deixar seu primeiro acesso preparado."
                : isProtectLogin
                  ? "Use sua conta MonitorIA para continuar a proteção dos seus aparelhos."
                  : isVipLogin
                  ? "Use a mesma conta MonitorIA vinculada ao seu Projeto VIP. Você não precisa criar outro cadastro."
                  : "Use a mesma forma de acesso que você utilizou quando criou sua conta."}
            </p>
          </div>

          {message ? <div className="form-alert success">{message}</div> : null}
          {error ? <div className="form-alert error">{error}</div> : null}

          {wantsSignup ? (
            <SignupWizard />
          ) : (
            <>

              <AuthButtons next={next} showPasskey={showPasskey && !protectOrigin} protectOrigin={protectOrigin ?? undefined} />

              <div className="auth-divider">
                <span>ou use sua senha</span>
              </div>

              <PasswordLoginForm next={next} />

              <div className="auth-divider">
                <span>não quer usar senha?</span>
              </div>

              <form action={sendMagicLink} className="magic-form">
                <input type="hidden" name="next" value={next} />
                <input
                  name="email"
                  type="email"
                  autoComplete="email"
                  placeholder="Seu e-mail para receber o link"
                  required
                />
                <button type="submit">Enviar link de acesso</button>
              </form>
            </>
          )}

          <div className="auth-divider">
            <span>{wantsSignup ? "já possui conta?" : "ainda não possui conta?"}</span>
          </div>

          <Link
            className={loginStyles.switchLink}
            href={
              wantsSignup
                ? `/login?next=${encodeURIComponent(next)}`
                : isProtectLogin ? "/protect/start" : protectOrigin ? next : `/login?criar=1&next=${encodeURIComponent(next)}`
            }
          >
            {wantsSignup ? "Voltar para o login" : "Criar uma nova conta"}
          </Link>
        </div>
      </section>
    </main>
  );
}
