import Link from "next/link";
import { appConfig } from "@/src/lib/app-config";
import styles from "../monitoria-mcp.module.css";

export const metadata = { title: "Suporte · MonitorIA MCP" };

export default function Page() {
  return (
    <main style={{ minHeight: "100vh", padding: "48px 20px", background: "#f7f9fb" }}>
      <article className={styles.support} style={{ maxWidth: 760, margin: "0 auto", padding: 30, border: "1px solid #dfe6ee", borderRadius: 16, background: "#fff", color: "#31475e", lineHeight: 1.75 }}>
        <Link href="/integrations/monitoria-mcp">← MonitorIA MCP</Link>
        <h1>Suporte à integração da MonitorIA</h1>
        <p>Precisa de ajuda para conectar sua conta da MonitorIA ao ChatGPT, Claude ou outro aplicativo de inteligência artificial? Utilize nossos canais oficiais de atendimento.</p>

        <section aria-labelledby="contact">
          <h2 id="contact">Canais de atendimento</h2>
          <ul>
            <li><strong>E-mail institucional:</strong>{" "}
              <a href={`mailto:${appConfig.legal.legalEmail}`}>{appConfig.legal.legalEmail}</a>
            </li>
            <li><strong>WhatsApp oficial:</strong>{" "}
              <a href={appConfig.whatsappUrl}>Conversar pelo WhatsApp</a>
            </li>
            <li><strong>Privacidade e proteção de dados:</strong>{" "}
              <a href={`mailto:${appConfig.legal.privacyEmail}`}>{appConfig.legal.privacyEmail}</a>
            </li>
            <li><strong>Questões de segurança:</strong>{" "}
              <a href={`mailto:${appConfig.legal.securityEmail}`}>{appConfig.legal.securityEmail}</a>
            </li>
          </ul>
        </section>

        <section aria-labelledby="help">
          <h2 id="help">Como podemos ajudar</h2>
          <p>Informe o aplicativo de IA, o horário aproximado, a ferramenta utilizada e a mensagem de erro apresentada.</p>
          <p><strong>Não envie senhas, tokens de autenticação, credenciais de câmeras ou links temporários de evidências.</strong></p>
          <p>Endereço da integração MCP: <code>{appConfig.url}/mcp</code></p>
        </section>

        <section aria-labelledby="revoke">
          <h2 id="revoke">Revogar uma conexão</h2>
          <p>Na MonitorIA, acesse <Link href="/dashboard/profile/mcp-connections">Perfil e empresa → Conexões MCP</Link>, localize o aplicativo e revogue o acesso. Isso interrompe novas consultas pela conexão revogada. Você também pode desconectar a integração no aplicativo de IA utilizado.</p>
        </section>

        <nav aria-label="Documentação e políticas">
          <Link href="/integrations/monitoria-mcp">Documentação da integração</Link>
          <Link href="/integrations/monitoria-mcp/privacy">Política de Privacidade</Link>
          <Link href="/integrations/monitoria-mcp/terms">Termos de Uso</Link>
        </nav>
      </article>
    </main>
  );
}
