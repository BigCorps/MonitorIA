# MonitorIA Cloud — plano executável e handoff entre agentes

> **Estado verificado em 17/11/2026 (America/Sao_Paulo).** Documento canônico de continuidade para ChatGPT, Codex, Work, Claude Code e operadores. **Não é autorização para publicar código sem os gates abaixo.** Fonte da verdade: GitHub `BigCorps/MonitorIA`. Atualize este documento ao fim de cada rodada, marcando alterações realmente implementadas e verificadas.

## 0. Objetivo e limites da decisão

**Objetivo comercial:** permitir que clientes sem computador na rede das câmeras solicitem e, para protocolos homologados, conectem as câmeras pela nuvem no onboarding com a menor assistência possível. **Objetivo operacional anterior ao autosserviço:** permitir que operador autorizado provisione e recupere várias instalações via painel, sem SSH recorrente. Não exigir comprar câmeras de todas as marcas; usar simuladores/protocolo e evidência dos clientes reais.

**Fora de escopo agora:** benchmark de capacidade com muitos clientes; abrir portas sem isolamento; quebrar onboarding local, Agent Windows, gravações, PDV ou cobrança; prometer compatibilidade universal, P2P arbitrário ou capacidade de 64 câmeras; ativar testes/planos automaticamente; aumentar custos de IA/armazenamento; mexer na VM separada da Dreams Foods/Emerson.

**Estratégia:** publicar código incremental na `main` **somente após** verificação de segurança e gates; em produção manter cada método desabilitado até sua homologação e aprovação. O caminho local continua prioritário e inalterado. O usuário autorizou trabalho no repositório e publicação de funções seguras, mas não autoriza vazamento de segredos, exposição de SSH, mudanças de cobrança, nem troca de Agent/serviços existentes sem confirmação operacional.

## 1. Estado real conhecido / não confundir com promessa de produto

### Produção web (já existente)
- `app/dashboard/first-run-setup.tsx`: escolha entre instalação local (padrão) e alternativa em nuvem.
- `app/dashboard/onboarding-dual-route/dual-route-chooser.tsx`, `cloud-assistant.tsx`: intake de equipamento, pedido, status e fallback WhatsApp.
- `app/api/onboarding/cloud-assisted/route.ts`: API autenticada de pedido/status.
- `app/api/admin/cloud-assisted/route.ts` e `[requestId]/route.ts`: fila e ações administrativas qualificadas; **não** executam provisionamento remoto.
- `src/cloud-assisted/{activation,contract,dual-route-gateway,provisioning,network}.ts`: flags, contratos e plano declarativo. `provisioning.ts` retorna **`manual_provisioning_required`**.
- Flags de produção verificadas na Vercel em 17/11: `MONITORIA_ONBOARDING_DUAL_ROUTE=true`, `MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED=true`, `MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED=true`. Isso habilita **solicitação assistida**, não autosserviço.
- Banco Supabase MonitorIA: projeto `xwejfayeackbrilipgrj`; tabelas/RPCs de cloud-assisted já existem. **Não reaplicar migrações históricas.**
- Último deployment de produção inspecionado: `READY`, commit `c4df0596217dad1fbaa12d448b44b67951324113`. Reconfirmar HEAD/deployment antes de alterar.

