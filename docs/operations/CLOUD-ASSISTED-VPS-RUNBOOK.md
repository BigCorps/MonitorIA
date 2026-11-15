# VM cloud assistida — instalação preparada e homologação pendente

Alvo exclusivo: DataVirtua Surge, **vm-monitoria-cloud-01.vps.datavirtua.com.br**, IPv4 **45.231.133.85**, Ubuntu 22.04 x64, 8 vCPU / 12 GB RAM / 80 GB NVMe. Este documento e os scripts **não estabelecem SSH**, não receberam acesso e não executaram comandos nessa VPS. Não executar na VM atual da Dreams Foods/Emerson.

## Arquitetura e limite da comprovação

Reutilizado o padrão documentado em `docs/MEETING-RTMP-INFANCIA-PILOTO.md`, `docs/pilots/MEETING-RTMP-INFANCIA.md`, a unit Linux e o layout de pacote publicado: fonte autorizada → MediaMTX sidecar → RTSP interno → Agent oficial 1.0.5 intacto → backend existente. A implementação efetiva Linux na VM atual não foi inspecionada nesta tarefa; não afirmar cópia ou QA dessa VM.

A diferença deliberada para VPS compartilhada é um namespace, usuário Linux, HOME, diretório de estado/filas e volume ext4 **por installationId** do backend, associado à organização. Não usar machine-id da VPS para identidade de clientes. O UUID persiste no teste, contratação e reboot. O hostname e a versão são comuns; tokens, filas, cofre local e limites são separados. Não executar o instalador singleton do Agent: ele usaria /var/lib/monitoria e substituiria serviço/pareamento comuns.

MediaMTX faz somente pull RTSP/TCP ou RTMP aprovado. RTMP público/push, UDP arbitrário, aplicativo fechado e acesso a redes privadas de terceiros ficam fora do piloto. API, HLS, WebRTC, SRT, MoQ e métricas do MediaMTX são desligados. Não há gravação contínua adicional na nuvem. O Agent gera apenas suas evidências conforme plano, entitlements e política existentes.

O RTSP interno escuta **10.253.0.1:8554, endereço atribuído exclusivamente à interface lo de cada namespace**. Esse alias RFC1918 preserva a validação LAN do Agent atual; o IPC controlado fornece somente esse endereço fixo e sourceId local, sem executar descoberta na rede da VPS. Namespaces distintos podem usar o mesmo alias sem compartilhar o serviço. Nenhum cliente remoto recebe esse endereço. Todos os upstreams continuam restritos a IPs públicos aprovados.

## Arquivos e etapas, sempre por operador autorizado

- `infra/cloud-assisted/bootstrap-host.sh`: verifica hostname/Ubuntu/x64, instala dependências, copia ferramentas locais, limita journald. Recusa firewall pré-existente ativo; o operador deve inspecioná-lo antes de prosseguir. Mascara loaders nftables/UFW inativos para que não apaguem regras cloud no boot.
- `secure-host.sh`: prepara administrador não-root com chave **pública** Ed25519. Só endurece SSH depois de login separado confirmado; valida IP do operador contra sshCidr via SSH_CONNECTION preservado. Desativa senha, root, forwarding e túneis. Não solicita senha root nem chave privada.
- `stage-artifacts.py`: confere hashes fixados, prepara binários em diretório temporário e publica por rename; não compila nem roda install.sh. Layout inesperado falha fechado. Reexecução confere receipt e arquivos existentes, sem substituir binário em uso.
- `cloudctl.py render`: render offline determinístico, sem instalação. `apply`: prepara volumes/unidades, sem iniciar runtime. `activate`: aplica isolamento e inicia somente a instalação indicada. `rollback`: para/desabilita somente o target, sem apagar estado, segredos, filas, câmera ou assinatura.
- `write-source.py`: solicita URL em prompt oculto **na própria VPS**, verifica todos os A/AAAA e aprova somente o IPv4 único do manifesto. Gera config local 0600 root, backup único; nunca põe segredo em argv/env/log. URLs RTMP/RTSP com credenciais ficam só nesse arquivo local, lido via systemd LoadCredential. Nunca copiá-lo para Git, Supabase ou Vercel.
- `runtime-ipc.py`: pair por prompt oculto e cadastro/validação via IPC existente, executado como usuário da instalação dentro do namespace. Não aceita payload arbitrário, senha de câmera, endpoint da internet ou varredura LAN. Devolve apenas status/UUIDs permitidos.

