import { TutorialVideo } from "@/src/components/tutorial/tutorial-video";
import Link from "next/link";
import { FunctioningGuarantee } from "@/src/components/commerce/functioning-guarantee";
import { ClarityScript } from "@/src/components/analytics/clarity";
import { MonitoriaStructuredData } from "@/src/components/seo/monitoria-structured-data";
import { Hero, LandingFooter, LandingHeader } from "@/src/components/landing/hero";
import { HowItWorks, Problem, Sectors, Understands } from "@/src/components/landing/story";
import { SalesProof } from "@/src/components/landing/sales-proof";
import { SearchDemonstration } from "@/src/components/landing/search-demonstration";
import { StandardAdvantages } from "@/src/components/landing/advantages";
import { Assistant, Closing, Faq, Plans, Trial } from "@/src/components/landing/commerce";
import { appConfig } from "@/src/lib/app-config";
import { createPageMetadata } from "@/src/lib/seo";
import styles from "@/src/components/landing/landing.module.css";
import { protectCommercialEnabled, protectGeneralEnabled } from "@/src/protect/release";
import protectStyles from "./protect/protect-landing.module.css";

export const metadata = createPageMetadata({
  title: `${appConfig.name} — Pesquise o que aconteceu nas suas câmeras`,
  description: "Pesquise acontecimentos com IA nas câmeras compatíveis que você já utiliza. Teste grátis por 24 horas ou 60 minutos com até 6 câmeras, sem cartão.",
  path: "/",
  keywords: [
    "inteligência artificial para câmeras",
    "câmera de segurança com IA",
    "pesquisa em gravações de câmeras",
    "análise de vídeo para comércio",
    "memória visual pesquisável",
  ],
});

/*
 * Gate Comercial 2026-10:
 * hero -> dor -> prova com os números do visitante -> setores -> produto.
 * A mudança é exclusivamente de narrativa comercial. Trial, planos,
 * autenticação, câmera, Agent e backend permanecem com os mesmos contratos.
 */
export default function HomePage() {
  return (
    <main className={styles.page}>
      <MonitoriaStructuredData />
      <ClarityScript />

      <div className={styles.rail} aria-hidden="true">
        <span className={styles.railFill} />
      </div>

      <LandingHeader />
      <Hero />
      <section className={`${styles.section} ${styles.sectionDeep}`}>
        <div className={styles.container}><TutorialVideo product="standard" /></div>
      </section>
      <StandardAdvantages />
      <SearchDemonstration experience="standard" />
      {protectCommercialEnabled() && (process.env.VERCEL_ENV !== "production" || protectGeneralEnabled()) && (
        <section className={`${styles.section} ${protectStyles.promoSection}`} aria-labelledby="protect-promo-title">
          <div className={`${styles.container} ${protectStyles.promoContainer}`}>
          <div className={protectStyles.promoCard}>
            <h2 id="protect-promo-title" className={styles.h2}>MonitorIA Protect</h2>
            <p className={styles.lede}>Receba avisos quando uma maquininha compatível sair da rede da loja e quando voltar. A proteção por estabelecimento também funciona com outros dispositivos compatíveis e pode ser contratada independentemente das câmeras.</p>
            <div className={`${styles.centeredActions} ${styles.spacedActions} ${protectStyles.promoActions}`}>
              <Link className={`${styles.btn} ${styles.btnPrimary}`} href="/protect">Conhecer o Protect</Link>
            </div>
          </div>
          </div>
        </section>
      )}
      <Problem />
      <SalesProof experience="standard" />
      <Sectors />
      <HowItWorks />
      <Understands />
      <Assistant />
      <Plans />
      <FunctioningGuarantee />
      <Trial />
      <Faq />
      <Closing />
      <LandingFooter />
    </main>
  );
}
