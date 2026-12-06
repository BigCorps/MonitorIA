import { ProtectStartLink } from "@/src/components/analytics/protect-attribution";
import { ClarityScript } from "@/src/components/analytics/clarity";
import { TutorialVideo } from "@/src/components/tutorial/tutorial-video";
import type { Metadata } from "next";
import Link from "next/link";
import { protectMoney, protectPlans, requireProtectCommercial } from "./commercial";
import { LandingFooter } from "@/src/components/landing/hero";
import landing from "@/src/components/landing/landing.module.css";
import styles from "./protect-landing.module.css";
import { ProtectRadar } from "./ProtectRadar";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "MonitorIA Protect | Avisos para maquininhas e aparelhos",
  description: "Saiba quando uma maquininha ou outro aparelho compatível deixa de ser detectado na rede da loja. Proteção por estabelecimento, sem precisar de câmeras.",
  robots: { index: false, follow: false },
};

const steps = [
  ["01", "Instale no computador da loja", "Use um computador Windows ligado, com a sessão iniciada e conectado à mesma rede dos aparelhos. O aplicativo funciona em segundo plano."],
  ["02", "Identifique seus aparelhos", "Vincule sua conta, identifique cada aparelho compatível e dê um nome a ele. Você acompanha tudo na Central Protect."],
  ["03", "Receba avisos de ausência e retorno", "Quando um aparelho deixa de responder à rede ou volta a ser detectado, a MonitorIA registra o acontecimento e pode enviar um aviso nos canais configurados."],
] as const;
const faq = [
  ["Preciso ter câmeras?", "Não. Você pode contratar apenas o Protect, sem câmera e sem assinatura Standard ou VIP."],
  ["Quais aparelhos posso proteger?", "Maquininhas, PDVs, impressoras, computadores, tablets e celulares compatíveis que respondam às verificações na rede local. A compatibilidade e a capacidade dependem da instalação e das configurações da rede."],
  ["Preciso deixar a janela do programa aberta?", "Não. O aplicativo pode ser fechado pelo X. Mantenha o computador Windows ligado, conectado à rede, com a sessão iniciada e sem suspensão. Após reiniciar, o monitoramento retoma depois do login."],
  ["O Protect rastreia um aparelho fora da loja?", "Não. O Protect verifica a presença na rede local autorizada; não usa GPS nem comprova um furto. Um aviso de ausência orienta a conferir o equipamento e a conexão."],
  ["E se cair a internet ou a rede da loja?", "O Protect distingue interrupções gerais de comunicação de ausências individuais quando consegue identificar a situação. Uma falha de comunicação não significa que todos os aparelhos foram retirados; consulte a saúde da instalação no painel. Os avisos dependem de comunicação disponível."],
  ["Posso receber avisos em mais de um dispositivo?", "Sim. As notificações Push são ilimitadas nos dispositivos compatíveis e autorizados, sem consumir créditos. Entre na mesma conta pelo aplicativo ou site e ative as notificações em cada dispositivo. No iPhone ou iPad, adicione o site à tela inicial e abra por lá."],
  ["Como posso experimentar?", "Crie sua conta, cadastre o estabelecimento, instale o aplicativo, identifique os aparelhos e configure os avisos antes de contratar. O monitoramento contínuo começa após a confirmação do pagamento via Pix."],
] as const;

function StartLink({ label = "Experimentar gratuitamente" }: { label?: string }) {
  return <ProtectStartLink className={landing.btn+" "+landing.btnPrimary} label={label}/>;
}