### 1. Acesso e artefatos

O responsável precisa autorizar acesso à nova VPS e cadastrar uma chave pública de operador; usar console do provedor para a preparação inicial, se necessário. Validar fingerprint SSH fora do chat. Nunca enviar senhas root, chaves privadas ou URL credenciada. Os comandos abaixo são roteiro **para execução manual futura**, não ações já executadas.

Transferir scripts e artefatos oficiais por canal autorizado. Confirme hostname pelo console; scripts recusam outro host e não renomeiam a máquina automaticamente. Binários Linux x64 oficiais e imutáveis:

| Artefato                                       | Versão / SHA-256                                                            |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| Agent `monitoria-agent-linux-x64.tar.gz`       | 1.0.5 / `d1ae85835e600c7e19443ff10d6e09d0f9d38281e89e9b978590f984029e57e6`  |
| MediaMTX `mediamtx_v1.21.1_linux_amd64.tar.gz` | 1.21.1 / `653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee` |

Agent: release `BigCorps/MonitorIA` `agent-v1.0.5`, assinatura/manifesto já publicados; acesso do repo privado pode exigir download autenticado fora da VM, sem token no histórico. MediaMTX: checksum conferido nesta execução em https://github.com/bluenviron/mediamtx/releases/download/v1.21.1/checksums.sha256 . Não substituir por latest, recompilar Agent nem promover download público.

```sh
sudo ./bootstrap-host.sh
sudo ./secure-host.sh prepare-key operador /root/operador.pub
sudo python3 ./stage-artifacts.py --agent /root/monitoria-agent-linux-x64.tar.gz --mediamtx /root/mediamtx_v1.21.1_linux_amd64.tar.gz
```

### 2. Manifesto privado e preparo por cliente

Depois de aplicar as migrations em homologação autorizada, registrar o pedido real do lead no local correto, diagnosticar, qualificar protocolo e executar prepare. O resultado fornece **installationId e connectionSiteId novos**; não reaproveitar código de um local com câmeras em produção. Cada lead precisa de organização elegível real, associação owner/admin e UUIDs conferidos. Não inventar IDs nem criar trials adicionais para organização que já usou o benefício.

O manifesto JSON privado tem exatamente:

```text
{
  sshCidr: "IPv4 público do operador/32",
  installations: [{
    installationId: "UUID retornado por prepare",
    organizationId: "UUID da organização conferida",
    networkSlot: inteiro único de 1 a 200,
    storageGiB: inteiro de 2 a 8 (sugerido 4),
    backend: [{host: "hostname HTTPS necessário", addresses: ["IPv4 público aprovado"]}],
    sources: [{sourceId: "UUID local estável para o stream", protocol: "rtsp ou rtmp", address: "IPv4 público autorizado", port: 554 ou 8554 ou 1935}]
  }]
}
```

`sourceId` é a identidade local do path do relay, **não** um cameraId a inventar no banco. O cadastro validado pelo Agent devolverá cameraId real posteriormente. Obter hostnames HTTPS reais das chamadas do fluxo atual (painel/API, Supabase/Storage e redirects aprovados); resolver/conferir IPs públicos fora do runtime, preservar TLS por hostname via /etc/hosts pinado. Não colocar domínio vindo do intake do cliente como backend. Sem wildcard, DNS dentro do namespace ou egress geral. Mudança de IP/CDN exige revisão e repinning, não liberação ampla de 443.

Um namespace permite saída somente aos pares IP/porta aprovados; IPv6 não é habilitado no piloto. IPs privados, metadata cloud, host, bridge e outras instalações são bloqueados. Há regras no host **e** dentro do namespace; um flush do firewall do host não libera destinos privados do tenant. O health detecta perda de tabelas, desliga encaminhamento/para targets afetados. Verificar ruleset e counters antes de atestar isolamento.

