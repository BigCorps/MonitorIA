# DataVirtua cloud assistida — preparação, não instalação comprovada

Alvo exclusivo: **vm-monitoria-cloud-01.vps.datavirtua.com.br /45.231.133.85**, Ubuntu22.04 x64,8vCPU/12GiB/80GiB. Nenhum SSH, instalação ou reboot dessa VPS ocorreu nesta entrega. A VM atual da Dreams Foods/Emerson, seu Agent1.0.6, PDV, notificações e credenciais não foram acessados/alterados.

**Procedimento executável por etapas, bloco inicial PowerShell e dados de retorno:** [CLOUD-ASSISTED-POWERSHELL.md](CLOUD-ASSISTED-POWERSHELL.md). Este arquivo define arquitetura, limites e gates; o guia Windows é a ordem operacional canônica. Não reutilizar comandos de versões anteriores que chamavam bootstrap antes da segunda sessão por chave.

## Estado do banco e do Preview

As três migrations já foram aplicadas no principal `xwejfayeackbrilipgrj`. [Mapa reconciliado e hashes](../integration/CLOUD-ASSISTED-MIGRATIONS.md). Não reaplicar SQL, criar branch Supabase ou reparar histórico remoto. Os arquivos locais agora usam as versões realmente registradas, com SQL byte a byte igual.

A aplicação das migrations não liga flags, cria instalação, inicia teste ou provisona servidor. Flags cloud continuam OFF por padrão; nenhuma variável Production foi alterada. Preview atualizado não é autorização de ativação. Solicitação e operações administrativas reais precisam de Preview autorizado, sessão/MFA e papel adequado; clocks/entitlements permanecem nos motores vigentes.

## Arquitetura validada contra a release oficial

Fonte pública autorizada → MediaMTX1.21.1 por instalação → RTSP interno **10.253.0.1:8554/stream0** (alias somente em lo no namespace) → Agent Linux oficial **1.0.6**, sem recompilar/alterar/install.sh → APIs existentes. O backend deriva organização/site do pedido e cria connectionSiteId dedicado; não parear o site de um Agent atual.

Foi inspecionada a tag1.0.6, commit3329ac8d43200819efc98e4e7b37fd5578e57a01. Para o RTMP push da Mibo, o Agent1.0.6 usa `manualRtspUrl` com o path interno da publicação nativa; no modo pull, a descoberta existente continua usando hosts=[10.253.0.1]. O catálogo genérico congelado reconhece /stream0 e sonda8554; nenhum LAN scan da VPS é permitido. O path do sourceId UUID não é oferecido ao Agent: sourceId é só identidade local no inventário.

Uma fonte/câmera por instalação e por pedido ativo do local original. Instalações podem pertencer a organizações diferentes na mesma VM, com UUIDs/usuários/netns/HOME/cofre/filas/volumes separados. Adicionar outra câmera exige outro local original/pedido/instalação autorizado; não prometer6 câmeras cloud por causa do texto comercial do trial multicâmera. Aplicativos P2P fechados e upstreams privados não estão homologados. Piloto RTSP/TCP, RTMP pull ou publicação Mibo autorizada e limitada ao IPv4 da câmera na porta exclusiva; sem portas de vídeo amplamente expostas, HLS/WebRTC/SRT/MoQ ou gravação contínua adicional.

## Artefatos oficiais fixados

