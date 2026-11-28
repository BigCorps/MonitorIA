import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { protectMoney, protectPlans, requireProtectCommercialPreview } from "./commercial";
import styles from "./protect.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "MonitorIA Protect | Avisos para maquininhas na rede da loja",
  description: "Receba avisos quando uma maquininha compatível deixar de responder na rede local ou voltar a ser detectada. Planos por estabelecimento, independentes de câmeras.",
  robots: { index: false, follow: false },
};

export default function ProtectLanding() {
  requireProtectCommercialPreview();
  return (
    <main className={styles.shell}>
      <header className={styles.brand}><Image src="/logo.png" alt="" width={36} height={36} /> MonitorIA Protect</header>
      <section className={styles.hero}>
        <h1>Sua maquininha saiu da rede? Você fica sabendo.</h1>
        <p>A MonitorIA avisa quando uma maquininha compatível deixa de responder na rede da loja e quando volta a ser detectada.</p>
        <Link className={styles.primary} href="/protect/start">Experimentar gratuitamente</Link>
      </section>
      <section className={styles.section}>
        <h2>Como funciona</h2>
        <div className={styles.grid}>
          <article className={styles.card}><h3>Use a rede da loja</h3><p>O monitoramento precisa de um computador Windows ligado e conectado à mesma rede local. Algumas redes restringem a comunicação entre aparelhos.</p></article>
          <article className={styles.card}><h3>Acompanhe mais equipamentos</h3><p>Além de maquininhas, o Protect pode acompanhar PDVs, impressoras, computadores e celulares que respondem às verificações de presença.</p></article>
          <article className={styles.card}><h3>Entenda o aviso</h3><p>Uma ausência indica perda de detecção na rede autorizada. O aviso orienta a conferência do aparelho no estabelecimento.</p></article>
        </div>
      </section>
      <section className={styles.section}>
        <h2>Planos por estabelecimento</h2>
        <p>Assinatura independente de câmeras. A capacidade da instalação define quantos equipamentos podem ser monitorados.</p>
        <div className={styles.grid}>
          {Object.entries(protectPlans).map(([key, plan]) => (
            <article className={styles.card} key={key}><h3>{plan.title}</h3><p><strong>{protectMoney(plan.cents)}</strong> {plan.unit}</p></article>
          ))}
        </div>
      </section>
    </main>
  );
}