Manter o inventário agregado completo. Limite preparado: até 6 instalações, até 40 GiB em volumes e reserva mínima de 20 GiB no host. Para os **três leads**, iniciar com 3 instalações e 4 GiB cada, 1 câmera autorizada por lead. Agent: 1 GiB RAM / 1 CPU; relay: 256 MiB / 0,5 CPU; até 128 processos por serviço. Aferir FPS, bitrate e CPU antes de aumentar. O backend ainda limita uma solicitação/câmera ativa por local original; múltiplas câmeras não são contratadas nem criadas pelo cameraCount do intake.

```sh
sudo python3 ./cloudctl.py render --spec /root/cloud-inventory.json --output /root/cloud-render
# Revisar arquivos renderizados, egress e identidade antes de aplicar.
sudo python3 ./cloudctl.py apply --spec /root/cloud-inventory.json
# Em SEGUNDA sessão autenticada pela chave, confirmar sudo e IP autorizado:
sudo --preserve-env=SSH_CONNECTION ./secure-host.sh harden operador --confirmed-second-key-login
sudo python3 /usr/local/lib/monitoria-cloud/write-source.py --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py activate --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/runtime-ipc.py pair --installation UUID_REAL
sudo python3 /usr/local/lib/monitoria-cloud/runtime-ipc.py discover --installation UUID_REAL
```

Não copiar placeholder UUID_REAL literalmente. Não pôr URL/senha/código de pareamento na linha de comando. A própria ferramenta solicita o código ocultamente. O URL interno vem do manifesto e não contém a credencial da câmera. Nenhum outro discovery do painel pode ser dirigido ao Agent cloud: a migration bloqueia esse caminho, que aceita destinos LAN no produto local.

### 3. Bind, imagens e trial

Conferir os UUIDs reais retornados pelo cadastro e o Agent criado pelo código de prepare. Usar o bind administrativo existente, com os cinco controles atestados de verdade: runtime isolado, egress fechado, segredo local, probe real e reconexão. Se algum não passou, manter em diagnóstico e atender pelo fluxo humano. Bind define identidade estável antes do primeiro trial; guards impedem iniciar os dois motores de teste antes dessa verificação.

Validate exige readiness canônica e primeira evidência ready. As rotas de primeira imagem, profile, acontecimentos e clipes continuam as existentes. No frontend, o adaptador só mostra first_image com captured_at comprovado e ready com sinal recente; um receipt de solicitação não inicia teste.

Agent 1.0.5 e backend precisam confirmar pareamento/autorização e eventual enrollment conforme a distribuição atual. Se isso falhar, diagnosticar com mantenedor da release; **não enfraquecer PoP, enrollment, antifraude ou RLS** para fazer o piloto passar.

O usuário escolhe e confirma o trial existente (24h/1 câmera ou 60m/até6), depois de ready. Não gerar SQL de entitlement ou gratuidade para contornar elegibilidade. Para verificar vídeo, usar o modo/plano que já inclui clipe. Conversão comercial deve usar o fluxo vigente e a mesma câmera; não fazer teste de cobrança/assinatura em produção sem a confirmação correspondente do responsável.

## Continuidade, limites e operação

Os targets são habilitados por instalação e recuperados no boot, com dependências de volume/rede/firewall. Restart automático limitado evita loop de crash. As filas e o cofre ficam no volume persistente, TMPDIR também; /tmp e /var/tmp têm tmpfs de 64 MiB cada. Volume cheio falha de forma contida; health monitora espaço, memória, CPU, tráfego, reinícios e disponibilidade, sem exportar segredos ou abrir endpoint público. snapshots sanitizados ficam em /var/lib/monitoria-cloud-health/latest.json + 3 anteriores, 0600. Agent já rotaciona seus logs; relay stdout/stderr são descartados e journald é limitado. Não apagar evidências pendentes para reduzir uso sem procedimento aprovado.

