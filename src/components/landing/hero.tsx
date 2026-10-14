import Link from "next/link";
import { appConfig } from "@/src/lib/app-config";
import { vipConfig } from "@/src/vip/config";
import { compatibility, primaryCta, type Cta } from "@/src/lib/landing-content";
import { CtaLink } from "./cta-link";
import { MediaSlot } from "./media-slot";
import { SceneHero } from "./scenes";
import styles from "./landing.module.css";
import playStoreStyles from "./play-store.module.css";

const accountCta: Cta = {
  label: "Acessar minha Conta",
  href: "/dashboard",
  external: false,
};

const heroPrimaryCta: Cta = {
  ...primaryCta,
  label: primaryCta.href.startsWith("/login")
    ? "Testar nas minhas câmeras"
    : primaryCta.label,
};

const playStoreUrl =
  "https://play.google.com/store/apps/details?id=cam.monitoria.twa";

const microsoftStoreUrl =
  "https://apps.microsoft.com/store/detail/XPDC2BLXQ99DTG";

export function Brand({ compact = false }: { compact?: boolean } = {}) {
  return (
    <Link href="/" className={`${styles.brand} ${compact ? playStoreStyles.headerBrand : ""}`} aria-label={`${appConfig.name} — página inicial`}>
      <img src="/favicon.svg" alt="" width={27} height={27} />
      <span>
        Monitor<em>IA</em>.cam
      </span>
    </Link>
  );
}

export function LandingHeader() {
  return (
    <header className={`${styles.header} ${styles.container} ${playStoreStyles.standardLandingHeader}`}>
      <Brand compact />
      <nav className={styles.nav} aria-label="Navegação principal">
        <Link href="#como-funciona">Como funciona</Link>
        <Link href="#inteligencia">Inteligência</Link>
        <Link href="#planos">Planos</Link>
        <Link href="/recursos">Recursos</Link>
        <Link href="#duvidas">Dúvidas</Link>
      </nav>
      <div className={`${styles.headerCta} ${playStoreStyles.headerActions}`}>
        <a
          className={playStoreStyles.storeBadgeLink}
          href={playStoreUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Baixar o MonitorIA no Google Play"
        >
          <img
            className={playStoreStyles.storeBadge}
            src="/playstore-badge.png"
            alt="Disponível no Google Play"
            width={492}
            height={150}
          />
        </a>

        <a
          className={`${playStoreStyles.storeBadgeLink} ${playStoreStyles.microsoftStoreLink}`}
          href={microsoftStoreUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Baixar o MonitorIA na Microsoft Store"
        >
          <img
            className={playStoreStyles.storeBadge}
            src="/microsoft-store-badge.png"
            alt="Disponível na Microsoft Store"
            width={1760}
            height={538}
          />
        </a>

        <Link className={`${styles.btn} ${styles.btnPrimary} ${playStoreStyles.headerLogin}`} href="/dashboard">
          Entrar
        </Link>
        <a className={playStoreStyles.vipShortcut} href={vipConfig.url}
          aria-label="Conhecer o MonitorIA VIP" title="MonitorIA VIP">
          VIP
        </a>
      </div>
    </header>
  );
}

export function LandingFooter() {
  return (
    <footer className={`${styles.footer} ${styles.container}`}>
      <div className={styles.footerRow}>
        <Brand />
        <nav aria-label="Links do rodapé">
          <Link href="/como-funciona">Como funciona</Link>
          <Link href="/recursos">Recursos</Link>
          <Link href="/seguranca-e-privacidade">Segurança</Link>
          <Link href="/contato">Contato</Link>
          <Link href="/privacidade">Privacidade</Link>
          <Link href="/retencao">Retenção</Link>
          <Link href="/subprocessadores">Subprocessadores</Link>
          <Link href="/termos">Termos</Link>
        </nav>
      </div>
      <div className={styles.footerRow}>
        <span>
          ©&nbsp;2026{" "}
          <a
            href="https://bigcorps.com.br"
            target="_blank"
            rel="noopener noreferrer"
          >
            {appConfig.company}
          </a>
          . Todos os direitos reservados.
        </span>
        <span>{appConfig.slogan}</span>
      </div>
    </footer>
  );
}

export function Hero() {
  return (
    <section className={`${styles.hero} ${styles.container} ${styles.standardHero}`}>
      <div className={`${styles.heroGrid} ${styles.recede} ${styles.heroAlignedGrid}`}>
        <div className={styles.heroCopy}>
          <div className={styles.heroIntro}>
          <p className={styles.eyebrow}>
            <span className={styles.eyebrowTime}>08:12</span>
            <span>Algo aconteceu. Você precisa da resposta.</span>
          </p>

          <h1 className={styles.h1}>
            <span className={styles.heroSlogan}>{appConfig.sloganParts.first}</span>
            {appConfig.sloganParts.second}
          </h1>
          </div>

          <div className={styles.heroDetails}>
            <p className={styles.lede}>
            Em vez de rebobinar horas de DVR, pesquise o que aconteceu e chegue ao horário certo,
            às evidências e ao trecho que importa. Utilize nossa Pesquisa IA ou conecte via MCP ao ChatGPT, Claude e outras IAs.
          </p>

          <p
            className={styles.trialNote}
            style={{
              marginTop: "18px",
              color: "var(--mint)",
              fontWeight: 700,
            }}
          >
            Teste em tempo real e configure tudo sozinho em cerca de 10 minutos, sem precisar de técnico ou especialista.
            Se precisar de ajuda, basta chamar o suporte em tempo real.
          </p>

          <p className={styles.trialNote} style={{ marginTop: "14px" }}>
            {compatibility.short}
          </p>
          </div>
        </div>

        <div className={`${styles.actions} ${styles.heroActions}`}>
          <CtaLink cta={heroPrimaryCta} variant="primary" />
          <CtaLink cta={accountCta} variant="ghost" />
        </div>

        <MediaSlot className={styles.heroMedia} label="Painel · Entrada principal">
          <SceneHero />
        </MediaSlot>

        <dl className={`${styles.proof} ${styles.stagger} ${styles.heroProof}`}>
            <div className={styles.proofItem}>
              <strong className={styles.mono}>R$ 39,90*</strong>
              <span>Valor acessivel por câmera. Sem mensalidade fixa. *a partir</span>
            </div>
            <div className={styles.proofItem}>
              <strong className={styles.mono}>365 dias</strong>
              <span>Histórico pesquisável e análises em todos os planos.</span>
            </div>
            <div className={styles.proofItem}>
              <strong>Sem cartão</strong>
              <span>Pague facilmente com Pix e sem renovação automática.</span>
            </div>
            <div className={styles.proofItem}>
              <strong>Suas câmeras</strong>
              <span>DVR ou câmera de Aplicativo. Nenhum equipamento novo para comprar.</span>
            </div>
        </dl>
      </div>
    </section>
  );
}
