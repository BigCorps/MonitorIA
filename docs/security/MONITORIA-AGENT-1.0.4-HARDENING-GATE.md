# MonitorIA Agent 1.0.4 — Gate de proteção do executável e da instalação

> **Status:** implementação parcial na PR #68, sujeita a gates e revisão. Este documento **não comprova homologação completa nem autoriza publicação**.
>
> **Proteção da base existente:** Agent 1.0.3 congelado e preservado. A branch de 1.0.4 não deve modificar releases/tags/URLs do 1.0.3, nem realizar alterações de produção. Não publicar versão nova até CI, teste real e aprovação explícita.

## Objetivo e limites

Aumentar a resistência a engenharia reversa e adulteração nos artefatos Windows 24/7, Microsoft Store Desktop e Linux x64/arm64; tornar insuficiente copiar o executável e/ou apenas o bearer token para se passar por uma instalação legítima; preservar monitoramento contínuo, privacidade e recuperação pós-falha.

**Não prometer impossibilidade de engenharia reversa.** O executável distribuído contém lógica local que pode ser examinada mesmo compilado e assinado. `bun --compile --bytecode` inclui código e bytecode no arquivo e não é mecanismo de ocultação. Ofuscação/minificação aumenta o esforço, não substitui autorização no servidor. Da mesma forma, a assinatura da Microsoft Store comprova origem, não sigilo.

A inteligência que permanece exclusivamente no backend não está no instalador, mas o usuário do Agent pode observar o protocolo e as respostas que lhe são autorizadas. O GitHub privado, Supabase e Vercel devem continuar com menor privilégio, gestão de secrets e controles de acesso independentes.

## A. Identidade de instalação: proof-of-possession (prioridade P0)

1. Criar uma chave assimétrica exclusiva **durante um pareamento autorizado**, vinculada ao `agent_id`. Usar algoritmo e codificação especificados em um contrato versionado (por exemplo Ed25519/SPKI) com testes entre Node/Bun, Windows e Linux.
2. A chave **privada nunca é transmitida** à API, incluída no executável, gravada em log ou incorporada a variáveis de build. Windows: priorizar chaves não exportáveis no provedor de chaves do SO/TPM onde compatível com serviço, Store e conta de serviço; caso inviável, documentar fallback real com DPAPI no escopo correto. Linux: diretório de serviço com proprietário/permissões restritas, segredo cifrado vinculado à instalação e migração/reparo explícitos. Verificar se restrições de usuário do Microsoft Store impedem compartilhar cofre com a edição 24/7.
3. O pareamento registra chave pública / identificador no backend de maneira **atômica** com o token e sua organização. Registrar política de autenticação e estado de transição **controlados pelo servidor**; não confiar no `version` ou em metadados declarados pelo cliente para exigir a prova.
4. Requisições autenticadas devem provar posse da chave: assinatura ligada ao método, caminho/query efetivos, hash do corpo, identificador da instalação, timestamp e nonce/identificador de requisição. Validar no servidor (centralizar em `authenticateAgent` e caminhos auxiliares), com relógio tolerante, proteção contra replay proporcional ao tipo de operação e sem registrar dados sensíveis. Auditar todos os endpoints `/api/agent/**` e rotas de evidência/clip que usam autenticação indireta, links de upload e redirecionamentos.
5. Para instalações marcadas no backend como `pop-v1`, bearer sem prova deve ser recusado. Nunca implementar **fallback para bearer** após falha de assinatura em instalação marcada. O token antigo precisa de fluxo de migração supervisionado, sem perder IDs, câmeras, perfis, filas ou evidências; instalação legada sem migração continua na política legada **temporária**, com prazo e auditoria controlados pelo servidor.
6. Revogação individual, rotação/renovação das chaves e fluxo de reparo/troca de computador autorizada. Evitar vinculação primária a MAC, IP, hostname, serial bruto ou fingerprint de hardware arbitrário (instáveis, privacidade e falsos bloqueios).
7. Observabilidade mínima: `auth_policy`, `key_id`, `proof_valid`, código sanitizado de falha, versão/ambiente sem RTSP, senha, chave privada, token, IP local ou quadros.
8. Antes de ativar enforcement: fase observação, piloto controlado, migração segura, rollback e documentação de suporte. Se houver indisponibilidade do servidor, **captura, fila e evidência local continuam normalmente**. A comunicação volta quando possível, sem excluir dados nem marcar "monitorando" apenas pelo processo.