Adicionar cliente: incluir uma nova instalação aprovada no inventário, render/apply e activate apenas o novo UUID. Instalações inalteradas não precisam parar; unidades/arquivos idênticos não são regravados. Reconfigurar fontes/IPs: parar somente o target alterado, manter UUID/org/slot/volume, re-render/apply, regravar fonte local e reativar. Nenhuma reinstalação da VM ou do Agent é necessária. Apply recusa remoção silenciosa de cliente, troca de identidade ou resize de volume. Contratação não é reconfiguração de infraestrutura: mantém tudo.

Rollback operacional seguro: `cloudctl.py rollback --installation UUID_REAL` para/desabilita somente a instalação. Mantém volume/configuração/identidade, registros e assinatura. Para fonte alterada, restaurar a cópia local relay.previous 0600 somente com target parado e revalidar o manifesto/egress; nunca restaurar regra ampla. Para binários, preservar release 1.0.5 e sua receipt; a ferramenta não sobrescreve versões existentes. Para web, desligar a flag nova mediante autorização, mantendo handoff e caminho local. Não apagar banco/volumes, resetar trial ou cancelar assinatura como rollback técnico.

Imagens de volume e staging são publicadas atomicamente após formatação/verificação. Queda abrupta pode deixar arquivo `.pending-*` ou diretório temporário não referenciado: operador pode removê-lo **somente após conferir que não é volume/unidade existente nem binário ativo**. Imagem final existente inválida falha fechado e exige recuperação manual; nunca formatar dados existentes automaticamente. Antes de mudanças reais, obter snapshot privado do provedor e backup consistente do volume com target parado; backups contêm segredos e não podem ir para o repositório.

## Homologação Dreams Foods e aceite comercial de 16/11

Câmeras adicionais exigem autorização do responsável pela Dreams Foods, identificação da câmera/filial e confirmação de que a origem permite sessão adicional. Não trocar Agent, token, câmera, perfil, local, PDV, integração ou licença já em produção, nem usar a mesma URL em duas capturas desnecessárias. Começar por uma câmera nova, janela curta e bitrate conservador. Organização já pagante/testada não ganha novo trial; validar elegibilidade em organização de homologação autorizada, sem falsificar associação com a Dreams Foods.

| Prova                         | Como comprovar                                                                                                            | Estado nesta entrega                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Transporte e reconnect        | Origem remota real RTSP/RTMP, corte e retorno, no mínimo 30 min sem duplicação                                            | Pendente na VPS/câmera real                                                |
| Primeira imagem               | captured_at real e imagem privada abrindo para usuário certo; acesso cruzado negado                                       | Pendente comercial; adaptador/SQL testados                                 |
| Acontecimentos/imagens/vídeos | Movimento controlado, acontecimento, JPEG, clipe com duração/tamanho e plano elegíveis                                    | Pendente no pipeline comercial; transporte sintético testado separadamente |
| Duas organizações             | Usuários A/B, paths, filas, tokens e redes distintos; negar metadata/host/namespace vizinho e leitura cruzada             | Teste descartável de namespaces preparado; obrigatório repetir na VPS      |
| Trial                         | Ready primeiro; antes da confirmação zero running/relógio; após confirmação duração/câmeras autoritativas                 | SQL/gateway testados; sessão real pendente                                 |
| Conversão                     | Mesmo cameraId/installationId e evidência após contratação; reiniciar runtime/VM e repetir                                | SQL de continuidade testado; contratação e reboot reais pendentes          |
| Custos                        | Comparar chamadas de IA/armazenamento do pipeline existente antes/depois, 1 stream por fonte, sem gravação contínua extra | Configuração limitada; medição comercial pendente                          |
| Não regressão                 | Câmeras/integrações atuais continuam online/monitorando conforme entitlement durante piloto novo                          | Nenhuma VM atual alterada; observação de produção requer operador          |

Registrar evidência por instalação, horário UTC, SHA backend/Agent/MediaMTX, estado, contadores e resultado; nunca anexar segredo, URL de origem, token, vídeo de cliente sem autorização ou erro cru. A habilitação das flags, aplicação de migrations, acesso à VPS, fontes autorizadas, teste real e conversão permanecem ações do responsável/operador. Se não passarem até segunda, disponibilizar solicitação assistida + diagnóstico humano real; não anunciar conexão homologada ou promessa de aplicativo fechado.
