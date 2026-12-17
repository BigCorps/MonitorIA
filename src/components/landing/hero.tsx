import Link from "next/link";
import { appConfig } from "@/src/lib/app-config";
import { vipConfig } from "@/src/vip/config";
import { compatibility, primaryCta, type Cta } from "@/src/lib/landing-content";
import { CtaLink } from "./cta-link";
import { MediaSlot } from "./media-slot";
import { SceneHero } from "./scenes";
import styles from "./landing.module.css";
import playStoreStyles from "./play-store.module.css";

const heroPrimaryCta: Cta = { ...primaryCta, label: "Testar grátis" };
const heroSecondaryCta: Cta = { label: "Ver como funciona", href: "#demonstracao", external: false };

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

export function LandingHeader({ homeAnchors = false }: { homeAnchors?: boolean } = {}) {
  const anchorPrefix = homeAnchors ? "/" : "";
  return (
    <header className={`${styles.header} ${styles.container} ${playStoreStyles.standardLandingHeader}`}>
      <Brand compact />
      <nav className={styles.nav} aria-label="Navegação principal">
        <Link href={`${anchorPrefix}#como-funciona`}>Como funciona</Link>
        <Link href={`${anchorPrefix}#inteligencia`}>Inteligência</Link>
        <Link href={`${anchorPrefix}#planos`}>Planos</Link>
        <Link href="/teste">Verificar câmeras</Link>
        <Link href="/recursos">Recursos</Link>
        <Link href={`${anchorPrefix}#duvidas`}>Dúvidas</Link>
      </nav>
      <div className={`${styles.headerCta} ${playStoreStyles.headerActions}`}>
        <a
          className={playStoreStyles.storeBadgeLink}
          href={playStoreUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Baixar a MonitorIA no Google Play"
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
          aria-label="Baixar a MonitorIA na Microsoft Store"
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
          aria-label="Conhecer a MonitorIA VIP" title="MonitorIA VIP">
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
          <Link href="/artigos">Artigos</Link>
          <Link href="/seguranca-e-privacidade">Segurança</Link>
          <Link href="/ajuda">Central de ajuda</Link>
          <Link href="/contato">Contato</Link>
          <Link href="/privacidade">Privacidade</Link>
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
            <span>Suas câmeras, agora pesquisáveis.</span>
          </p>

          <h1 className={styles.h1}>
            <span className={styles.heroSlogan}>{appConfig.sloganParts.first}</span>
            {appConfig.sloganParts.second}
          </h1>
          </div>

          <div className={styles.heroDetails}>
            <p className={styles.lede}>
              <strong>Suas câmeras já gravam. Agora você pode perguntar o que aconteceu.</strong>{" "}
              Encontre acontecimentos com IA, sem assistir a horas de gravação.
            </p>
            <p className={styles.trialNote}>{compatibility.short}</p>
          </div>
        </div>

        <div className={`${styles.actions} ${styles.heroActions}`}>
          <CtaLink cta={heroPrimaryCta} variant="primary" />
          <CtaLink cta={heroSecondaryCta} variant="ghost" />
        </div>

        <MediaSlot className={styles.heroMedia} label="Painel · Entrada principal">
          <SceneHero />
        </MediaSlot>

        <dl className={`${styles.proof} ${styles.stagger} ${styles.heroProof}`}>
            <div className={styles.proofItem}>
              <strong className={styles.mono}>Valores sob consulta</strong>
              <span>Por câmera ativa, a cada 30 dias. Sem mensalidade fixa.</span>
            </div>
            <div className={styles.proofItem}>
              <strong className={styles.mono}>365 dias</strong>
              <span>Histórico pesquisável e análises em todos os planos.</span>
            </div>
            <div className={styles.proofItem}>
              <strong>Teste sem cartão</strong>
              <span>24 horas com 1 câmera ou 60 minutos com até 6.</span>
            </div>
        </dl>
      </div>
    </section>
  );
}