**Gap de proteção Linux identificado na revisão:** o cofre POSIX v2 `agent/src/secret-posix.ts` deriva sua chave de um arquivo `entropyFile` dentro do próprio diretório `/var/lib/monitoria`. Copiar **todo** esse diretório, incluindo o arquivo de entropia e a chave privada cifrada 1.0.4, pode permitir sua decifragem em outra máquina. Portanto, o estado atual evita clonagem por simples cópia do executável/token sem a identidade, mas **ainda não impede clonagem completa da instalação Linux**. Antes de anunciar proteção forte no Linux, incorporar e testar um mecanismo de chave dependente do host (TPM2 ou cofre externo não exportável quando viável) ou adotar política de risco explícita de proteção reduzida, com detecção de clonagem no backend e revogação. Uma chave derivada somente do ID público da máquina não constitui hardware binding forte. Não modificar a derivação da chave v2p usada pelos segredos/câmeras existentes: isso invalidaria credenciais antigas.

**Aceitação P0:** máquina A pareada continua operando; copiar somente exe/token/config da A para B não habilita API da instalação protegida; assinatura ausente/adulterada/repetida é rejeitada sem interferir no Agent válido; recuperação autorizada funciona e evita duplicidade de eventos.

## A.1 — Limite real da proteção da chave no Linux

A 1.0.4 agora aplica AES-256-GCM adicional à chave privada exclusivamente no Linux, derivando material local do `/etc/machine-id` / `/var/lib/dbus/machine-id` e usando salt/IV aleatórios. O valor **não é transmitido à API**. O vault `v2p` existente continua cifrando o resultado. Isso evita a cópia *simples* de `/var/lib/monitoria` (inclusive do `machine.key`) para uma instalação Linux com machine-id diferente.

**Não é chave de hardware nem prova forte de presença física.** Um invasor com privilégio suficiente pode clonar o `machine-id`, replicar a instalação inteira e recuperar os segredos. O systemd alerta que o machine-id é confidencial, mas passível de cópia e override. Não o registrar em logs, métricas ou banco; não usá-lo para autorização remota. Para resistência contra clonagem integral exigem-se chaves não exportáveis em TPM2, provisionamento controlado e validação de atestado quando houver suporte de SO/hardware. A adoção do TPM2 deve ser opcional e ter caminho homologado para computadores sem TPM, para não interromper lojas Linux legadas.

**Gate adicional:** demonstrar que o fluxo v104 rejeita transposição de diretório entre machine-ids distintos, aceita reinícios/upgrade no mesmo computador, e que ausência ou alteração de machine-id **não apaga filas, vídeos, nem pareamentos**; registra falha sanitarizada e oferece reparo autorizado.

## A.2 — Ordem de ativação obrigatória