### Piloto DataVirtua (somente uma instalação real validada)
- VM específica: `vm-monitoria-cloud-01.vps.datavirtua.com.br`, Ubuntu 22.04, 8 vCPU / 12 GiB / 80 GiB; **não** é VM Dreams/Emerson.
- Instalação-piloto: `5f9eb4c2-d720-43b8-a29e-8d022db1d1a1`. Câmera Intelbras Mibo Potengi remota enviando RTMP Push para MediaMTX isolado, entregue como RTSP interno ao Agent. **Não documentar, imprimir ou versionar URL/token de publicação RTMP, credenciais ou caminho de stream.**
- Agent piloto v2 corrigido instalado, hash SHA-256 `782dd74064a8c6f92bc49f87e9f35b6acd0d2b867d45ba3e5f6c80fe4f147eab`; backup da v1 preservado. Branch `feature/cloud-assisted-rtmp-push-pilot`, draft PR [#154](https://github.com/BigCorps/MonitorIA/pull/154). Correções: `AF_NETLINK` para Agent isolado e descoberta manual RTSP no runtime override.
- Evidência: `runtime-ipc.py discover` retornou `{"ok":true,"found":1,"connected":1,"configuredTotal":1}`; câmera cadastrada no Supabase, imagem recebida e heartbeat online. **NÃO equivale a validar análise contínua**: câmera sem assinatura ativa nem perfil inteligente; não houve eventos de produção validados.
- Medição de 30 s (com transporte, não com análise): Agent 0,0063 vCPU / 38,7 MiB; MediaMTX 0,0121 vCPU / 21,2 MiB; recebimento 0,716 Mb/s; envio 0,023 Mb/s; RAM livre 10,79 GiB; disco livre 69,41 GiB. Não extrapolar em número de câmeras.
- `infra/cloud-assisted/{cloudctl.py,write-source.py,prepare-inventory.py,runtime-ipc.py,verify-installation.py}`: ferramentas de VM, com isolamento por instalação, nftables, systemd, inventário e segredos locais. O inventário de piloto limita a seis instalações, uma fonte por instalação, orçamento de disco 40 GiB. **Limite de software, não benchmark de capacidade.**
- `cloud_assisted_requests`: pedido não é sinônimo de instalação pronta; não associar câmera de uma organização a outra, nem inferir autorização por e-mail/metadata.

## 2. Ordem de entregas (trabalhar nessa ordem)

### P0 — Contrato e estados (sem abrir conexão não segura)
- [ ] Alinhar modelos de estado `requested -> queued -> provisioning -> waiting_for_video -> video_verified -> camera_registered -> waiting_for_profile_plan -> monitoring` + erros recuperáveis, sem substituir os estados públicos atuais antes de compatibilizar RPC.
- [ ] Adicionar inventário de capacidades por protocolo/modo: `available`, `assisted`, `unsupported`; nunca usar `homologatedProtocols` para declarar métodos não validados.
- [ ] *(Branch: `private.cloud_provisioner_jobs` + nonces, lease, idempotência, quota por VM e auditoria — migração **não aplicada**.)* Definir `cloud_installations`/jobs/leases, relações exatas com `organization_id`, `site_id`, `agent_id`, `camera_id`; idempotência, quota e auditoria. Verificar schema real antes de criar migrations.
- [ ] Atualizar testes do contrato e compatibilidade com onboarding atual.

### P1 — Central de Conexões do operador (primeira entrega utilizável)
- [ ] *(Branch PR #159: implementada com ações; falta homologar com operador real/MFA em Preview.)* Criar rota administrativa interna (auth.getUser, MFA/sessão conforme política, allowlist real de operador; nunca só `app_metadata` editável). Lista de pedidos, detalhes sem segredo, status real e ações `Qualificar`, `Preparar`, `Verificar imagem`, `Recuperar`, `Revogar`.
- [ ] *(Branch PR #159: `provisionerd.py` + unit systemd implementados e testados localmente; **não instalado na VM**.)* Implantar **daemon provisionador de saída** na VM (polling autenticado ou fila assinada; **sem shell remoto por API, sem endpoint root público, sem SSH vindo do navegador**). Execução por allowlist fechada de operações e identidade de instalação vinculada ao pedido.
- [ ] *(Branch: reutiliza `cloudctl.apply/runtime`, `write-source`, `runtime-ipc.CHILD` e `verify-installation` sem alterá-los; trava, limites e parada só do tenant; dry-run/diff ainda manual.)* Reutilizar lógica já homologada do `cloudctl.py`/MediaMTX/Agent com dry-run e diff, trava, limites por VM, staging e rollback por instalação. Não reiniciar aplicações de outros tenants.
- [ ] *(Branch: código de pareamento só em hash no banco e via TLS+MAC à VM; link RTMP cifrado ECDH→navegador; chave HMAC só na Vercel e na VM.)* Segredos somente no cofre local da VM (ou entrega cifrada fim-a-fim para a VM), nunca banco em claro, URL em logs, browser telemetry, QueryString, argv/process list, GitHub ou e-mail.
- [ ] Estado observado e auditável: `prepared`, `Agent online`, `media active`, `frame real`, `entitlement`, `profile`, `monitor running` claramente separados. Qualquer etapa falha = não promover artificialmente a `ready`.
- [ ] Uma instalação independente criada pelo painel sem SSH, sem tocar no piloto, é gate para seguir a P2.

### P2 — Autosserviço RTMP Push e RTSP remoto
- [ ] RTMP Push: gerar endpoint único de publicação com identificador imprevisível, expiração/rotação e escopo de um tenant; apresentar instruções por fabricante quando houver base confiável; observar publicação **real**, sem acesso de leitura público.
- [ ] RTSP pull: coleta de URL/usuário/senha apenas no caminho seguro, testes DNS/IP/porta e pinning contra SSRF/rebinding, não acessar rede privada/metadados/localhost; timeout e rate-limit; confirmar 1º frame e codec.
- [ ] ONVIF **somente** quando host realmente acessível na rede autorizada: obter perfis/RTSP sem fazer varredura ampla pela internet; ONVIF fora da LAN exige bridge/VPN ou acesso legitimamente roteável.
- [ ] Reusar APIs de cadastro e perfil existentes; **não** iniciar o relógio do trial sem confirmação do cliente; preservar regras de entitlement.
- [ ] E2E com publishers simulados + uma publicação real (Potengi) sem gerar custo de IA; garantia de que um tenant não lê outro.

### P3 — Compatibilidade ampliada sem promessas falsas
- [ ] Catalogar e testar adaptadores de ingest/normalização `MediaMTX` (base) e `go2rtc` opcional (sem substituir MediaMTX por padrão), verificando manutenção/licenças e riscos de protocolos proprietários.
- [ ] Presets de RTSP/canais para DVR/NVR e VMS, com confirmação do cliente. Detectar codecs e capacidade de *receber* vídeo sem depender de acesso especial ao fabricante.
- [ ] Candidatos HLS/SRT/WebRTC: habilitar apenas atrás de capability flag e políticas de rede após prova de ingesta real, autenticação e isolamento. Não anunciar `suportado` por apenas existir no MediaMTX.
- [ ] P2P fechado: tratar como `partner_integration_required`, nunca como suporte universal. Avaliar APIs oficiais Hikvision/Hik-Connect, Dahua/DoLynk, Tuya e outros quanto a credenciais, licença, custo de egress, direitos de servidor e extração de vídeo; fornecer alternativa RTMP/RTSP/VMS/bridge quando indisponível.

### P4 — Operação e escalabilidade (após primeiras instalações reais)
- [ ] Dashboard por VM de CPU, RAM, disco, rede, filas, heartbeat, publicação, reinícios e erros; seleção de VM por cotas + reserva; bloquear criação quando falta capacidade.
- [ ] Medir com clientes reais e análise autorizada, evitando inferências desnecessárias. Manter buffer circular local, retenção e armazenamento já definidos; **não** gravar streams completos em Supabase.
- [ ] Autosserviço somente quando P1/P2 estiverem estáveis, com limite por tenant, revogação e suporte de exceções.

## 3. Gates de segurança e de publicação (obrigatórios)

1. **Sem SSRF/escape**: URL fornecida pelo cliente nunca vira acesso genérico da VM; negar endereços privados/reservados, DNS misto, IPv6 inadequado, redirecionamentos, redirects de protocolo, portas não aprovadas e rebinding; pinagem no firewall + revalidação em reconexão.
2. **Isolamento**: usuário Linux, netns, volume e credenciais exclusivos; tráfego e leitura cruzada bloqueados; nenhuma chamada tenant pode administrar VM/host. Limites de CPU, RAM, tarefas, volume e conexões.
3. **Controle de acesso**: organização derivada de sessão/autorização RLS, operador interno verificado; comandos assinados, monotônicos/idempotentes, TTL curto, auditados; sem execução arbitrária, sem credenciais em POST de intake público.
4. **Recuperação**: etapas transacionais/reentrantes; falhas preservam instalações anteriores; rollback explícito; deploy/restart **somente** do tenant alvo; falha de probe não prova disponibilidade.
5. **Comercial**: sem alteração de plano, trial, cobrança, aviso ou política de IA; ativação do monitoramento respeita entitlement e perfil; acesso ao vídeo não equivale a monitorar.
6. **Validação mínima antes de main**: testes estáticos + unidade/integração de contrato, autorização e SSRF, simulação de RTMP/RTSP, prova 1ª imagem/reconexão, rollback e teste cross-tenant. Sem uma câmera de cada fabricante; a integração com hardware específico fica com etiqueta de não homologado.
7. **Entrega**: PR de escopo reduzido, diffs revisados, builds Vercel apenas quando necessários; ler erros de preview; sem alteração irreversível em produção. Flag por método/organização para rollout. Atualizar este arquivo com hash, PR, flag, testes e o que falta.

## 4. Locais de código / referências (ler antes de editar)

- [#154, piloto RTMP cloud](https://github.com/BigCorps/MonitorIA/pull/154) e branch `feature/cloud-assisted-rtmp-push-pilot`.
- `docs/operations/CLOUD-ASSISTED-VPS-RUNBOOK.md`
- `docs/integration/CLOUD-ASSISTED-BACKEND.md`
- `docs/integration/CLOUD-ASSISTED-FRONTEND-INTEGRATION.md`
- `src/cloud-assisted/{activation,contract,dual-route-gateway,network,provisioning}.ts`
- `app/api/onboarding/cloud-assisted/route.ts`
- `app/api/admin/cloud-assisted/{route.ts,[requestId]/route.ts}`
- `app/dashboard/first-run-setup.tsx` e `app/dashboard/onboarding-dual-route/*`
- `infra/cloud-assisted/*` na branch piloto, porque **nem tudo está mesclado na main**.
- `src/lib/camera-product-state-data.ts` e `src/camera/recovery-diagnosis.ts`: painel usa imagem/entitlement/perfil/monitor como sinais separados.
- `supabase/migrations/*cloud*assisted*`: conferir migrações aplicadas antes de editar dados.
- Provisionador (PR #159): `src/cloud-assisted/{provisioner-protocol,provisioner-server,sealed-link}.ts`, `app/api/internal/cloud-provisioner/{claim,complete}/route.ts`, `app/api/admin/cloud-assisted/[requestId]/provisioner/route.ts`, `app/internal/cloud-connections/*`, `infra/cloud-assisted/{provisionerd.py,monitoria-cloud-provisioner.service}`, `supabase/migrations/20261117202034_cloud_provisioner_jobs.sql` (não aplicada).

## 5. Prompt de retomada para qualquer agente

> Continue o desenvolvimento de conexão em nuvem de `BigCorps/MonitorIA` conforme `docs/operations/CLOUD-SELF-SERVICE-HANDOFF.md`. Primeiro leia o HEAD da `main`, a PR #154 e as implementações existentes; não reimplemente dual-route, RPCs ou isolamento. Prioridade: P0/P1 — central administrativa + provisionador de saída, sem SSH pelo navegador, com segregação por tenant, segredos fora do banco e segurança de rede default-deny. Execute somente os testes necessários, preserve o piloto DataVirtua e os clientes já em produção. Faça commits numa branch/PR de escopo pequeno, sem merge para main antes de evidência e gates; peça operação manual apenas quando indispensável. Ao fim de cada rodada atualize o checklist e registre commit, testes, bloqueios e próximo comando exato neste arquivo.

## 6. Implementação em andamento (não confundir com produção)

- **Branch:** `feature/cloud-operator-console-p1-20261117`; **[PR #159 DRAFT](https://github.com/BigCorps/MonitorIA/pull/159)**. Nada foi publicado na `main`, Preview, produção ou VM nesta rodada. Supabase/Vercel só foram **lidos**.
- **Infra do piloto sincronizada** da PR #154 (`caf0ecc`) em `infra/cloud-assisted` e `tests/cloud-assisted-infra`, byte a byte (é o código instalado na VM).

### 6.1 Arquitetura do provisionador (implementada na branch)

1. Operador (sessão + MFA + allowlist, `principal(true)`) clica na Central → `POST /api/admin/cloud-assisted/[id]/provisioner` com uma operação da allowlist fechada: `provision_rtmp_link`, `verify`, `start`, `stop`, `reveal_link`. Não existe campo de comando, caminho, URL ou credencial.
2. A Vercel monta um envelope canônico (`jobId`, `vmId`, `requestId`, `organizationId`, `installationId`, `createdBy`, `expectedRevision`, operação, TTL 15 min) e o **assina com HMAC** (`MONITORIA_CLOUD_PROVISIONER_SECRET`). A RPC `enqueue_cloud_provisioner_job` revalida pedido/organização/estado/revisão e grava sem segredos.
3. O daemon `provisionerd.py` (root, sem porta aberta) faz **polling HTTPS de saída** a cada ~20–30 s com HMAC (método, caminho, VM, horário ±60 s, nonce consumido no banco, hash do corpo). Sem redirecionamentos.
4. No claim, a Vercel confere assinatura + colunas = envelope, recheca o operador na allowlist e, para `provision`, executa a RPC `prepare` existente: gera o código de pareamento (só o hash vai ao banco) e entrega à VM com **MAC de entrega** sobre `installationId` + hash do código.
5. A VM reverifica tudo (assinatura, VM, validade, ledger anti-replay, MAC) e executa reaproveitando o piloto: `cloudctl.apply` (só **acrescenta** a instalação; recusa alterar/remover outras), `write-source.push_link_media_config` (link de caminho exato, criado uma única vez), `cloudctl.runtime` (só o target do tenant), `runtime-ipc.CHILD` (pareamento via stdin; descoberta com RTSP local), `verify-installation.py`.
6. Resultado sanitizado por esquema estrito (sem texto livre). O link RTMP só volta **cifrado** (ECDH P-256 + HKDF + AES-GCM) para a chave efêmera não exportável do navegador do operador.
7. **Proteções:** instalações em `protectedInstallations` (Potengi) aceitam só `verify`, e `verify` nunca reconfigura Agent legado/protegido; capacidade (≤ 6 instalações, ≥ 2 GiB RAM livre, carga < 70 %, ≥ 24 GiB disco) antes de criar; limites por tenant iguais ao piloto (Agent 1 vCPU/1 GiB, MediaMTX 0,5 vCPU/256 MiB, 128 tarefas, volume 4 GiB, firewall default-deny, ingresso RTMP limitado a 12 conexões/min); daemon limitado a 0,5 vCPU/256 MiB; fila serial por VM, um job ativo por pedido, até 10 na fila.
8. **Fluxo do operador:** Iniciar diagnóstico → (Qualificar RTMP) → Preparar na nuvem → Mostrar link da câmera (envia ao cliente) → cliente configura a câmera → Verificar imagem → Confirmar vínculo (só habilitado com evidências da VM; reconexão confirmada pelo operador) → Revalidar. Cobrança, trial e IA **não** são alterados; o vínculo usa a RPC `bind` existente.

### 6.2 Testes executados nesta rodada (17/11/2026, checkout local, sem build)

| Comando | Resultado |
|---|---|
| `npm run check` | OK (typecheck limpo) |
| `node --import tsx --test test/cloud-assisted*.test.ts test/cloud-operator-queue.test.ts test/cloud-provisioner-*.test.ts test/onboarding-dual-route.test.ts` | 82 testes: 81 ok, 1 pulado (concorrência exige Docker), 0 falhas (após 6.5) |
| `python3 -m unittest discover -s tests/cloud-assisted-infra` | 38 ok (após 6.5) |
| `test/cloud-provisioner-jobs-sql.test.ts` | migração em Postgres real (PGlite): idempotência, fila serial, anti-replay, job abandonado, `resolved_protocol`, negação fora do `service_role` |
| `test/cloud-provisioner-sealed-link.test.ts` | interop Python (cifra) → WebCrypto (decifra); job/chave errados falham |

Revisão independente (agente separado) sem achados altos; os 5 médios e 8 baixos foram corrigidos no commit `3db110e`.

### 6.3 Bloqueios (exigem aprovação explícita do responsável)

1. **CONCLUÍDO 17/11/2026:** migração `supabase/migrations/20261117202034_cloud_provisioner_jobs.sql` aplicada no projeto `xwejfayeackbrilipgrj` com o identificador registrado `20261117202034` (tool Supabase atribuiu uma versão distinta do arquivo original). Tabelas privadas `cloud_provisioner_jobs`, `cloud_provisioner_nonces` criadas sem registros iniciais; 6 RPCs públicas com EXECUTE só para `service_role`; RLS ligado, anon/autenticado sem leitura/execução. Não reaplicar.
2. **Variáveis na Vercel, primeiro só Preview:** `MONITORIA_CLOUD_PROVISIONER_ENABLED=true`, `MONITORIA_CLOUD_PROVISIONER_VM_ID=datavirtua-01`, `MONITORIA_CLOUD_PROVISIONER_SECRET=<gerado na VM, passo 3 abaixo>`. Sem elas tudo responde 404 e a Central esconde as ações de VM.
3. **Instalação única do daemon na VM** (última ação por SSH; depois, novos clientes são conectados pelo painel).
4. Preview tem proteção SSO: o daemon só fala com Preview `monitoria-*-ithiels-projects.vercel.app` usando o segredo de bypass da Vercel em arquivo root 0600. O Agent continua pareando contra `https://monitoria.cam` (mesmo banco).
5. **CONCLUÍDO — dependência criptográfica identificada na VM em 17/11/2026:** Python `3.10.12`, `cryptography 3.4.8`. Nenhuma instalação de pacote necessária para este pré-requisito; validar a operação de cifragem no ensaio de Preview (a consulta de versão, sozinha, não é teste de ECDH/AES-GCM ponta a ponta).

### 6.4 Ativação na VM — um comando por vez (somente após 6.3.1 e 6.3.2)

Executar via sessão administrativa já homologada (`sudo`). Conferir a saída de cada passo antes do seguinte. Nenhum passo reinicia tenants existentes.

1. **CONCLUÍDO — somente leitura:** comando `python3 -c "import sys, cryptography; print(sys.version.split()[0], cryptography.__version__)"` retornou `3.10.12 3.4.8`. Não atualizar bibliotecas nem executar `pip` por enquanto.
2. **CONCLUÍDO pelo operador na DataVirtua em 17/11/2026 (somente leitura).** `ExecStart` da Potengi aponta para `/opt/monitoria-cloud/pilots/5f9eb4c2-d720-43b8-a29e-8d022db1d1a1/monitoria-agent`. SHA-256 do binário do piloto: `782dd74064a8c6f92bc49f87e9f35b6acd0d2b867d45ba3e5f6c80fe4f147eab` (**corresponde à allowlist**). SHA-256 do binário oficial em `/opt/monitoria-cloud/agent-1.0.6/monitoria-agent`: `71feb1305751bb6e6e296ef6ca583aaa49f31f6ff3ffd79a59fdb861718eb957` (**não corresponde**, não reutilizar no runtime pinado). Nenhum serviço foi alterado.
3. Do checkout Windows aprovado, copiar para o home do admin (scp): **apenas os scripts** `infra/cloud-assisted/{cloudctl.py,stage-artifacts.py,provisionerd.py,monitoria-cloud-provisioner.service}`. **Não é necessário baixar/copiar o binário de um release privado:** o arquivo íntegro já está no diretório piloto da VM (passo 2). Depois: `sudo install -m 0700 ~/cloudctl.py ~/stage-artifacts.py ~/provisionerd.py /usr/local/lib/monitoria-cloud/ && sudo install -m 0644 ~/monitoria-cloud-provisioner.service /etc/systemd/system/monitoria-cloud-provisioner.service`. O `cloudctl.py` novo gera **bytes idênticos** para a Potengi e demais linhas sem `agentRuntime` (teste golden contra o blob do piloto); nenhum serviço é reiniciado.
4. Preparar o executável fixado, em diretório próprio e imutável (não toca `agent-1.0.6` nem o piloto): `sudo python3 /usr/local/lib/monitoria-cloud/stage-artifacts.py --cloud-agent-runtime cloud-link-782dd740 --cloud-agent /opt/monitoria-cloud/pilots/5f9eb4c2-d720-43b8-a29e-8d022db1d1a1/monitoria-agent`. O script verifica o SHA-256 antes de copiar. **Só executar depois de aprovar/aplicar a migração e configurar o Preview, conforme seção 6.3.**
5. `sudo sh -c 'umask 077; python3 -c "import secrets; print(secrets.token_urlsafe(32))" > /etc/monitoria-cloud/provisioner.key'` — copiar o valor (`sudo cat`) **direto** para a Vercel; nunca em chat/e-mail.
6. `sudo sh -c 'umask 077; echo "{\"vmId\":\"datavirtua-01\",\"protectedInstallations\":[\"5f9eb4c2-d720-43b8-a29e-8d022db1d1a1\"]}" > /etc/monitoria-cloud/provisioner.json'` (para Preview, acrescentar `"apiBase":"https://<preview>"` e gravar o bypass em `/etc/monitoria-cloud/vercel-preview-bypass.key` 0600).
7. Teste sem fila: `sudo python3 -I /usr/local/lib/monitoria-cloud/provisionerd.py --once`
8. `sudo systemctl daemon-reload && sudo systemctl enable --now monitoria-cloud-provisioner.service`
- **Reversão:** `sudo systemctl disable --now monitoria-cloud-provisioner.service` (não afeta nenhum tenant). Desligar `MONITORIA_CLOUD_PROVISIONER_ENABLED` na Vercel interrompe tudo pelo lado do servidor.
- O inventário criado pelo daemon fica em `/etc/monitoria-cloud/inventory.json`. `/root/cloud-inventory.json` pode ficar desatualizado: as ferramentas manuais recusam remover o novo tenant (`customer_removal_requires_rollback`); regerar a partir do inventário vigente antes de uso manual.

### 6.5 Bloqueios investigados antes da homologação (17/11/2026)

**1. Agent das novas instalações — era bloqueio real, corrigido (`576ab1b`).**
- Antes: `cloudctl.py` gerava `ExecStart=/opt/monitoria-cloud/agent-1.0.6/monitoria-agent` para todo tenant e `stage-artifacts.py` só aceitava o tar oficial (`13dce23…`). O runtime v1.0.2 do 1.0.6 oficial **ignora `manualRtspUrl`** (correção `9a395b6` da PR #154), então uma instalação nova reportaria zero câmeras. A troca para o piloto v2 da Potengi não é versionada: o repositório não garantia o executável corrigido.
- Agora: allowlist `cloudctl.AGENT_RUNTIMES` com `cloud-link-782dd740` → `/opt/monitoria-cloud/agent-cloud-link-782dd740/monitoria-agent`, SHA-256 `782dd74064a8c6f92bc49f87e9f35b6acd0d2b867d45ba3e5f6c80fe4f147eab` fixado. O daemon grava `agentRuntime` em toda linha nova. Ele recusa com `agent_artifact_unavailable` **antes** de qualquer mudança se o arquivo não existir, não for do root, for gravável por terceiros ou tiver outro hash. `cloudctl runtime` faz a mesma checagem antes de iniciar. FFmpeg/FFprobe/libs continuam vindo do diretório oficial.
- Potengi preservada: linhas sem `agentRuntime` geram unidades **byte a byte iguais** às do `cloudctl.py` do piloto (teste golden). O diretório `agent-1.0.6` nunca é escrito. `stage-artifacts --cloud-agent-runtime` instala o binário em diretório próprio e imutável, com recibo.
- Pendente na VM (somente leitura, passo 6.4.2): confirmar qual executável/hash a Potengi usa hoje. Os releases privados de piloto são rascunhos e não puderam ser consultados pela API; a identidade de confiança é o hash registrado neste documento.

**2. Identificação da câmera — era bloqueio real, corrigido (`65c8971`).**
- Antes: "Confirmar vínculo" exigia o `cameraId` vindo de `connectedCameraIds`, que veio `[]` no piloto (`found=1`, `connected=1`).
- Agora: a RPC `cloud_assisted_binding_candidate` (`service_role`, na migração ainda não aplicada) obtém o UUID real com as **mesmas condições da ação `bind`**: organização do pedido, site dedicado da instalação, Agent Linux que consumiu o código de pareamento desta instalação e câmera `paired` habilitada para esse Agent. Ela só devolve IDs com exatamente uma câmera; com nenhuma ou mais de uma, devolve o motivo sem UUID. A rota `GET` do operador (MFA + allowlist) inclui o candidato validado por esquema. `bindingReadiness` usa só os IDs do banco, exige evidências da VM e bloqueia se a VM divergir.
- Conferência só-leitura na produção para a Potengi: pedido `conectando`, **1** Agent pareado pelo código da instalação e **1** câmera candidata. A RPC devolveria `ready` com o UUID real. Nenhum dado foi alterado.

**Testes de regressão adicionados:** `PinnedAgentRuntimeTests` e `PilotRenderCompatibilityTests` (infra), `PinnedAgentProvisionTests` (daemon), `test/cloud-provisioner-binding-candidate.test.ts` (SQL real com iscas: outra organização, Agent local do site original, câmera sem vínculo, vínculo desabilitado, não pareada; candidato aceito pelo `bind` existente) e `test/cloud-provisioner-binding-readiness.test.ts` (retorno real do piloto).

Nenhuma migração executada, daemon não instalado, nenhum serviço da VM alterado.

**Validação adicional em VM (17/11/2026):** operador confirmou em shell os dois SHA-256; o executável corrigido já está na VM e pode ser copiado de forma imutável para novas instalações, sem releases privados ou alteração da Potengi. A versão oficial tem hash distinto e não pode ser usada para o perfil `cloud-link-782dd740`.

### 6.5.1 Vercel/Supabase após aprovação (17/11/2026)

- Supabase **APLICADO**: migração registrada como versão `20261117202034`; fila `private.cloud_provisioner_jobs` e nonces privados criados vazios, RLS habilitada; 6 funções expostas somente a `service_role` (sem EXECUTE de anon/authenticated). Não reaplicar.
- Na Vercel, variáveis `MONITORIA_ONBOARDING_DUAL_ROUTE=true`, `MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED=true`, `MONITORIA_CLOUD_PROVISIONER_ENABLED=true`, `MONITORIA_CLOUD_PROVISIONER_VM_ID=datavirtua-01` e `MONITORIA_CLOUD_PROVISIONER_SECRET` Sensitive foram verificadas **somente no Preview da branch** `feature/cloud-operator-console-p1-20261117` (a última destas com escopo adequado).
- Preview `https://monitoria-g7zmzygm2-ithiels-projects.vercel.app` compilado depois da configuração e `READY` no commit `2cffda1`. Proteção SSO continua ligada.
- A mesma `MONITORIA_CLOUD_PROVISIONER_SECRET` Sensitive foi criada também no target **Production** pelo operador. O responsável autorizou continuar **sem excluir essa entrada agora**. **Importante**: a produção usa `main` `4ca0e3d` e não tem a flag `MONITORIA_CLOUD_PROVISIONER_ENABLED` de produção; a existência isolada do segredo não ativa o provisionador. Recomendar remover escopo excedente mais tarde; **nunca ativar a flag em Production sem aprovação/homologação**.
- Chave HMAC já criada na VM em `/etc/monitoria-cloud/provisioner.key` (0600); operador informou ter registrado seu valor diretamente na Vercel. **Não** imprimir, copiar ao chat ou anexar esse segredo.
- Ainda pendente: gerar ou escolher bypass de automação em Vercel Settings → Deployment Protection → Protection Bypass for Automation e digitá-lo **somente no terminal VM** (arquivo `/etc/monitoria-cloud/vercel-preview-bypass.key`, root 0600). Esse bypass destrava o acesso HTTPS do daemon ao Preview protegido; não usar no browser de cliente ou armazenar no Git.
- Os scripts da PR #159 **não foram copiados para a VM nem iniciados** por esta sessão. Antes de instalar, transportar a partir de um checkout autenticado da branch os arquivos `cloudctl.py`, `stage-artifacts.py`, `provisionerd.py`, `monitoria-cloud-provisioner.service`, verificar o destino e preservar a Potengi. Não assumir que a VM tem acesso ao repo privado.
- Depois do bypass/arquivos, configurar `provisioner.json` com `vmId=datavirtua-01`, `apiBase=https://monitoria-g7zmzygm2-ithiels-projects.vercel.app` e `protectedInstallations=['5f9eb4c2-d720-43b8-a29e-8d022db1d1a1']`. Fazer `--once` sem jobs antes de `systemctl enable --now`. Não testar a operação com o piloto protegido.

### 6.6 Próxima tarefa exata

Próximo passo condicionado a aprovação: configurar as variáveis **só no Preview** da branch, instalar o daemon (6.4) apontando para o Preview e homologar o gate da P1: **um pedido RTMP de teste conectado pelo painel sem SSH**, sem alterar a Potengi (conferir `systemctl status` dela antes/depois) e sem cruzar tenants. Testar também: usuário não operador e conta sem MFA (404/403), VM desligada (jobs expiram sem travar), `stop`/`start` só do tenant de teste. Só depois propor merge.

## 7. Diário de execução

| Data | Agente / entrega | Evidência | Pendência |
|---|---|---|---|
| 17/11/2026 | Potengi / piloto VM remoto | RTMP recebido, MediaMTX + Agent ativos, `discover found=1 connected=1`, imagem e heartbeat na API | Provisionamento ainda manual; perfil/entitlement e análise contínua não validados |
| 17/11/2026 | Documento de continuidade | Plano, código-fonte e gates registrados na main | Implementar P0/P1 |
| 17/11/2026 | Central P1 read-only na PR #159 (DRAFT) | 4 arquivos adicionados em branch isolada, rota + helper + CSS + testes; sem build validada | Validar typecheck/testes e criar provisionador com segurança |
| 17/11/2026 | Supabase — migração aplicada | `cloud_provisioner_jobs` versão `20261117202034` no banco; RLS, grants e 6 RPCs checadas; fila zerada. Nenhuma ativação do daemon ou Vercel | Validar Preview e VM; não reaplicar migração |\n| 17/11/2026 | Claude Code / Central validada + provisionador de saída (PR #159, branch) | `npm run check` OK; 77/78 TS (1 pulado: Docker); 30/30 Python; SQL em PGlite; revisão independente corrigida (`3db110e`). Commits `71b72b4`…`37085b8` + merge da main | Aprovar migração e variáveis Preview; instalar daemon (6.4); homologar 1 cliente pelo painel |
| 17/11/2026 | Claude Code / bloqueios pré-homologação (PR #159, branch) | Agent fixado `cloud-link-782dd740` para novos tenants (`576ab1b`); UUID da câmera pelo banco (`65c8971`); `npm run check` OK; 81/82 TS (1 pulado: Docker); 38/38 Python; Potengi: 1 Agent e 1 câmera candidata (consulta só-leitura) | 6.4.2 (leitura) na VM; aprovar migração/variáveis; instalar daemon |

**Regras de manutenção:** não versionar segredos, IP privado de cliente, URL RTMP de câmera ou tokens; não marcar checkbox sem evidência; especificar sempre se a alteração está na branch, `main`, preview ou produção e se a VM foi modificada de fato.


### 6.7 Achado em produção durante homologação: vídeos sem segmentos e volume insuficiente (18/11/2026)

- **Diagnóstico confirmado:** Mercado Teste / Freezer Potengi (instalação `84aa57cf-47d3-4fa0-8d93-1decc76e4128`) gerou eventos e imagens, mas os `preserved_clip` falharam. `clip_generation_requests.error_message`: “A timeline local não possui segmentos para este acontecimento”. Telemetria da instalação: `disk_free_bytes=4064796672` (~3,79 GiB), `videoBudgetBytes=0`, `videoCaptureSuspended=true`, `clipsSentTotal=0`, `storageHealthV103=critical`. Não é erro de reprodução na interface.
- **Causa no código:** `provisionerd.build_link_row` criava volumes de 4 GiB; `agent/src/v102/disk-budget.ts` conserva `MIN_FREE_RESERVE_BYTES=4 GiB` e guarda a timeline somente com ao menos 6 GiB livres. Volumes de 4 GiB resultam em poda permanente da timeline e vídeo indisponível, mesmo com uma única câmera.
- **Correção de novas instalações:** padrão `storageGiB=7`, preservando orçamento total `<=40 GiB` da VM e as reservas do Agent. `build_link_row` e teste de regressão foram ajustados nesta PR. O provisionador em execução na VM **AINDA USA A VERSÃO INSTALADA (4 GiB)** até atualização controlada do script; o commit **não** altera VM nem a instalação existente. Não liberar novos clientes até instalar a versão verificada.
- **Instalação existente:** NÃO alterar tamanho de imagem/disco em execução nem editar `inventory.json` diretamente: `cloudctl.apply` recusa redimensionamento de volume existente e a unidade de mount só pode ser alterada em procedimento controlado. Validar espaço livre real no host e saúde/montagem da imagem; planejar parada apenas da instalação Mercado Teste, expansão ext4/loop em procedimento reversível, preservando a fila; reiniciar só seu target, confirmar `videoBudgetBytes>0` e um novo clipe `ready`. A Potengi deve permanecer ativa; não apagar imagens ou clipes existentes.
- **Alerta comercial:** em `main`, suprimido alerta de disco dos Agents cloud nas telas do cliente (telemetria de segurança continua no DB), e reduzidas abas administrativas durante o trial. A infraestrutura VM precisa de monitoramento interno separado e capacidade revisada para clientes reais.
- **Não prometer clipes recuperáveis:** segmentos dos vídeos que falharam podem já ter sido descartados pelo orçamento zero. A comprovação deve ser com acontecimentos novos depois da correção, sem gerar eventos artificiais.