export default function ProtectLanding() {
  requireProtectCommercial();
  return (
    <main className={landing.page}>
      <ClarityScript />
      <div className={landing.rail} aria-hidden="true"><span className={landing.railFill}/></div>
      <header className={landing.header+" "+landing.container+" "+styles.protectHeader}>
        <Link href="/protect" className={landing.brand} aria-label="MonitorIA Protect — página inicial"><img src="/favicon.svg" alt="" width={27} height={27}/><span>Monitor<em>IA</em> Protect</span></Link>
        <nav className={landing.nav} aria-label="Navegação Protect"><Link href="#como-funciona">Como funciona</Link><Link href="#avisos">Avisos</Link><Link href="#planos">Planos</Link><Link href="#duvidas">Dúvidas</Link></nav>
        <Link className={landing.btn+" "+landing.btnPrimary} href="/login?next=%2Fprotect%2Fstart">Entrar</Link>
      </header>
      <section className={landing.container+" "+landing.hero+" "+styles.protectHero}>
        <div className={landing.heroGrid}>
          <div className={landing.heroCopy}>
            <p className={landing.eyebrow}><span className={landing.eyebrowTime}>PROTECT</span><span>Proteção inteligente para seu negócio</span></p>
            <h1 className={landing.h1}>Sua maquininha saiu da rede? <span className={landing.accent}>Você fica sabendo.</span></h1>
            <p className={landing.lede}>A MonitorIA acompanha a presença de maquininhas e outros aparelhos compatíveis na rede da sua loja. Receba avisos de ausência e retorno, sem depender de câmeras.</p>
            <div className={landing.actions}><StartLink/><Link className={landing.btn+" "+landing.btnGhost} href="#como-funciona">Ver como funciona</Link></div>
            <div className={landing.proof}>
              <div className={landing.proofItem}><strong>Sem câmeras</strong><span>Contratação independente.</span></div>
              <div className={landing.proofItem}><strong>Push ilimitado</strong><span>Em todos os dispositivos autorizados.</span></div>
              <div className={landing.proofItem}><strong>Por estabelecimento</strong><span>Proteja os aparelhos compatíveis do local.</span></div>
            </div>
          </div>
          <ProtectRadar/>
        </div>
      </section>
      <section className={`${landing.section} ${landing.sectionDeep}`}>
        <div className={landing.container}><TutorialVideo product="protect" /></div>
      </section>
      <section id="como-funciona" className={landing.section}>
        <div className={landing.container}>
          <div className={landing.sectionHead}><p className={landing.eyebrow}>SIMPLES DE CONFIGURAR</p><h2 className={landing.h2}>A rede da sua loja também ajuda a proteger seus aparelhos.</h2><p className={landing.lede}>Três passos para identificar seus equipamentos e acompanhar a presença deles de forma automática.</p></div>
          <div className={landing.problemGrid}>{steps.map(([n,title,body])=><article key={n} className={landing.problemCard}><span className={styles.stepNumber}>{n}</span><h3 className={landing.h3}>{title}</h3><p>{body}</p></article>)}</div>
        </div>
      </section>
      <section id="avisos" className={landing.section+" "+landing.sectionDeep}>
        <div className={landing.container+" "+styles.alertGrid}>
          <div>
            <p className={landing.eyebrow}>INFORMAÇÃO QUANDO VOCÊ PRECISA</p>
            <h2 className={landing.h2}>Não espere perceber que uma maquininha está faltando.</h2>
            <p className={landing.lede}>Configure os canais de aviso, acompanhe a saúde das conexões e consulte os acontecimentos na Central Protect.</p>
            <div className={styles.channelList}>{["Push ilimitado","WhatsApp","SMS"].map(channel=><span key={channel}>{channel}</span>)}</div>
            <p className={styles.smallNote}>Receba notificações Push ilimitadas no celular, tablet ou computador, sem consumir créditos. Instale o aplicativo da MonitorIA ou acesse o site em um dispositivo compatível, entre na sua conta e autorize as notificações em cada dispositivo.</p>
            <p className={styles.smallNote}>Os canais precisam estar configurados. Uma ausência indica perda de detecção na rede, não uma confirmação de furto.</p>
          </div>
          <div className={styles.alertPreview}>
            <p className={styles.eyebrow}>EXEMPLO ILUSTRATIVO DE AVISO</p>
            <div className={styles.notification}><strong>MonitorIA Protect</strong><span>Acontecimento: a maquininha Caixa 1 deixou de ser detectada na rede. Verifique se o equipamento permanece no local.</span><small>Consulte o histórico no nosso aplicativo.</small></div>
            <div className={styles.notification}><strong>Comunicação restabelecida</strong><span>A maquininha Caixa 1 voltou a ser detectada na rede.</span></div>
          </div>
        </div>
      </section>
      <section className={landing.section}>
        <div className={landing.container}>
          <div className={landing.sectionHead}><p className={landing.eyebrow}>MAIS DO QUE MAQUININHAS</p><h2 className={landing.h2}>Acompanhe os aparelhos importantes para sua operação.</h2><p className={landing.lede}>Uma solução para lojas, mercados, restaurantes e outros estabelecimentos com aparelhos compatíveis na mesma rede.</p></div>
          <div className={styles.equipmentGrid}>{["Maquininhas","PDVs e totens","Impressoras","Computadores","Tablets e celulares"].map(name=><div key={name} className={styles.equipment}><span aria-hidden="true" className={styles.equipmentDot}/>{name}</div>)}</div>
          <p className={styles.smallNote}>A disponibilidade depende de cada equipamento e das permissões de comunicação da rede local.</p>
        </div>
      </section>
      <section id="planos" className={landing.section+" "+landing.sectionDeep}>
        <div className={landing.container}>
          <div className={landing.sectionHead}><p className={landing.eyebrow}>PLANOS TRANSPARENTES</p><h2 className={landing.h2}>Uma assinatura por estabelecimento.</h2><p className={landing.lede}>Sem contratar câmeras. Escolha o período de proteção que faz sentido para sua loja.</p></div>
          <div className={styles.planGrid}>{Object.entries(protectPlans).map(([key, plan])=><article className={styles.planCard} key={key}><h3 className={landing.h3}>{plan.title}</h3><p className={styles.price}><strong>{protectMoney(plan.cents)}</strong> {plan.unit}</p><ul><li>Monitoramento contínuo dos aparelhos compatíveis</li><li>Avisos Push ilimitados em todos os dispositivos autorizados</li><li>90 créditos mensais compartilhados entre SMS e WhatsApp</li><li>Histórico de acontecimentos na Central Protect</li></ul><StartLink label="Começar a configuração"/></article>)}</div>
          <p className={styles.smallNote}>A franquia é renovada no início de cada mês com a assinatura ativa. A capacidade depende da instalação. Pagamento via Pix.</p>
        </div>
      </section>
      <section id="duvidas" className={landing.section}>
        <div className={landing.container}><div className={landing.sectionHead}><p className={landing.eyebrow}>TIRE SUAS DÚVIDAS</p><h2 className={landing.h2}>Perguntas frequentes</h2></div><div className={styles.faq}>{faq.map(([q,a])=><details key={q}><summary>{q}</summary><p>{a}</p></details>)}</div></div>
      </section>
      <section className={landing.section+" "+landing.sectionDeep}>
        <div className={landing.container+" "+styles.closing}><p className={landing.eyebrow}>MONITORIA PROTECT</p><h2 className={landing.h2}>Mais tranquilidade para cuidar do seu negócio.</h2><p className={landing.lede}>Configure seus aparelhos antes de contratar e conheça a proteção da MonitorIA.</p><StartLink/><p className={styles.smallNote}>Precisa de ajuda? Use o balão de suporte.</p></div>
      </section>
      <LandingFooter/>
    </main>
  );
}
