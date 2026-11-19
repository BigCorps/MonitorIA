# MonitorIA — Android privado SK210

Aplicativo nativo independente da TWA. Package `cam.monitoria.agent.privatepilot`, versão `0.2.0-private` / code `2`, Android 13+ (min33, target35, compile36). Não modifica o Agent Windows/Linux. Sem API do PDV, pagamentos, leitor, impressora, PINpad ou provedores de mensagens.

**Estado atual:** a prévia anterior `a082403...` já foi assinada com o certificado definitivo provisionado e publicada pelo canal Downloads autorizado. Reutilizar esse certificado para o code2; não investigar/gerar outra chave. O histórico de provisionamento abaixo é referência, não uma pendência atual.

**Não distribuir o APK debug nem o release unsigned.** Assinatura persistente, verificação de certificado e canal privado são gates obrigatórios. O repositório foi descrito como privado, mas a API GitHub consultada em 20/10/2026 retornou `private:false`; o workflow bloqueia upload de qualquer APK nessa situação. Não muda visibilidade do repositório.

## Operação implementada

- Pareamento específico Android: prova Ed25519 de código/bearer/chave/relógio; matrícula atômica da identidade, sem fingir versão Windows. Identidade pendente cifrada antes da requisição permite repetir a mesma tentativa após perda de resposta, sem substituir token/chave.
- Autorização por projeto/local/organização exclusivamente no servidor, vazia e OFF por padrão. Uma câmera; duas exigem evidência registrada de validação física do PDV. Vínculos são conferidos novamente por requisição. Não substitui silenciosamente um computador existente.
- Lista de câmeras autorizadas pelo backend; endereço/credenciais configurados **somente no dispositivo**. Piloto aceita IPv4 RFC1918; H264 substream até640×360, recomendado5–10fps; rejeita vídeo acima15fps. RTSP BASIC/DIGEST não equivale a TLS: exige LAN privada controlada, sem exposição à internet. DNS, IPv6, multicast, câmera interna, H265 e gravação contínua não entram neste piloto.
- Media3 RTSP1.11.1, RTP intercalado TCP, sem áudio. Decoder de hardware obrigatório no release; não faz fallback silencioso para software. Surface/EGL offscreen funciona sem View; leitura GPU320×180 de até1amostra/s. Segundo decoder só com autorização. Emulador permite software **somente em debug/teste**, explicitamente distinto do hardware SK210.
- Detector de mudança leve, zonas ignoradas/máscara, cooldown e agenda semanal. Janela de até60s com até3JPEGs; classificação e IA no backend existente. Fora da agenda não captura; `significant_only` fora de horário não é implementado e permanece sem captura. Não confirma detecções visuais localmente.
- Watchdog de quadros reais, não heartbeat do serviço;15s sem quadro causa reconexão individual com backoff4–60s, flush de janela e reset da referência temporal. Câmeras têm sessões e estados independentes. Antes de capturar, inicia e confirma capture_session no servidor; a fila preserva esse ID em reinícios. Status online só é comunicado após quadros reais recentes; encerramento da sessão/status offline é best-effort ao pausar.
- Outbox SQLite transacional com payloads/checkpoints AES-GCM, IDs estáveis e todos os bytes/câmera/sessão/timestamps preservados. Recuperação de janela ativa após crash/reinício. Repetição usa o mesmo eventId; requisição ganha nonce/assinatura novos. Exclusão só com ACK durável correlacionado a eventId+câmera, job e ingestão confirmados pelo fluxo v2 existente. HTTP200 isolado não confirma entrega.
- Backoff de upload5s–5min; uma requisição de upload por ciclo de configuração20s. Sem redirecionamento e sem retry automático HTTP. Socket RTSP fixado ao IP/porta configurados, inclusive em reconexões após redirecionamento do servidor. Origens HTTPS limitadas a monitoria.cam/vip.monitoria.cam, validação TLS padrão. Credenciais nunca seguem para outra origem.
- Reserva mínima de disco512MiB, fila128MiB, payload600KB, PSS160MiB, CPU25% de um núcleo em janela de2s, thermal SEVERE(3) ou maior pausa captura. Retomada só após30leituras seguras. Esses são **limites conservadores configurados, não benchmarks do SK210**. Fila cheia/falha de persistência pausa sem apagar pendências; checkpoint previamente confirmado permanece. A janela entre um novo quadro e o commit ainda pode ser perdida numa interrupção abrupta de energia; nenhum software promete persistência de bytes ainda não gravados.
- Pendências com mais7dias ficam retidas/quarentenadas, nunca descartadas automaticamente nem bloqueiam uploads novos. Limite de bytes continua valendo. Retenção comercial mais curta é revalidada no backend; autorização negada não apaga evidência local nem inventa entrega. Uma política operacional de limpeza de retenção/remoção do dispositivo é necessária antes de uso contínuo.
- Configuração autorizada tem lease local máximo10min durante queda de rede; após esse prazo captura pausa. Revogação recebida401/403 pausa imediatamente. A revogação não pode ser instantânea num equipamento offline: a janela máxima de captura com configuração cacheada é10min. Upload sempre passa pela autorização atual do servidor.