1. Homologar o banco em ambiente descartável, inclusive nonces e RLS. A API `authenticateAgent` consulta `agent_installation_keys` e falha fechada se a tabela não existir.
2. Migrar o banco antes de expor a nova API em produção; sem esta ordem, inclusive Agents 1.0.3 seriam recusados.
3. Validar que as instalações sem linha em `agent_installation_keys` continuam usando autenticação legada *somente na janela controlada*. Instalações com linha devem provar posse da chave em **todas** as rotas.
4. Distribuir um piloto 1.0.4, verificar matrícula chave/nonce, prova pós-reinício, captura offline, uploads assinados, reparo e migração sem exclusão de RTSP/fila.
5. Exigir política de retenção dos nonces (janela de 24h, limpeza agendada e índices), contadores para abuso, e rotação/revogação antes do rollout geral.
6. Somente após QA liberar os três URLs imutáveis Windows, Linux x64 e ARM64. O roteamento da Vercel exige `AGENT_RECOMMENDED_VERSION=1.0.4`, `AGENT_DOWNLOAD_PUBLISHED_VERSION=1.0.4` e URLs Blob corretas simultaneamente.
7. O workflow RC `workflow_dispatch` criado **apenas na branch feature** ainda não é executável diretamente pelo botão da UI quando não existe no branch padrão do repositório. Solicitar aprovação específica para registrar o workflow na `main` sem executar release. Nunca orientar o usuário a clicar Run workflow antes de o workflow estar visível e pronto.
8. Android Play Store é TWA independente; atualizar pacote AAB apenas se houver mudanças nativas necessárias, com publicação pela conta Play Console — não presume que o Agent Windows/Linux compõe o APK.

## A.3 — Primeira matrícula controlada (P0 obrigatório)

O risco de primeira matrícula não pode ser resolvido apenas com uma assinatura gerada no próprio Agent: se um invasor já tiver roubado o bearer da 1.0.3, ele pode criar **outra** chave privada e tentar registrá-la como se fosse a instalação legítima.

Defesa preparada na branch (ainda não implantada):

- `AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED` é **desativado por padrão**; o servidor retorna 503 ao primeiro registro enquanto estiver OFF. Desativar novamente bloqueia apenas **matrículas novas**, sem remover exigência PoP de installations já cadastradas.
- `agent_installation_enrollment_grants` é tabela com RLS, sem acesso de `anon`/`authenticated`, escrita e lida apenas por `service_role`. Primeira matrícula precisa de uma concessão para o `agent_id` ainda válida.
- Pareamento com código de uso único já aceito pelo servidor, efetivamente executado pelo Agent 1.0.4, emite grant de até 30 minutos quando a flag estiver ON. O Core v1.0.4 passa a reportar corretamente a versão no pareamento sem alterar o Core congelado da 1.0.3. Versão enviada pelo cliente **não é autoridade** independente do código validado.
- Agent existente 1.0.3 → 1.0.4 **não recebe grant automaticamente**: o rollout administrador precisa autorizar **aquele** `agent_id` via contexto autenticado do operador. Não habilitar grant para a organização inteira nem fazer `INSERT ... SELECT` massivo sem gate.
- Se o servidor estiver offline por mais de 30 minutos durante primeiro provisionamento, o Agent mantém chave privada local, faz retry e preserva vídeo/fila, mas a matrícula permanecerá pendente até nova concessão remota válida. **Criar e testar caminho de emissão/renovação autenticada pelo administrador antes da liberação geral**. Nenhuma matrícula nova deve voltar ao bearer após falhar assinatura.
- Chaves com algoritmo inválido (RSA, ECDSA etc.) devem ser rejeitadas **antes** de ocupar permanentemente a linha `agent_installation_keys`. Somente Ed25519/SPKI é aceito pelo contrato `pop-v1`.
- Mesmo com grant curto existe **risco residual de corrida** se um bearer antigo já estiver vazado e o atacante souber do rollout. O pareamento presencial/rotina administrada e o resgate de instalação continuam essenciais. Evitar propaganda de proteção 100% contra cópia.

Ordem: migração de schema em staging → backend com flag OFF → testes de API e grant por instalação → ativar flag no staging → matrícula + erro/retentativa/revogação → piloto de produção aprovado → liberação específica por Agent. Nunca aplicar alterações no Supabase ou Vercel automaticamente como parte da PR.

## A.4 — Recuperação de chave privada perdida (P0)

A recuperação **não reutiliza o grant da primeira matrícula**: depois de registrar uma chave, `authenticateAgent` exige PoP de todas as rotas existentes e não permite fallback para bearer. O endpoint dedicado `/api/agent/installation/recover` admite uma exceção de escopo estrito, apenas para substituir uma chave que o dispositivo já não consegue abrir.

