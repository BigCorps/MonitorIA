import Link from "next/link";
import styles from "./monitoria-mcp.module.css";

export const metadata = {
  title: "MonitorIA para aplicativos de IA",
  description:
    "Conecte seus dados da MonitorIA ao ChatGPT, Claude e clientes compatíveis com MCP.",
};

const tools = [
  "Locais e câmeras",
  "Eventos e evidências",
  "Sessões operacionais",
  "Estados visuais",
  "Abertura e fechamento",
  "Continuidade de pessoas e veículos",
  "Resumos e comparações",
  "Rotinas, desvios, processos, saúde e alertas",
];

export default function MonitoriaMcpPage() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="" width={34} height={34} />
          <strong>MonitorIA.cam</strong>
        </div>
        <Link href="/login">Entrar</Link>
      </header>

      <section className={styles.hero}>
        <span>INTEGRAÇÃO OFICIAL · MCP</span>
        <h1>Converse com suas câmeras no seu aplicativo de IA favorito.</h1>
        <p>
          A integração da MonitorIA permite consultar eventos, estados e operações
          no ChatGPT, Claude e outros clientes compatíveis com Model Context
          Protocol (MCP), usando login e autorização por organização.
        </p>
        <a className={styles.claudeConnect} href="https://claude.ai/directory/monitoria"
          target="_blank" rel="noreferrer">
          Conectar ao Claude
        </a>
        <p>
          Abra a MonitorIA no diretório oficial do Claude, escolha Conectar ou
          Instalar, entre na sua conta da MonitorIA e autorize as empresas que
          deseja consultar. Não é necessário copiar a URL.
        </p>
        <code>https://monitoria.cam/mcp</code>
      </section>

      <section className={styles.grid}>
        <article>
          <h2>Somente leitura</h2>
          <p>
            O conjunto público v1 não apaga eventos, não altera configurações
            e não controla câmeras.
          </p>
        </article>
        <article>
          <h2>Autorização por empresa</h2>
          <p>
            O usuário escolhe exatamente quais organizações poderão ser
            consultadas pelo aplicativo conectado.
          </p>
        </article>
        <article>
          <h2>Evidência sob demanda</h2>
          <p>
            Imagens só são retornadas quando solicitadas e usam links assinados
            de curta duração.
          </p>
        </article>
      </section>

      <section className={styles.peoplePrivacy} aria-labelledby="people-privacy">
        <h2 id="people-privacy">Pessoas nas imagens e privacidade</h2>
        <p>
          As câmeras podem registrar funcionários, clientes, prestadores de serviço
          e visitantes, inclusive pessoas que não possuem conta na MonitorIA.
          A organização responsável pelas câmeras define as finalidades e bases
          legais do monitoramento, deve fornecer avisos adequados, informar as
          pessoas envolvidas e obter consentimento quando exigido.
        </p>
        <p>
          A MonitorIA disponibiliza um <Link href="/aviso-de-monitoramento">modelo de
          aviso de monitoramento</Link> e, nos recursos de apoio disponíveis à
          organização, modelos de sinalização e comunicado à equipe. A MonitorIA
          não verifica automaticamente se esses materiais foram afixados ou
          entregues, nem se cada pessoa consentiu com o monitoramento.
        </p>
        <p>
          A integração não realiza reconhecimento facial nem identificação civil.
          Correspondências visuais de pessoas e veículos são probabilísticas e
          podem apresentar erros. A integração não deve ser usada para vigilância
          clandestina, perseguição ou localização e rastreamento individual não
          autorizados. Resultados da IA não devem fundamentar automaticamente
          decisões disciplinares ou outras decisões relevantes sobre pessoas.
        </p>
        <p>
          Ao consultar a MonitorIA no ChatGPT (OpenAI), no Claude (Anthropic) ou
          em outro aplicativo compatível, os resultados autorizados de cada
          consulta são enviados à plataforma escolhida. Os avisos de monitoramento
          não substituem o consentimento quando exigido pela legislação ou pelos
          requisitos do aplicativo conectado.
        </p>
        <div className={styles.policyLinks}>
          <Link href="/integrations/monitoria-mcp/privacy">Política de Privacidade</Link>
          <Link href="/integrations/monitoria-mcp/terms">Termos de Uso</Link>
        </div>
      </section>

      <section className={styles.capabilities}>
        <div>
          <span>CAPACIDADES</span>
          <h2>Uma superfície estável para toda a evolução da MonitorIA</h2>
          <p>
            Novas fases enriquecem as mesmas ferramentas, preservando os
            contratos públicos usados pelos aplicativos aprovados.
          </p>
        </div>
        <ul>
          {tools.map((tool) => (
            <li key={tool}>{tool}</li>
          ))}
        </ul>
      </section>

      <footer className={styles.footer}>
        <Link href="/integrations/monitoria-mcp/privacy">Privacidade</Link>
        <Link href="/integrations/monitoria-mcp/terms">Termos</Link>
        <Link href="/integrations/monitoria-mcp/support">Suporte</Link>
      </footer>
    </main>
  );
}