## Serviço, energia e reinício

Foreground service `connectedDevice` para interação com câmera IP externa via rede, conforme documentação Android; declara `FOREGROUND_SERVICE_CONNECTED_DEVICE` e `CHANGE_NETWORK_STATE`. Não usa `camera`, `mediaPlayback`, `dataSync` ou `mediaProcessing` para simular vigilância ilimitada. Notificação persistente com ação Pausar; início explícito com tela aberta e permissão de notificações. Sem câmera/microfone/localização/Device Owner.

`START_STICKY` permite recuperação pelo sistema quando permitido. BOOT_COMPLETED **não inicia captura silenciosamente**: informa que é preciso abrir/retomar. Depois de reboot, fila e identidade persistem. MDM/fornecedor podem precisar permitir sideload, notificações, acessoLAN, energia sem restrição e lançamento pós-boot no quiosque. O app não assume Device Owner, não fecha/reinicia o PDV e não contorna controles. Doze, tela apagada, firmware e MDM precisam ser aferidos no SK210: FGS não garante execução ininterrupta.

A tela informa estado por quadros recentes, pausa, fila e diagnóstico sem credenciais: RAM real/disco, ABI/processo32ou64bits, codecs hardware, thermal, energia e cofre. Não presume64bits a partir do Cortex-A53. Não inclui bibliotecas JNI específicas de ABI. Tela protegida contra captura e autofill desativado em campos sensíveis.

## Identidade e assinatura do aplicativo

São chaves diferentes:

1. **Identidade por instalação:** Ed25519 em software Bouncy Castle, seed aleatória32bytes, cifrada AES-256-GCM por chave Android Keystore. Nível de segurança da chaveAES é informado por KeyInfo; **não se alega que Ed25519 seja não exportável/StrongBox**. Diagnóstico faz um probe separado de geração/assinatura/verificação Ed25519 no Keystore e remove a chave de teste; isso não muda o modo da identidade. Perda do AES/chave local falha fechado. Backup e transferência de dados desativados; sem exportação de bearer/RTSP/seed. Reparo exige revogar o vínculo antigo e novo pareamento autorizado; não há recuperação bearer-only nem troca de chave silenciosa neste piloto.
2. **Assinatura do APK:** certificado persistente exclusivo, fora do Git. Não é gerado pela CI. Atualizações exigem mesmo package/certificado; não desinstalar para atualizar enquanto houver fila.

O provisionamento de assinatura já foi concluído para a prévia a082/code1. Reutilizar o ambiente seguro e os bindings existentes; nunca solicitar senhas no chat, gerar outra chave ou usar a chave da TWA. O canal Downloads aprovado publica somente APK, manifesto e checksums, sem código-fonte privado ou segredos. Builds debug/unsigned não são distribuíveis.

A atualização code2 mantém package/certificado e migra SQLite2→3 sem apagar a identidade. Rollback imediato é o gate PDV OFF, preservando APK2/fila/modo comum. Não fazer downgrade para APK1/schema2 ou desinstalar: uma reversão binária exigiria code superior e compatibilidade com schema3.

