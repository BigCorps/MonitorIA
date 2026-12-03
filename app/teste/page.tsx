import type {Metadata} from "next";
import Link from "next/link";
import {QualificationQuiz} from "../compatibilidade/qualification-quiz";
import {SearchDemonstration} from "@/src/components/landing/search-demonstration";
import {landingPlans,commercialQuoteCta} from "@/src/lib/landing-content";
import {appConfig} from "@/src/lib/app-config";
import landing from "@/src/components/landing/landing.module.css";
import styles from "../compatibilidade/compatibility.module.css";

export const metadata:Metadata={
 title:"Veja se suas câmeras são compatíveis | MonitorIA",
 description:"Descubra em poucos passos como aproveitar suas câmeras com a MonitorIA. Checagem preliminar gratuita e orientações para instalar.",
 robots:{index:false,follow:false},alternates:{canonical:"https://monitoria.cam/teste"},
};

export default function CompatibilityPage(){
 return (
  <main className={[landing.page,styles.page].join(" ")}>
   <header className={[styles.container,styles.top].join(" ")}>
    <Link className={styles.brand} href="/">Monitor<span>IA</span>.cam</Link>
    <Link className={styles.topLink} href="/">Conhecer a MonitorIA →</Link>
   </header>
   <section className={styles.hero}>
    <div className={[styles.container,styles.heroGrid].join(" ")}>
     <div className={styles.heroCopy}>
      <span className={styles.eyebrow}>MAIS INTELIGÊNCIA PARA SUAS CÂMERAS</span>
      <h1>A câmera grava tudo. <em>Agora você pergunta o que aconteceu.</em></h1>
      <p>Suas câmeras podem ajudar a encontrar acontecimentos, horários e evidências. Descubra como começar com a MonitorIA sem trocar o sistema inteiro.</p>
      <ul className={styles.bullets}>
       <li>Aproveite muitas câmeras e DVRs que você já possui</li>
       <li>Consulta de acontecimentos com IA e avisos inteligentes</li>
       <li>Teste sem cartão, com apoio na instalação quando necessário</li>
      </ul>
      <p className={styles.heroSmall}>Uma checagem preliminar, sem promessa de compatibilidade universal. Câmeras que dependem apenas da nuvem da marca podem exigir outra solução.</p>
     </div>
     <QualificationQuiz/>
    </div>
   </section>
   <SearchDemonstration experience="standard"/>
   <section className={styles.section} aria-labelledby="requisitos">
    <div className={styles.container}>
     <span className={styles.eyebrow}>INSTALAÇÃO</span>
     <h2 id="requisitos">O que precisa para funcionar?</h2>
     <p className={styles.sectionIntro}>A maioria das instalações começa com câmeras já existentes e um computador Windows ou Linux no local. A confirmação depende dos modelos e de uma fonte de vídeo compatível.</p>
     <div className={styles.smallGrid}>
      <div className={styles.checkCard}><h3>Normalmente dá para avaliar</h3><ul><li>DVR e NVR com acesso local ao vídeo</li><li>Câmeras Wi-Fi que oferecem transmissão de vídeo compatível</li><li>Um computador ou servidor Windows ou Linux ligado no local</li></ul></div>
      <div className={styles.checkCard}><h3>Precisam de atenção</h3><ul><li>Ring, Nest, Blink e Arlo e outros sistemas somente na nuvem</li><li>Locais sem computador ou com modelo desconhecido</li><li>Vídeo anterior à ativação não entra na Pesquisa IA</li></ul><p>Em caso de dúvida, podemos avaliar o equipamento com você.</p></div>
     </div>
    </div>
   </section>
   <section className={[styles.section,styles.alt].join(" ")} aria-labelledby="precos">
    <div className={styles.container}>
     <span className={styles.eyebrow}>PLANOS SOB CONSULTA</span>
     <h2 id="precos">Você paga por câmera ativa.</h2>
     <p className={styles.sectionIntro}>Escolha o nível de detalhe conforme cada ambiente. Consulte as condições para a quantidade de câmeras do seu negócio. Pagamento por Pix ou cartão, sem cobrança automática no cartão.</p>
     <div className={styles.columns}>
      {landingPlans.map(plan=><div className={styles.miniCard} key={plan.code}>
       <strong>{plan.name}</strong><span>{plan.summary}</span>
      </div>)}
     </div>
     <p className={styles.sectionIntro}><Link href="/#planos">Conhecer os planos</Link>.</p>
     <a className={`${landing.btn} ${landing.btnPrimary}`} href={commercialQuoteCta.href} target="_blank" rel="noopener noreferrer">{commercialQuoteCta.label}</a>
    </div>
   </section>
   <section className={styles.section} aria-labelledby="privacidade">
    <div className={styles.container}>
     <span className={styles.eyebrow}>TRANSPARÊNCIA E PRIVACIDADE</span>
     <h2 id="privacidade">Sua gravação contínua permanece no local.</h2>
     <p className={styles.sectionIntro}>A MonitorIA usa imagens selecionadas e dados de acontecimentos para análise. Não identifica pessoas por reconhecimento facial, não faz leitura de placas e não recupera acontecimentos anteriores à ativação. A IA pode errar: confira as evidências antes de decisões importantes.</p>
     <div className={styles.smallGrid}>
      <div className={styles.checkCard}><h3>Você controla os acessos</h3><p>O responsável pela operação define usuários e permissões e deve sinalizar a área monitorada, conforme a legislação aplicável.</p></div>
      <div className={styles.checkCard}><h3>Documentação disponível</h3><p>Consulte nossa <Link href="/seguranca-e-privacidade">Segurança e privacidade</Link>, <Link href="/privacidade">Política de Privacidade</Link> e o <Link href="/dpa">DPA</Link> (sujeito à aceitação contratual).</p></div>
     </div>
    </div>
   </section>
   <footer className={styles.footer}><div className={styles.container}>© 2026 {appConfig.company} · <Link href="/">Página inicial</Link> · <Link href="/contato">Contato</Link></div></footer>
   <a className={styles.floating} href={appConfig.whatsappUrl} target="_blank" rel="noopener noreferrer" aria-label="Falar sobre a compatibilidade no WhatsApp">WhatsApp ↗</a>
  </main>
 );
}