**Autorização dupla exigida:** (1) owner/admin da organização autoriza no card do computador (confirmação explícita), criando `agent_installation_recovery_grants` com `agent_id`, `prior_key_id` autoritativo e validade máxima de 15 minutos; (2) o Agent apresenta o bearer já pareado **e** uma assinatura Ed25519 gerada pela nova chave no corpo de recuperação. Uma chave sem grant, grant para chave diferente, grant expirado, prova inválida ou substituição já consumida são recusados.

O banco altera `agent_installation_keys` por `rotate_agent_installation_key` (RPC SECURITY INVOKER exclusiva de service_role), em uma transação que faz compare-and-swap da chave atual e consome o grant. A API pode responder idempotentemente a um retry **somente** quando a chave nova já consta do banco e a requisição ainda comprova posse dela.

O Agent grava a nova identidade como `pendingInstallationRecovery` **sem apagar a antiga**. Se a API estiver OFF/sem grant/offline, repete mais tarde; somente depois de receber sucesso faz a promoção para `installationIdentity`, preservando token, agente, RTSP, filas, quadros e gravações. A recuperação usa um signer limitado àquela requisição, não muda o signer global antes da aprovação. Após sucesso, ativa PoP e refaz o bootstrap para recuperar a conexão das câmeras.

O procedimento permanece **desativado por padrão**, exigindo `AGENT_V104_INSTALLATION_RECOVERY_ENABLED=true` após QA staging, enquanto `AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED` controla apenas matrícula inicial. Em nenhuma hipótese abrir a rota de recuperação para endpoint comum, tornar anônima, ou permitir troca por token sem grant. **Risco residual:** se bearer já vazou e um atacante tentar a troca durante uma janela admin de 15 minutos, ainda há possibilidade de corrida; pareamento local e sinais de integridade adicionais são desejáveis antes de rollout geral.

**Gate de liberação:** testes PostgreSQL de ausência/expiração/consumo do grant e substituição atômica; teste de prova assinada com chave nova e de header ausente; caso de API indisponível, resposta perdida, reinício Windows/Linux, chave antiga não disponível, câmeras e evidências preservadas; revisão da ação de administração na UI e logs sanitizados. Testes unitários atuais **não** substituem QA da API publicada em staging nem ensaio real com câmeras.

## A.5 — Persistência crash-safe e estado do banco produtivo

Em 18/10/2026, o usuário autorizou testar diretamente no Supabase MonitorIA de produção (projeto `xwejfayeackbrilipgrj`), uma vez que não havia staging de banco disponível. A migration **aditiva** `20261018152120_agent_v104_installation_proof.sql` foi aplicada e registrada pelo Supabase. Confirmações: 4 tabelas, 2 RPCs `SECURITY INVOKER` acessíveis apenas por `service_role`, RLS ativo nas 4 tabelas; `anon`/`authenticated` não têm permissão. Os 20 Agents preexistentes permanecem registrados. Testes SQL no banco real foram executados **dentro de transação explícita com ROLLBACK**, validando ausência de autorização, recuperação permitida, recusa de replay e limpeza de nonce. Na checagem posterior, as quatro tabelas tinham zero linhas. Nenhuma instalação foi vinculada ou rotacionada.

**Novos testes para falha de disco:** no `agent/src/v104/recovery-state.ts`, `persistNewInstallationIdentity` e `persistPendingInstallationRecovery` constroem um NOVO objeto e só devolvem o estado após `saveConfig` concluir a escrita atômica. `service.config` só passa a receber esse novo objeto **após a gravação**. Se ocorrer ENOSPC, EIO, queda do processo ou falha de vault antes do ACK, a identidade anterior e todos os dados permanecem como antes; não se envia uma chave descartável ao servidor. Na recuperação após confirmação do servidor, `persistRecoveredInstallationIdentity` já preserva a `pendingInstallationRecovery` se a persistência falhar, permitindo retry com a mesma chave. Contratos automatizados simulam ENOSPC/EIO e preservação das câmeras, fila e bearer. **Só classificar esses novos testes como aprovados quando os Actions do mesmo HEAD estiverem verdes.**