## Backend: preparação OFF, não instalação

Migration nova `20261020193837_android_private_agent_authorization_off.sql`, **não aplicada**. Tabela de autorizações sem seed, RLS e nenhum grant anon/authenticated. Plataforma Android fica marcada no agente e na chave com proteção contra downgrade. Excluir uma chave não habilita bearer legado. `MONITORIA_ANDROID_PRIVATE_AGENT_ENABLED` ausente/false nega o piloto independentemente do rollout Windows.

RPC de pairing SECURITY INVOKER/service_role, validada pelo endpoint Node após Ed25519/clock. Trava código antes de `agents`, compatível com a ordem do consume legado. Usa lock global curto SHARE ROW EXCLUSIVE em agents para coordenar com o pairing existente sem reescrever sua função; runtime lock_timeout3s. Pode bloquear heartbeats temporariamente: exige revisão/janela e medição no schema fiel antes de instalar. O fixturePG17.6 comprova lógica/timeout, **não paridade com produção**. Nenhuma migration histórica foi editada.

Rotas Android permitidas: config sem descoberta/credenciais do fluxo legado; heartbeat; sessão/status de câmera com a mesma autorização por câmera; ingestão Android que delega autorização/entitlements/idempotência/Storage/IA ao fluxo v2. Sem acesso a discovery/enroll/recover/clip ou outros endpoints. Limite de câmera imposto no servidor. A identificação Android é do cadastro, **não atestação infalível do SO de qualquer cliente legado**.

Este primeiro piloto fornece keyframes, não vídeo MP4/clips, ONVIF ou análise local. Não deve ser apresentado como substituto integral dos Agents desktop. Recursos comerciais que exijam clips precisam de validação/escopo operacional explícito antes de admitir esse projeto; o aplicativo não fabrica evidência de vídeo.

## Reproduzir os gates sem produção

JDK17/21, SDK36+build-tools35, Node22, Docker local:

```sh
cd android-agent
./gradlew :app:assembleDebug :app:assembleRelease :app:lintDebug :app:testDebugUnitTest :app:assembleDebugAndroidTest :app:licenseInventory
python3 tools/license-audit.py
python3 tools/test-postgres.py
```

O scriptPostgres aceita **somente container local sem rede/porta** com PostgreSQL17.6; fixture sintético de dependências, funções canônicas de pairing/PoP lidas das migrations reais e migrationAndroid integral, inclusive repetição/rollback/concorrência. Nunca recebe URL remota.

`tools/instrumented.sh` instala debug/testAPKs em emulador isolado já iniciado, testa fila/cofre/serviço/tela apagada/RTSPH264 sintético/stall/reconexão/duas câmeras e reinstalação com mesmo certificado. A mídia é testsrc2 gerado porFFmpeg, não contém clientes; FFmpeg não é dependência distribuída do APK. Não aciona rede de produção durante instrumentação: serviços usam transporte sintético exclusivo de debug; servidorRTSP é loopback.

Workflow `Android private Agent SK210 gates` usa SHA exato da PR e emuladorAPI33. Sem cron/deploy/release pública. Signing manual somente após validação, segredo persistente e `repository.private=true`. Antes de merge, o responsável pode solicitar o job adicionando a label `android-private-signing-approved` à PR desta mesma branch; o ambiente protegido ainda exige aprovação do SHA. `workflow_dispatch` é alternativa quando disponível no catálogo de workflows do repositório. Nenhuma label foi adicionada por esta implementação. Verificador exige certificado esperado, assinatura v2, package correto, não-debuggable e gera SHA256; não converte APK unsigned em pronto.

Licenças: 21 componentes de release inventariados nos POMs/parents e LICENSE/NOTICE, versão travada em Gradle lock. Media3/OkHttp/AndroidX/Kotlin Apache2; Bouncy Castle licença compatível própria (MIT-style); anotações transitivas conforme inventário. Avisos de licença incluídos no APK e acessíveis pela interface. O CI falha se faltar licença reconhecida.

## Instalação futura — somente após A–F

