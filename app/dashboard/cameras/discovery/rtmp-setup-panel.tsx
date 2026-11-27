"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createRtmpKey, deriveRtmpSession, openRtmpPreview } from "@/agent/src/v107/rtmp-capability";
import { confirmRtmpSetup, getRtmpSetup, listRtmpAgents, listRtmpSetups, revokeRtmpSetup, startRtmpSetup } from "./rtmp-actions";
import styles from "./discovery.module.css";

type Session = { id: string; privateKey: CryptoKey; agent: string };
type Connections = Awaited<ReturnType<typeof listRtmpSetups>>;
const reasons: Record<string, string> = {
  private_network: "Conecte o computador e a câmera à mesma rede privada. Se estiver usando uma VPN, confira se ela permite acesso à rede local.",
  firewall: "O Windows bloqueou a permissão de rede. Confira as configurações do firewall ou fale com o administrador do computador.",
  receiver: "Não conseguimos preparar a recepção. Confira se outro programa já recebe transmissões neste computador.",
  restart: "A rede mudou ou o computador reiniciou. Gere um novo link e atualize a câmera.",
  binding: "O vínculo da câmera mudou. Atualize a página e tente novamente.",
};

export function RtmpSetupPanel({ siteId }: { siteId?: string }) {
  const router = useRouter();
  const [agent, setAgent] = useState("");
  const [agents, setAgents] = useState<Awaited<ReturnType<typeof listRtmpAgents>>>([]);
  const [loadingAgents, setLoadingAgents] = useState(false);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [links, setLinks] = useState<Connections>([]);
  const [url, setUrl] = useState("");
  const [image, setImage] = useState("");
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!opened) return;
    let disposed = false;
    const refreshAgents = async () => {
      setLoadingAgents(true);
      const options = await listRtmpAgents(siteId).catch(() => []);
      if (disposed) return;
      setLoadingAgents(false);
      setAgents(options);
      setAgent((current) => options.some((item) => item.id === current) ? current : (options[0]?.id ?? ""));
    };
    void refreshAgents();
    return () => { disposed = true; };
  }, [opened, siteId]);

  useEffect(() => {
    if (!opened || !agent || session) return;
    let disposed = false;
    const update = async () => {
      const connections = await listRtmpSetups(agent).catch(() => null);
      if (!disposed && connections) setLinks(connections);
    };
    void update();
    const interval = window.setInterval(update, 10_000);
    return () => { disposed = true; window.clearInterval(interval); };
  }, [opened, agent, session]);

  useEffect(() => {
    if (!session) return;
    let stopped = false;
    let timer: number;
    const poll = async () => {
      try {
        const result = await getRtmpSetup(session.agent, session.id);
        if (stopped) return;
        if (result?.state === "connected") {
          setMessage("Câmera conectada. O monitoramento segue as permissões do seu plano ou teste.");
          setSession(null); setUrl(""); setImage(""); router.refresh();
          return;
        }
        if (!result || result.state === "failed") {
          setMessage(reasons[result?.failure] ?? "A configuração expirou. Gere outro link para continuar.");
          setSession(null); setUrl(""); setImage("");
          return;
        }
        if (result.state === "confirm") {
          setMessage("Confirmando o vínculo com a câmera…");
          setUrl(""); setImage("");
        } else if (result.agent_key && result.envelope) {
          const { secret, previewKey } = await deriveRtmpSession(session.privateKey, result.agent_key, session.id);
          const preview = await openRtmpPreview(previewKey, result.envelope);
          if (stopped) return;
          setUrl(`rtmp://${preview.address}:${preview.port}/live/${secret}`);
          setImage(preview.image ?? "");
          setMessage(preview.image ? "Imagem recebida com sucesso" : "Aguardando transmissão da câmera…");
        }
      } catch {
        if (!stopped) setMessage("A conexão com o painel demorou. Vamos tentar novamente.");
      }
      if (!stopped) timer = window.setTimeout(poll, 3_000);
    };
    void poll();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [router, session]);

  async function start(replace?: string) {
    setBusy(true); setUrl(""); setImage(""); setCopied(false);
    try {
      const key = await createRtmpKey();
      const id = await startRtmpSetup(agent, key.publicKey, replace);
      if (!id) {
        setMessage("Confira se o computador está conectado à MonitorIA 1.0.8 ou 1.0.9 e se outra configuração já está em andamento.");
        return;
      }
      setSession({ ...key, id, agent });
      setMessage("Preparando a recepção neste computador…");
    } catch {
      setMessage("Não conseguimos gerar o link. Confira a conexão com a MonitorIA e tente novamente.");
    } finally { setBusy(false); }
  }

  return (
    <details className={styles.help} onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>Conectar sem senha</summary>
      <p>Use a transmissão personalizada da câmera. O computador e a câmera precisam estar na mesma rede privada.</p>
      {agents.length > 1 ? (
        <label className={styles.field}>
          <span>Local / computador</span>
          <select value={agent} disabled={Boolean(session) || busy} onChange={(event) => { setAgent(event.currentTarget.value); setLinks([]); }}>
            {agents.map((entry) => <option value={entry.id} key={entry.id}>{entry.siteName} — {entry.name}</option>)}
          </select>
        </label>
      ) : null}
      {opened && !loadingAgents && !agent ? <p>Atualize o programa deste computador para a versão 1.0.8 ou 1.0.9 e confirme que ele está conectado.</p> : null}
      {!session ? <button type="button" className={styles.secondary} disabled={busy || !agent} onClick={() => void start()}>Gerar link de conexão</button> : null}
      <p role="status">{message}</p>
      {url ? (
        <>
          <label className={styles.field}>
            <span>Link de conexão da câmera</span>
            <input type="text" value={url} readOnly autoComplete="off" spellCheck={false} onFocus={(event) => event.currentTarget.select()} />
          </label>
          <button type="button" className={styles.secondary} onClick={() => {
            void navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => setMessage("Selecione o link e copie pelo menu do navegador."));
          }}>{copied ? "Link copiado" : "Copiar link"}</button>
          <p>Guarde este link como uma senha. A transmissão usa a rede local sem criptografia.</p>
          <p><strong>Intelbras Mibo</strong></p>
          <ol>
            <li>Abra o Mibo Smart e selecione a câmera.</li>
            <li>Abra a configuração RTMP e escolha a opção personalizada.</li>
            <li>Cole o link no campo de URL e salve.</li>
          </ol>
          <p>Trocar o endereço salvo pode interromper a transmissão para outro serviço.</p>
        </>
      ) : null}
      {image && session ? (
        <div>
          {/* A single transient, decrypted frame from the local Agent. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img width={320} alt="Imagem recebida da câmera" src={`data:image/jpeg;base64,${image}`} />
          <button type="button" className={styles.primary} disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              if (await confirmRtmpSetup(session.agent, session.id)) {
                setImage(""); setUrl(""); setMessage("Confirmando o vínculo com a câmera…");
              }
            } catch { setMessage("Não conseguimos confirmar agora. Tente novamente."); }
            finally { setBusy(false); }
          }}>Usar esta câmera</button>
        </div>
      ) : null}
      {session ? <button type="button" className={styles.secondary} disabled={busy} onClick={async () => {
        if (await revokeRtmpSetup(session.agent, session.id, true).catch(() => false)) {
          setSession(null); setUrl(""); setImage(""); setMessage("Configuração cancelada.");
        }
      }}>Cancelar configuração</button> : null}
      {!session && links.length > 0 ? (
        <ul>
          {links.map((link) => (
            <li key={link.id}>
              <strong>{link.name}</strong>{" "}
              {link.networkChanged ? <p>O endereço na rede mudou. Gere um novo link e atualize a câmera.</p> : null}
              {link.state === "revoke" ? <span>Aguardando revogação no computador.</span> : (
                <>
                  <button type="button" className={styles.secondary} disabled={busy} onClick={() => void start(link.id)}>Gerar novo link</button>{" "}
                  {link.state === "connected" ? <button type="button" className={styles.secondary} onClick={async () => {
                    if (await revokeRtmpSetup(agent, link.id).catch(() => false)) {
                      setLinks(await listRtmpSetups(agent).catch(() => []));
                    }
                  }}>Revogar link</button> : null}
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </details>
  );
}