**Bloqueio de rollout:** a instalação da migration **não ativa a PoP** nos computadores existentes. Não ligar `AGENT_V104_INSTALLATION_ENROLLMENT_ENABLED` nem `AGENT_V104_INSTALLATION_RECOVERY_ENABLED` antes do primeiro piloto, e não colocar `AGENT_RECOMMENDED_VERSION=1.0.4` nem trocar links públicos sem RC assinada, checks verdes e gate de rollback autorizado. O caso de uma chave já vinculada exige rollback coordenado no servidor: reinstalar 1.0.3 sem desativar a exigência PoP no backend **não funciona**, portanto a recuperação e a revogação por instalação devem ser testadas antes da distribuição.

## B. Resiliência do executável e distribuição (P1)

- Produzir artefatos 1.0.4 independentes de 1.0.3, com versões e URLs imutáveis. Usar `agent/src/index-v103.ts` **somente como baseline**, criando entrada/contrato 1.0.4 explícitos sem renomear binários antigos.
- Validar minificação/transformação de código apenas para o bundle **distribuído** do Agent; verificar via teste que IPC, FFmpeg, contratos de nomes, logs sanitizados e diagnósticos não quebram. `--bytecode` pode ser benchmark de desempenho, **não** fator de segurança. Evitar proteções anti-debug agressivas, que causam falso positivo ou atrapalham auditoria/antivírus.
- Windows: Authenticode com timestamp para executável, hosts e instalador, cadeia verificável e publicação somente de artefatos assinados. Microsoft Store continua com seu contrato por usuário/consentimento, sem NT service.
- Linux x64/arm64: publicar checksums SHA-256 e **manifesto assinado por chave de release que não esteja no repositório**, com verificação no instalador antes de instalar/atualizar; definir rotação de chave e distribuição segura da chave pública. Hash isolado no mesmo pacote não autentica a origem.
- Manter FFmpeg e bibliotecas de terceiros sob as obrigações atuais de licenciamento (incluindo LGPL, quando aplicável); não empacotar de forma que viole redistribuição/substituição.
- Validar supply chain: builds reprodutíveis quando possível, dependências fixadas, aprovação para release, permissões mínimas do workflow, proveniência do SHA, segredos exclusivamente no ambiente de assinatura.

## C. Salvaguardas de backend (P0)

- Auditar autorização por organização/agent/camera em toda rota, rate limiting, segredos e logs. Token vazado não deve permitir clonar instalação protegida. Revogação deve produzir resposta explícita e recuperar com novo pareamento; nunca criar trava irreversível local.
- Proibir debug/telemetria de payloads com RTSP, senha e IP privado; garantir que o cliente não receba segredos estratégicos, prompts proprietários, chaves de APIs de terceiros ou lógica de classificação reservada ao servidor.
- Reconhecer que alguém com acesso ao sistema executando localmente ainda pode observar tráfego autorizado e comportamento. Não descrever anti-cópia como proteção absoluta.

## Gates de validação antes de qualquer publicação

**G0 — revisão estática:** contrato threat model, inventário de endpoints, nenhuma credencial hardcoded, integração com autenticação existente e política de migration documentada.

**G1 — testes automatizados:** prova válida, ausente, incorreta, token sem prova, troca de payload, replay, timestamp, revogação, atualização, reparo, fluxo offline, isolamento A/B e idempotência de evidências.

**G2 — testes reais:** Windows 24/7, Store Desktop (instalação por usuário e consentimento), Linux x64/arm64; duas câmeras simultâneas; reboot; lock/unlock; falha e retorno de rede; upgrade 1.0.3 -> 1.0.4; 1.0.3 continua estável; RTSP/credenciais e vídeos preservados. Testes de antivírus/false-positive.

