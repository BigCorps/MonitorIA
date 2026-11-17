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
- [ ] Definir `cloud_installations`/jobs/leases, relações exatas com `organization_id`, `site_id`, `agent_id`, `camera_id`; idempotência, quota e auditoria. Verificar schema real antes de criar migrations.
- [ ] Atualizar testes do contrato e compatibilidade com onboarding atual.

### P1 — Central de Conexões do operador (primeira entrega utilizável)
- [ ] Criar rota administrativa interna (auth.getUser, MFA/sessão conforme política, allowlist real de operador; nunca só `app_metadata` editável). Lista de pedidos, detalhes sem segredo, status real e ações `Qualificar`, `Preparar`, `Verificar imagem`, `Recuperar`, `Revogar`.
- [ ] Implantar **daemon provisionador de saída** na VM (polling autenticado ou fila assinada; **sem shell remoto por API, sem endpoint root público, sem SSH vindo do navegador**). Execução por allowlist fechada de operações e identidade de instalação vinculada ao pedido.
- [ ] Reutilizar lógica já homologada do `cloudctl.py`/MediaMTX/Agent com dry-run e diff, trava, limites por VM, staging e rollback por instalação. Não reiniciar aplicações de outros tenants.
- [ ] Segredos somente no cofre local da VM (ou entrega cifrada fim-a-fim para a VM), nunca banco em claro, URL em logs, browser telemetry, QueryString, argv/process list, GitHub ou e-mail.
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

## 5. Prompt de retomada para qualquer agente

> Continue o desenvolvimento de conexão em nuvem de `BigCorps/MonitorIA` conforme `docs/operations/CLOUD-SELF-SERVICE-HANDOFF.md`. Primeiro leia o HEAD da `main`, a PR #154 e as implementações existentes; não reimplemente dual-route, RPCs ou isolamento. Prioridade: P0/P1 — central administrativa + provisionador de saída, sem SSH pelo navegador, com segregação por tenant, segredos fora do banco e segurança de rede default-deny. Execute somente os testes necessários, preserve o piloto DataVirtua e os clientes já em produção. Faça commits numa branch/PR de escopo pequeno, sem merge para main antes de evidência e gates; peça operação manual apenas quando indispensável. Ao fim de cada rodada atualize o checklist e registre commit, testes, bloqueios e próximo comando exato neste arquivo.

## 6. Implementação em andamento (não confundir com produção)

- **Branch de trabalho:** `feature/cloud-operator-console-p1-20261117`; **[PR #159 DRAFT](https://github.com/BigCorps/MonitorIA/pull/159)** contra `main`.
- **Entregue na branch:** rota interna `/internal/cloud-connections` com a fila real em modo *somente leitura*; acesso passa pelo mesmo `principal(true)` da API administrativa (sessão, MFA no banco, e-mail confirmado e allowlist); nomes de organização/local, método, estado, agent/câmera e resumo; helper `src/cloud-assisted/operator-queue.ts` e `test/cloud-operator-queue.test.ts`.
- **Não entregue:** provisionamento remoto, operação na VM, integração de segredos, autosserviço, novos protocolos, migração Supabase, atualização de main do código. **Nenhuma ação do console cria serviços na VM.**
- **Validação pendente:** executar `npm run check` e `node --import tsx --test test/cloud-operator-queue.test.ts` no checkout dessa branch; testar acesso operador real, usuário externo, conta sem MFA, fallback quando DB indisponível. Não marcar como pronto antes disso.
- **Próxima tarefa exata para Codex/Work/Claude Code:** continuar a PR #159 implementando, em commits pequenos, primeiro testes de controle de acesso e ações de operador *sem SSH*, depois projetar worker de saída idempotente com allowlist fechada. Não introduzir credenciais ou execução de shell pela API Next.js. Evitar refazer front de onboarding existente; manter PR DRAFT até revisão e gates.

## 7. Diário de execução

| Data | Agente / entrega | Evidência | Pendência |
|---|---|---|---|
| 17/11/2026 | Potengi / piloto VM remoto | RTMP recebido, MediaMTX + Agent ativos, `discover found=1 connected=1`, imagem e heartbeat na API | Provisionamento ainda manual; perfil/entitlement e análise contínua não validados |
| 17/11/2026 | Documento de continuidade | Plano, código-fonte e gates registrados na main | Implementar P0/P1 |\n| 17/11/2026 | Central P1 read-only na PR #159 (DRAFT) | 4 arquivos adicionados em branch isolada, rota + helper + CSS + testes; sem build validada | Validar typecheck/testes e criar provisionador com segurança |

**Regras de manutenção:** não versionar segredos, IP privado de cliente, URL RTMP de câmera ou tokens; não marcar checkbox sem evidência; especificar sempre se a alteração está na branch, `main`, preview ou produção e se a VM foi modificada de fato.