| Artefato | SHA256 |
| --- | --- |
| [Agent1.0.6 Linux x64 público oficial](https://github.com/BigCorps/MonitorIA-Downloads/releases/download/agent-v1.0.6/monitoria-agent-linux-x64.tar.gz) | d1ae85835e600c7e19443ff10d6e09d0f9d38281e89e9b978590f984029e57e6 |
| [MediaMTX1.21.1 amd64](https://github.com/bluenviron/mediamtx/releases/download/v1.21.1/mediamtx_v1.21.1_linux_amd64.tar.gz) | 653abc672a3e693f8d3b2717752492fdcfb8072291ec108d03d3dd857411b0ee |

Os dois arquivos foram baixados/verificados remotamente nesta preparação. O tar Agent possui topdir monitoria-agent-linux-x64; stage aceita somente esse layout e preserva bibliotecas, prepara ffmpeg/ffprobe em ffmpeg/ com LD_LIBRARY_PATH explícito. Não executar instalador singleton: usaria /var/lib/monitoria e substituiria serviço/pareamento comuns. Não atualizar Windows/Store nem trocar1.0.6 por1.0.6 sem homologação/autorização separadas.

**Comprovado em container Ubuntu22.04 descartável:** staging dos binários oficiais pelos hashes, self-test real do Core, FFmpeg/FFprobe e IPC status/camera.list/queue.stats sem pareamento e sem rede. Também transporte MediaMTX sintético RTSP/RTMP→RTSP, JPEG/MP4 limitado e reconexão. Isso não comprova PoP/enrollment, câmera real ou funcionamento comercial na VPS.

## Scripts e ordem de segurança

1. diagnose-host.sh: somente leitura, sem configuração/credenciais/argv de processos; conferir host/SO/recursos/portas/serviços antes de qualquer mudança.
2. Prepare-Windows.ps1: checkout aprovado/limpo, apenas arquivos rastreados, Ed25519 local, downloads públicos fixados e bundle hash. Não estabelece SSH e nunca copia chave privada.
3. secure-host.sh prepare-key: no acesso inicial/console, cadastrar somente chave pública/admin dedicado. Não alterar sshd/firewall. Provar segunda sessão exclusivamente pela chave e sudo, com console DataVirtua disponível.
4. bootstrap-host.sh exige --confirmed-provider-console e --confirmed-second-key-login, SUDO_USER nomeado e SSH_CONNECTION. Instala dependências/copia ferramentas/limita journal; não mascara firewall. stage-artifacts.py prepara binários imutáveis, sem iniciar runtime.
5. Pedido/qualificação/prepare reais, manifesto por prepare-inventory.py. render/apply prepara volumes e units, sem iniciar serviço. Inventário inclui TODAS as instalações, preserva linhas anteriores e novos UUIDs/sites dedicados.
6. secure-host.sh harden exige segunda sessão+console. Confere política efetiva do operador e root, faz backup, desliga senha/root/forwarding e reload. Abrir OUTRA conexão pela chave após harden; confirm-firewall exige conexão diferente e console confirmado.
7. Só activate, após confirm-firewall, pode mascarar loaders nftables/UFW inativos e aplicar regras próprias. Recusa owner de firewall ativo; nunca flush ruleset. Não executar na VM antiga.
8. write-source local oculto, activate por instalação, pair por prompt oculto, discover/verify/health. Não passar URL/senha/token em argv/env/log/chat.

## Isolamento, saída e recursos

- Usuário Linux sem login, netns próprio, veth/slot exclusivo, estado persistente0700, config/segredos0600 e volume ext4 loop nodev/nosuid/noexec por instalação. Agent e relay compartilham UID apenas dentro da instalação. LoadCredential protege leitura do relay; nenhuma credencial de origem entra no Supabase/Vercel.
- Processos sem capabilities, NoNewPrivileges, ProtectSystem/Home/Kernel, memória/processos/CPU limitados; stdout/stderr do Core/relay descartados. Agent mantém rotação própria e journal do host128MiB/runtime64MiB/7dias. Tempfiles têm tmpfs limitado.
- Agent1GiB/1CPU, relay256MiB/0,5CPU, TasksMax128 por serviço; volume2–8GiB, padrão4; até6 instalações,40GiB total e20GiB livres de reserva. Disco cheio é falha contida: não apagar evidência pendente nem formatar volume existente.
- Default-deny dentro do netns e no host; IPv6 desligado; upstream somente IPv4 público/porta aprovado. write-source verifica A/AAAA, rejeita mistura/privados/metadados e grava IP numérico. Egress HTTPS por IP/porta pinados com TLS por hostname, sem DNS runtime. CDNs/IPs alterados precisam de repinning; IP compartilhado não é autorização para qualquer domínio. Não liberar443 geral.
- Incluir monitoria.cam e www.monitoria.cam (redirect confiável da release), Supabase/Storage e todos os hosts reais aprovados de signed URLs. verify testa TLS aos pins, não faz API comercial/IA nem segue redirect.
- systemd targets persistem por instalação, restart automático com limite de crash. health a cada minuto salva latest+3 anteriores, CPU/RAM/disco/tráfego/restarts e presença de isolamento, parando runtimes se perder tabelas de firewall. connectivity a cada15min/depois do boot salva JSON sanitizado de TLS/IPC/câmeras/contagens da fila. Não imprime tokens, fonte ou configuração bruta. Reboot real continua pendente.

## Operação e rollback

Adicionar cliente: novo pedido/site original, nova instalação, estender inventário guiado e render/apply/activate somente o UUID novo. Não repetir instalação da VM/Agent; clientes inalterados não param. Alterar fonte/pins: parar só target alterado, preservar UUID/org/slot/volume, revisar manifesto, write-source e reativar. Contratação mantém câmera/instalação, não é reinstalação.

`cloudctl.py rollback --installation UUID_REAL` para/desabilita só target e preserva volume, fila, cofre, fonte, identidade, câmera e assinatura. Fonte anterior relay.previous só pode ser restaurada localmente com target parado/revisão do manifesto. Problema SSH/firewall: console do provedor e backups revisados, runtimes cloud parados, sem flush global ou apagar dados. Snapshot privado consistente antes das mudanças; backups contêm segredos e não devem ser enviados ao Git/chat.

## Homologação obrigatória e não regressão

Usar câmera **adicional autorizada** Dreams Foods, confirmar sessão simultânea permitida, H.264/bitrate conservador e janela curta. Não parar equipamento/Agent/PDV existente nem duplicar stream de produção sem necessidade. Organização já paga/testada não ganha trial; separar contexto de homologação elegível autorizado, sem falsificar identidade ou afrouxar antifraude.

[Etapas completas e retorno esperado](CLOUD-ASSISTED-POWERSHELL.md#7-parear-configurar-e-homologar): pedido real→qualificação→prepare→pareamento PoP→stream→primeira imagem/contexto→reconexão→bind com cinco provas→validate pronto→cliente escolhe/confirma trial vigente→acontecimento/JPEG/clipe elegível→conversão com mesmo cameraId/installationId→reboot→segunda organização isolada. Medir CPU/RAM/disco/tráfego/fila/chamadas IA/bytes antes/depois. Acompanhar clientes atuais sem alterar configuração.

Sem prova de câmera/PoP/reboot/isolamento/contratação, manter atendimento assistido real e flags comerciais OFF. Nunca marcar conexão/prontidão por recibo ou simular imagem.

## Evidência desta preparação

15/11: hashes locais iguais aos três SQL do histórico principal;8 triggers ativos/MFA RESTRICTIVE/0 instalações, consultados somente leitura. Teste offline do mapeamento e PostgreSQL17 com três nomes reconciliados, SQL real dos trials/MFA/isolamento/locais:2/2. TypeScript aprovado.8 testes Python passaram; ShellCheck/bash e units/nft/two namespaces Ubuntu22 aprovados. Artefatos oficiais pelos hashes: self-test/FFmpeg/FFprobe/IPC sem pareamento aprovados; MediaMTX sintético RTSP/RTMP/JPEG/MP4/reconnect aprovado. Não repetida a suíte inteira local já validada em a5; CI/Preview do novo SHA devem ser conferidos na entrega. Windows real, SSH, câmera, reboot, PoP/enrollment e contratação permanecem pendentes.


## Piloto RTMP publicado pela câmera (16/11/2026) — preparação, não autorização de ativação

O fluxo original `pull` permanece idêntico e não abre entrada de vídeo. Um perfil `push_rtmp` opt-in pode ser incluído no inventário guiado **somente** se a câmera publicar RTMP e seu IPv4 público de origem puder ser fixado e confirmado. O perfil reserva uma porta de entrada única da VPS (21000–21999) e direciona apenas TCP vindo do IPv4 aprovado ao MediaMTX na namespace do cliente. O Agent continua lendo somente `10.253.0.1:8554/stream0`. Cada instalação mantém segredo de publicação único, com pelo menos 32 caracteres aleatórios, guardado em `relay.json` local (0600), nunca no Supabase, frontend ou manifest. Uma origem IP diferente não consegue conectar; não fazer abertura geral de 1935/8554.

**AVISO DE PRIVACIDADE:** RTMP clássico transporta imagens e credenciais sem TLS. O modo `push_rtmp` é um piloto de laboratório/consentimento expresso, não uma solução padrão comercial homologada. Não habilitar a entrada da câmera de cliente real sem aprovação específica dos envolvidos, análise jurídica de proteção de dados e prova de compatibilidade de rede. Sempre preferir RTMPS ou túnel criptografado se compatível, e não divulgar endereços/segredos no chat. Câmeras com IP dinâmico exigem outra solução: jamais afrouxar o firewall para `0.0.0.0/0`.

**Pré-ativação obrigatória:** homologar `nft --check` com host/namespace de laboratório e o binário MediaMTX 1.21.1 usando exatamente o arquivo produzido por `write-source.py`; comprovar autenticação de publicação, rejeição de IP errado/credenciais erradas, isolamento cruzado, leitura local, retenção e reconexão. Sem esses testes, manter o backend em `conectando` e o target inativo. A porta host externa é a `ingressPort` do inventário; a câmera publica no caminho `/stream0` com parâmetros `user=publisher&pass=<segredo>` **apenas na configuração privada do equipamento**, nunca nos logs, textos ou URL do chat. Não criar novas instalações para contornar limite ou antifraude.

**Ativação:** usa os controles existentes de SSH por chave, console e firewall deny-by-default. Não exige novo atestado artificial repetindo os testes da Dreams Foods; a ativação real da DataVirtua continua explícita e limitada à instalação selecionada.

### Adaptação direta do piloto Dreams Foods — 16/11/2026

A Intelbras iM3 C em modo RTMP 'Não personalizado' foi recebida na VM Dreams Foods com porta externa 444 e caminho nativo `live/liveStream_..._0_0`, H.264/AAC, RTSP local e Agent 1.0.6. Para a DataVirtua, o primeiro slot usa porta 444 externa, DNAT exclusivamente do IPv4 autorizado para 1935 na namespace; o MediaMTX recebe a mesma path nativa (digitada no prompt privado), e o Agent 1.0.6 usa `manualRtspUrl` para `rtsp://10.253.0.1:8554/<path-nativa>`. Não forçar `stream0` nem credenciais que o modo Mibo não consegue enviar. Cada instalação tem um listener, media server e Agent isolados; instalações adicionais recebem portas 21000+ diferentes. A conexão não utiliza TLS, portanto preservar o controle de origem autorizado e não divulgar os detalhes da câmera.


## Link RTMP sem IP da câmera — piloto DataVirtua (16/11/2026)

**Escopo:** modo opt-in `push_rtmp_link` da Intelbras Mibo iM3 C / caixa - Potengi, sem computador no estabelecimento. O cliente não fornece IP público, não abre porta no roteador e não instala Agent. O operador prepara uma única instalação cloud já autorizada; depois entrega a URL completa ao proprietário para colar no aplicativo Mibo Smart > Configuração RTMP > Personalizado > URL RTMP, com stream Econômica, e salva. A URL é uma credencial: nunca pôr em chat, ticket, prints públicos ou analytics.

**Isolamento e proteção:** o modo antigo `push_rtmp` por IPv4 fixo continua igual. O novo modo aceita conexão na porta exclusiva por instalação e aplica limitação de conexões nas camadas nft host e namespace; MediaMTX usa permissão `publish` **somente** no caminho `live/<43 caracteres aleatórios criptográficos>`. Todas as demais publicações são recusadas; `read` é autorizado apenas na rede interna da instalação. MediaMTX grava chave apenas em `relay.json` local (0600); não a envia à Vercel, banco ou painel. O Agent 1.0.6 usa o mesmo caminho privado via RTSP sem alterar seu binário; um link não cria câmeras nem inicia testes automaticamente.

**Limitações de segurança:** RTMP sem TLS transporta vídeo e caminho secreto em texto claro no trajeto e pode ser interceptado; segredo no caminho é uma **capability**, não criptografia. Portanto, este modo é apenas homologação controlada em equipamento próprio/autorizado. Para disponibilização comercial, implementar ingresso criptografado compatível, revogação/rotação automatizada, proteção contra DoS e entrega da URL com autenticação ao cliente. Não declarar a função homologada nem ligar flags Production nesta etapa.

**Conversão de instalação já pareada, sem novas instalações:**

1. Confirmar snapshot/console/SSH por chave; salvar estado de saúde. `systemctl stop monitoria-cloud-<UUID>.target` para somente a instalação escolhida; outros targets permanecem ativos.
2. `sudo python3 /usr/local/lib/monitoria-cloud/convert-rtmp-link.py --installation <UUID>` cria **somente** `/root/cloud-inventory.json` revisado, sem mudar serviço ou firewall. Se houver outra revisão pendente, recusa.
3. Conferir novo inventário com inspeção sanitizada (`sourceId`, `ingestMode=push_rtmp_link`, `ingressPort`, nenhuma origem `address`; nunca imprimir relay.json).
4. `sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py render --spec /root/cloud-inventory.json --output /root/cloud-link-render`; depois `nft --check -f /root/cloud-link-render/etc/monitoria-cloud/network.nft`. Revisar `namespace.nft` e verificar as duas restrições de porta/caminho antes de aplicar.
5. Com a instalação ainda parada: `sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py apply --spec /root/cloud-inventory.json`, seguido de `sudo python3 /usr/local/lib/monitoria-cloud/write-source.py --installation <UUID> --rotate`. A URL será exibida **somente** no TTY administrativo e poderá ser recuperada com `--show-link`. Os arquivos anteriores são preservados para retorno controlado.
6. Reaplicar `sudo python3 /usr/local/lib/monitoria-cloud/cloudctl.py firewall` depois de assegurar que o `sshCidr` administrativo não foi alterado; verificar `nft` e `systemctl start monitoria-cloud-<UUID>.target`. Testar `verify-installation.py` e `runtime-ipc.py discover` após a câmera iniciar a publicação.
7. Capturar e validar primeira imagem real, codec, reconexão, recusa de publicação em caminho errado, disponibilidade dos outros serviços e auditoria de custos. Não invocar `bind` nem `validate` até ter evidências reais.

**Revogação:** parar apenas este target, rotacionar com `write-source.py --rotate`, e reiniciar somente o MediaMTX deste target após validar a configuração; a URL antiga deixa de ser aceita no novo relay. Nunca resetar o Agent ou apagar estado/câmeras.

**Limite atual de experiência:** o piloto emite a URL no terminal do operador. A geração automática autenticada e apresentação direta no onboarding do cliente requer uma etapa separada de provisionamento seguro VM↔backend; não afirmar que já aparece no painel.