**G3 — rollout:** distribuição separada por canal, hashes/manifests/assinaturas verificadas, piloto com reversão testada, feedback do suporte, liberação gradual e aprovação explícita para merge, migration, release, Store e deploy.

## Não fazer neste Gate

- Não executar migrations/alterações no Supabase, Vercel, `main`, `staging`, releases ou Store sem aprovação explícita.
- Não bloquear cliente offline, suspender câmeras, apagar vídeos/fila, trocar IDs ou instalar monitor de ambiente invasivo.
- Não afirmar que `--minify`, `--bytecode`, checksum ou anti-debug isolados impedem extração.
- Não misturar esta atualização com o backlog de watchdog/recuperação/telemetria da 1.0.4 sem novo escopo e revalidação.

## Referências de implementação

- `src/lib/agent-auth.ts`: autenticação atual por bearer; ponto central a fortalecer.
- `app/api/agent/pair/route.ts`: registro do pareamento; preservar atomicidade.
- `app/api/agent/heartbeat/route.ts`: fingerprint atual opcional não equivale a prova criptográfica.
- `agent/src/api.ts`: transporte autenticado para adicionar prova nas requisições.
- `agent/src/secret-store.ts`, `agent/src/config.ts` e `agent/src/service.ts`: cofre e identidade local.
- `agent/src/index-v103.ts` e `.github/workflows/build-release-candidate-v103.yml`: baseline para versão própria v1.0.4.
- `docs/releases/MONITORIA-1.0.3-CONTRACT.md`: invariantes obrigatórias.

## Escopo explícito do piloto — 18/10/2026

A flag de matrícula sozinha não libera mais novas instalações. O backend exige também
`AGENT_V104_INSTALLATION_PILOT_AGENT_IDS`, lista de UUIDs de computadores separados
por vírgula. Lista ausente, vazia, com item inválido ou `*` bloqueia toda matrícula
nova. Não há opção de liberação global implícita.

O mesmo escopo é conferido na matrícula HTTP, na autorização administrativa e na
criação de grant após pareamento. Um computador novo recebe seu ID normalmente,
mas não recebe grant automático fora da lista; incluir seu ID e autorizar a
matrícula pelo card existente são passos posteriores do rollout autorizado.
O token e o pareamento continuam entregues mesmo fora do piloto.

Remover um ID da lista impede novas matrículas e concessões, mas NÃO revoga chaves
já registradas, NÃO desativa PoP e NÃO impede a confirmação assinada de matrícula
já aceita. Recuperação de chave mantém seu gate independente e grant por computador
vinculado à chave anterior; não depende da lista de matrícula, para não impedir o
reparo de instalações que já passaram pelo piloto.

Sequência antes de qualquer ativação autorizada:
1. RC assinada real validada, fingerprint confiável e certificados conferidos.
2. Backend publicado com ENROLLMENT/RECOVERY desligados e lista vazia.
3. Escolher um computador explicitamente autorizado e confirmar backup local,
   continuidade de eventos e métricas de fila/evidências. Não usar ausência de
   acontecimentos como prova isolada de falha.
4. Configurar somente seu UUID; habilitar matrícula e conceder janela curta.
5. Conferir matrícula, PoP/antirreplay e telemetria antes de ampliar a lista.
6. Interromper novas matrículas desligando a flag ou esvaziando a lista. Chaves já
   aceitas continuam exigindo PoP; voltar somente o binário à 1.0.3 não é rollback
   suficiente. Recuperação/revogação exige procedimento por instalação autorizado.

Esta preparação não configura envs nem ativa computadores. O workflow manual da RC
não consta na main inspecionada `96378e727c9df9b9fdebd3d37d66d62cb46fa39d`.
Registrar o workflow na branch padrão é alteração da main e exige autorização
específica. O conector GitHub desta sessão não oferece APIs de secrets/variables;
portanto as credenciais eSigner e Ed25519 NÃO foram confirmadas. Não solicitar
Run workflow enquanto esses requisitos continuarem pendentes.
