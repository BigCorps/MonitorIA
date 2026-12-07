import type { ReactNode } from "react";
import Link from "next/link";
import { vipConfig } from "@/src/vip/config";
import { vipCommercialCopyEnabled, vipCommercialLandingCopy, vipQuoteUrl } from "@/src/lib/vip-landing-content";
import { SceneHero } from "@/src/components/landing/scenes";
import styles from "@/src/components/landing/landing.module.css";
import vip from "@/app/vip/landing/vip-landing.module.css";

export function VipBrand() {
  return (
    <Link
      href="/"
      className={`${styles.brand} ${vip.brand}`}
      aria-label="MonitorIA VIP — página inicial"
    >
      <img src="/vip-favicon.svg" alt="" width={27} height={27} />
      <span>
        Monitor<em>IA</em>.cam
      </span>
      <b className={vip.vipPill}>VIP</b>
    </Link>
  );
}

export function VipLandingHeader() {
  return (
    <header className={`${styles.header} ${styles.container}`}>
      <VipBrand />

      <nav className={styles.nav} aria-label="Navegação da MonitorIA VIP">
        <Link href="#como-funciona">Como funciona</Link>
        <Link href="#inteligencia">Inteligência</Link>
        <Link href="#planos">Soluções</Link>
        <Link href="#duvidas">Dúvidas</Link>
        <Link href="#contato">Falar com especialista</Link>
      </nav>

      <div className={styles.headerCta}>
        <a
          className={`${styles.btn} ${styles.btnGhost} ${vip.goldGhost} ${vip.vipClientLink}`}
          href="/vip/access"
          data-vip-event="client_login"
          aria-label="Acessar área de clientes MonitorIA VIP"
        >
          <span className={vip.vipClientDesktop}>Já sou cliente VIP</span>
          <span className={vip.vipClientMobile}>Sou VIP</span>
        </a>
      </div>
    </header>
  );
}

function VipMedia({
  label,
  children,
  className = "",
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure
      className={`${styles.media} ${vip.media} ${className}`}
    >
      <figcaption className={styles.mediaBar}>
        <span>
          <i className={`${styles.dot} ${vip.goldDot}`} aria-hidden="true" />
          <b>{label}</b>
        </span>
        <span className={styles.mono}>MonitorIA VIP</span>
      </figcaption>
      {children}
    </figure>
  );
}

export function VipHero() {
  const { hero: vipHero, proof: vipProof } = vipCommercialLandingCopy(vipCommercialCopyEnabled());
  return (
    <section className={`${styles.hero} ${styles.container} ${vip.vipHero}`}>
      <div className={`${styles.heroGrid} ${styles.recede} ${styles.heroAlignedGrid} ${vip.vipHeroGrid}`}>
        <div className={styles.heroCopy}>
          <div className={styles.heroIntro}>
          <p className={`${styles.eyebrow} ${vip.eyebrow}`}>
            {vipHero.kicker}
          </p>

          <h1 className={`${styles.h1} ${vip.vipHeroTitle}`}>
            <span className={styles.heroSlogan}>{vipHero.titleFirst}</span>
            <strong className={vip.goldText}>{vipHero.titleSecond}</strong>
          </h1>
          </div>

          <div className={styles.heroDetails}>
            <p className={styles.lede}>{vipHero.lede}</p>

          <p className={`${styles.trialNote} ${vip.heroNote}`}>
            {vipHero.note}
          </p>
          </div>
        </div>

        <div className={`${styles.actions} ${styles.heroActions}`}>
          <a
            className={`${styles.btn} ${vip.goldButton}`}
            href={vipQuoteUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-vip-event="hero_contact"
          >
            Consultar
          </a>
          <a
            className={`${styles.btn} ${styles.btnGhost} ${vip.goldGhost}`}
            href="#planos"
            data-vip-event="hero_plans"
          >
            Conhecer as soluções
          </a>
        </div>

        <VipMedia className={styles.heroMedia} label="Painel executivo · Projeto VIP">
          <div className={vip.goldScene}>
            <SceneHero />
          </div>
        </VipMedia>

        <dl className={`${styles.proof} ${styles.stagger} ${styles.heroProof}`}>
            {vipProof.map((item) => (
              <div className={styles.proofItem} key={item.value}>
                <strong
                  className={
                    item.value.includes("10") || item.value.includes("Detalhado")
                      ? `${styles.mono} ${vip.goldText}`
                      : vip.goldText
                  }
                >
                  {item.value}
                </strong>
                <span>{item.label}</span>
              </div>
            ))}
        </dl>
      </div>
    </section>
  );
}

export function VipLandingFooter() {
  return (
    <footer className={`${styles.footer} ${styles.container}`}>
      <div className={styles.footerRow}>
        <VipBrand />
        <nav aria-label="Links do rodapé">
          <a href="#como-funciona">Como funciona</a>
          <a href="#inteligencia">Inteligência</a>
          <a href="#planos">Soluções</a>
          <a href="https://monitoria.cam/seguranca-e-privacidade">Segurança</a>
          <a href="https://monitoria.cam/contato">Contato</a>
          <a href="https://monitoria.cam/privacidade">Privacidade</a>
          <a href="https://monitoria.cam/termos">Termos</a>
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
            BigCorps
          </a>
          . Todos os direitos reservados.
        </span>
        <span>
          {vipConfig.productName} · inteligência para operações em escala.
        </span>
      </div>
    </footer>
  );
}

export { VipMedia };