1. Conferir SHA/certificado/package/versão no `VERIFIED-RELEASE.json` do mesmo build e hash do APK recebido por canal privado.
2. Fornecedor/MDM libera instalação de fontes autorizadas no SK210; instalar sem remover versão anterior. Não desabilitar controles do PDV.
3. Operador aprova migration/flag e autorização temporária de projeto/local/câmera específica, sem substituir Agent existente. Criar código pelo fluxo autenticado já existente.
4. No APK selecionar Standard/VIP, vincular código, atualizar câmeras autorizadas, selecionar uma e inserir conexão do substream local. Autorizar notificação e iniciar.
5. Conferir quadros reais/fila/acontecimentos e acompanhar GateG junto ao PDV, medindo memória/CPU/thermal/latência antes/depois. Segunda câmera continua bloqueada até aprovação física.
6. Rollback: Pausar; revogar autorização/chave/token no backend por procedimento autorizado, preservar/exportar apenas evidências permitidas por processo institucional. **Não** desinstalar/limpar dados com fila pendente. Voltar ao desktop exige pareamento próprio, nunca fingir identidade Windows.

Nenhum passo operacional acima foi executado em produção nesta implementação.

## Continuação operacional —22/10/2026

Repositório confirmado privado. A rodada39823718907 falhou antes da instrumentação por disco do runner insuficiente (5,3GB disponíveis versus7,3GB necessários pelo AVD padrão) e cota ActionsArtifacts esgotada; não indica falha de teste do aplicativo. AVD passa a usar disco2GB e boot timeout180s. Esse tamanho de disco é exclusivo do teste, não benchmark do SK210.

Relatórios ficam no log/resumo, sem upload-artifact. O APK verificado vai para uma **draft release privada** com tag `android-private-<versionCode>-<sourceCommit>`, sem tag `agent-v*`, sem publicação pública, sem sobrescrever assets; bytes baixados são conferidos novamente porSHA256. O job tem contents:write somente para esse destino, confere private:true antes de criar release e mantém assinatura persistente obrigatória. Não apaga artifacts existentes nem altera billing. Builds assinados não são cancelados automaticamente por pushes seguintes; execução continua manual e restrita à branch/autorização. O snapshot de evidências finais fica na PR#88.

A rodada39827326820 confirmou que disk-size2GB não reduz a imagem-base userdata exigida pelo emulator37.2.12 (7,3GB). O runner Linux descartável remove apenas toolchains pré-instalados .NET/NDK não usados e exige10GiB livres **após build/PG e antes do boot**. Não apaga código, artifacts existentes, dados de clientes ou ferramentas fora do runner. O limite de boot180s evita nova espera de10min.

Após resolver disco, run39829160556 reproduziu ForegroundServiceDidNotStartInTime em permissão negada. O serviço passa a promover cada onStartCommand antes de rejeitar/parar e usa stopSelfResult(startId), preservando requests pendentes. A regressão enfileira2starts, aguarda6s e exige serviço encerrado/zero requests; revisão independente favorável, condicionada ao emulador do SHA final.

Run39830747137 passou permissão negada (incluindo2starts),18device/RTSP e reinstalação; o estado pós-reboot ainda expôs dependência da entrega de BOOT_COMPLETED. A abertura genuína agora confere Settings.Global.BOOT_COUNT (quando disponível) e limpa estado de monitoramento antigo em boot diferente; nunca inicia captura. O instrumentado exige aumento real do contador OS, preservação de cofre/fila e ausência de FGS. BootReceiver continua como aviso best-effort, sujeito a adiamento pelo sistema/MDM; não há broadcast simulado nem promessa de notificação imediata.

## Evolução temporal PDV — 0.2.0/code2

Modo separado autorizado pelo servidor, sem credenciais PDV no dispositivo e sem modificar o modo comum. Captura limitada4fps/48imagens, PTS observado não calibrado, fila/ACK próprios e budget persistente. Não ativa backend ou IA por instalar o APK. [Contrato, validação, retenção e gates operacionais](../docs/pdv-legal/ANDROID-TEMPORAL-PILOT.md). Certificado/package preservados; não desinstalar com evidências pendentes. Homologação física SK210 e instalação das migrations continuam separadas.
