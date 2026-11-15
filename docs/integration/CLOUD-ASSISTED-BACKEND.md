# Onboarding assistido em nuvem — contrato v1

Atualização 15/11: o gateway do contrato do Claude, a qualificação administrativa e a exigência de imagem na prontidão estão em [CLOUD-ASSISTED-FRONTEND-INTEGRATION.md](CLOUD-ASSISTED-FRONTEND-INTEGRATION.md). Infraestrutura preparada e homologação real pendente: [runbook da VPS](../operations/CLOUD-ASSISTED-VPS-RUNBOOK.md). Os detalhes abaixo registram o lote inicial; as três migrations já foram aplicadas e reconciliadas, conforme [histórico](CLOUD-ASSISTED-MIGRATIONS.md).

Homologação pretendida: **16/11/2026**. Base: main `ffbf079211a658e76069b4b59979d498b4665ac4`.

Entrega segura deste lote: **solicitação assistida persistente, com fila real de operador**.
Não há provisionador remoto, VM configurada, conexão simulada, teste automático ou protocolo globalmente homologado. RTSP e RTMP são candidatos; cada instalação depende de prova técnica real. Não anunciar conexão disponível ao publicar apenas a API.

## Frontend

Autenticação por sessão Supabase existente. Todos os resultados são `private, no-store`.
POST exige `Origin` exatamente igual à origem da requisição; não aceita `Sec-Fetch-Site: cross-site`. Corpo JSON estrito, até 4096 bytes, sem campos extras. Nunca enviar usuário/senha/endereço de câmera, metadados livres ou arquivos de configuração.

| Operação                              | Contrato                                                                                                                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/onboarding/cloud-assisted`  | `{ok,capabilities,requests}`; até 50 solicitações recentes das organizações autorizadas por RLS                                                      |
| `POST /api/onboarding/cloud-assisted` | Header `Idempotency-Key: <UUID>`; `{siteId,mode,protocol}`; resposta 200 `{ok,receipt:{id,revision},capabilities}` tanto na criação quanto no replay |
| `GET /api/admin/cloud-assisted`       | Fila real para operador interno confirmado; até 100 registros por atualização crescente                                                              |
| `POST /api/admin/cloud-assisted/{id}` | Ação administrativa com `revision`; retorna `{ok,requestId,state,revision,cameraId}` e, no preparo, dados descritos abaixo                           |

`mode`: `cloud_assisted` (sem computador) ou `vms_assisted` (VMS). `protocol`: `rtsp`, `rtmp`, `other`. `local` consta em capabilities e continua no onboarding existente; não é enviado ao POST assistido. Modo de conexão é independente da modalidade de trial Standard/VIP.

Exemplo de solicitação, usando IDs reais obtidos do local autorizado:

```json
{ "siteId": "<UUID do local>", "mode": "cloud_assisted", "protocol": "rtsp" }
```

Reutilizar a mesma chave UUID para a mesma intenção e corpo. Uma chave é única por organização; corpo divergente retorna 409 `idempotency_conflict`. Outra chave para um local com solicitação ativa retorna 409 `active_request_exists`. Owner/admin podem solicitar; viewer somente lê. Não aceitar organizationId fornecido pelo browser: o servidor deriva a organização do local e verifica a associação atual no banco.

Cada item do GET tem `id,siteId,mode,protocol,state,revision,cameraId,createdAt,updatedAt,diagnostic:{code,assistanceRequired},readiness:{ready,checkedAt},entitlement:{monitoringAllowed,accessSource,reason}`. `siteId` é o local original do pedido; a câmera usa um **novo local dedicado à conexão**, retornado como `connectionSiteId` ao operador. A readiness é consultada de novo: perda de heartbeat/pareamento/perfil retorna `validando` mesmo que o estado persistido ainda seja `pronto`. Falha de leitura nunca concede prontidão ou entitlement. Recarregar o GET depois de qualquer POST; o receipt não promete conexão nem acesso comercial.

Labels sugeridos: aguardando → “Solicitação recebida”; diagnosticando → “Analisando a conexão”; conectando → “Preparando a conexão”; validando → “Conferindo o funcionamento”; pronto → “Conexão pronta”; incompativel → “Precisamos avaliar outra forma de conexão”. Não apresentar protocolo/endereço/Agent/erro cru ao cliente. Manter o caminho local disponível.

Estados de transporte: 400 corpo/chave inválidos; 401 sem sessão; 403 origem/permissão inválida; 404 solicitação administrativa ausente; 409 conflito de revisão/estado/vínculo; 503 serviço/schema indisponível. Não retornar mensagens cruas de Postgres ou Zod. Corpos inválidos e erros não são registrados.

## Operação administrativa

A sessão é verificada por `auth.getUser()`, e-mail confirmado e allowlist existente `MONITORIA_INTERNAL_OPERATOR_EMAILS`. Os RPCs são exclusivos de service_role; não existe papel de administrador autoatribuível por metadata ou parâmetro HTTP. Nenhuma alteração de variável foi feita neste lote.

Todas as ações exigem `revision` atual, incrementada atomicamente. Repetir revisão antiga retorna 409, inclusive após timeout; consultar a fila antes de repetir. Auditoria registra ator, ação, revisão e estado, sem credenciais. Fluxos:

1. `{"action":"diagnose","revision":0}`: aguardando → diagnosticando.
2. `{"action":"prepare","revision":1}`: diagnosticando/conectando → conectando. Somente RTSP/RTMP. Cria instalação e local **novos**, gera código de pareamento existente por local, válido 15 min. Retorna `installationId,connectionSiteId,expiresAt,pairingCode,provisioning`. O código aparece uma vez e somente ao operador. Novo prepare só é permitido com local dedicado vazio, revoga códigos ainda não usados e preserva instalação/local. Não reutilizar o código de um local do cliente nem transferir seu Agent.
3. Configurar runtime Linux isolado; parear usando `/api/agent/pair` existente; configurar credenciais exclusivamente na VM e usar o cadastro/validação local já existente. O bootstrap local é manual e sua compatibilidade com o binário publicado precisa ser comprovada; não chamar discovery do painel para a VM.
4. Após prova real, `bind`: exige `agentId,cameraId` e `verification:{isolatedRuntime:true,defaultDenyEgress:true,localSecrets:true,protocolProbePassed:true,reconnectPassed:true}`. Não há campo para URL/senha. Registra operador/data da atestação. Verifica Agent Linux criado pelo código daquela instalação, câmera pareada na mesma organização/local e mapping habilitado existente. Rejeita deslocar instalação local, câmera estrangeira, fingerprint divergente ou Agent/câmera já participantes de trial. Preserva os IDs; não cria perfil ou inventa sinal.
5. `{"action":"validate","revision":N}`: validando/pronto → pronto somente se a readiness canônica e o Agent exato passarem; senão validando. Atestação persistida e guard de discovery são obrigatórios. **Pronto é conexão técnica; monitoramento exige entitlement existente.**
6. `unsupported` aceita `reason`: `protocol_unsupported`, `network_unreachable`, `equipment_incompatible`, `assistance_required`. Pode sair de aguardando/diagnosticando/conectando/validando para incompativel. Não revoga câmera, token ou assinatura.
7. `retry` aceita incompativel/pronto/validando: com câmera retorna validando; com instalação sem vínculo retorna conectando; sem instalação retorna diagnosticando. Reutiliza registros. Após reconexão de rede com mesmo Agent/token, repetir validate. Troca de VM/Agent com perda de estado exige procedimento separado; este lote não faz reassociação nem limpa fraude.

Limites explícitos do piloto: uma solicitação/câmera ativa por local original (inclusive pronto), fila sem paginação além dos limites acima e sem notificação automática. Atendimento consulta a fila; não foi enviado e-mail/Slack. Para ampliar câmeras por instalação, elaborar extensão de contrato sem criar identidades descartáveis para testes gratuitos.

## VM, segredos e rede

O objeto `provisioning` é um plano declarativo **sem executor**. Antes de bind, o operador deve preparar usuário Linux, HOME/estado, namespace de rede e credenciais separados por instalação, sem volumes compartilhados nem rede do host; rootless, capabilities removidas, filesystem raiz somente leitura, limites de memória/processos/CPU. Aplicar isolamento do host de fato; diretórios separados não bastam.

- Instalação tem UUID gerado no servidor e nome de usuário derivado do UUID inteiro; não usar hostname/machine-id compartilhado como identidade antifraude.
- Guardar senha/config apenas no volume local privado (0700/0600), preferencialmente secret store local. Nunca colocar senha no Supabase, Vercel, variável de deploy, argumento de comando, histórico, stdout/stderr ou logs do FFmpeg. Configurar redaction/desabilitar logs de linhas de comando/URLs; confirmar isso na VM. O plano não instala essa proteção automaticamente.
- Firewall default-deny por namespace; permitir apenas IPs/portas públicos aprovados da câmera e destinos estritamente necessários do backend. Bloquear metadados cloud, host, bridge, redes de outras instalações e todas as faixas reservadas. RTSP piloto somente TCP, sem negociação de portas UDP arbitrárias; RTMP também exige probe real do binário e origem.
- `src/cloud-assisted/network.ts` fornece preflight: somente RTSP em 554/8554 ou RTMP em 1935, sem userinfo/query/fragment; valida **todos** os A/AAAA, rejeita conjunto misto, IP reservado/IPv6 mapped/NAT64/6to4/6bone. Retorna IPs numéricos aprovados, não URL com hostname. Suporta resolução injetada nos testes. O helper não abre conexão nem protege sozinho um processo externo.
- Usar destino numérico pinado e egress para o mesmo IP/porta. Não validar DNS e depois deixar FFmpeg resolver o hostname novamente. Desabilitar redirects, fallback de protocolo e fetches auxiliares. Refazer validação/pinning/allowlist em cada reconexão e mudança de DNS. Sem esses controles efetivos, manter solicitação em diagnóstico, sem bind.
- Discovery local aceita LAN e não é seguro nesse runtime. A migration bloqueia inserts/updates de `discovery_runs` para sites/Agents da nuvem, inclusive caminhos antigos. Se a tabela operacional ainda não existir, o guard não é criado e prepare/bind/validate falham fechados até instalar/verificar o guard. O cliente local mantém discovery normal. Recursos cloud só podem ser criados/alterados/excluídos pelo serviço; guards preservam organização/local/fingerprint e validam os dois lados do mapping. Emissão de pareamento por caminhos genéricos de cliente também é bloqueada para esses locais.

## Antifraude, continuidade e entitlements

Não alterar as funções de elegibilidade: usuário, organização, Agent, câmera e device continuam verificados. Antes do primeiro trial, bind atribui SHA-256 de namespace fixo + organização + UUID persistente da instalação, somente se não houver fingerprint divergente. Instalações de clientes diferentes na mesma VM recebem identidades diferentes; reconexões mantêm a identidade. Tentativa de sobrescrever/remover fingerprint falha no banco; heartbeat mantém o valor existente. Guards específicos impedem anexar recursos cloud a `trial_runs`/`trial_run_cameras` antes do bind verificado e da identidade estável, inclusive se o cliente disputar a inicialização com o operador. Nenhum endpoint cria trial, concede gratuidade, inicia relógio ou escreve pagamentos/assinaturas. Conferir credenciais/isolamento antes de oferecer o teste.

`camera_entitlements` continua autoritativo. Plano/assinatura não dependem da solicitação e a conversão usa a mesma câmera, profile, mapping e instalação. Não apagar estado ao expirar o trial; retenção comercial existente continua autoritativa.

## Migration e gate de homologação

Aplicada pelo conector e reconciliada: `supabase/migrations/20261115173306_cloud_assisted_onboarding.sql` (prefixo original20261114231034, SQL preservado). Adiciona tabelas, RPCs restritos e guards; não reescreve migrations antigas. Testada em banco descartável e depois aplicada pelo conector da conversa principal; esta preparação fez somente inspeção/reconciliação local, sem nova alteração produtiva.

Antes de liberar: conferir o histórico já aplicado sem reaplicar SQL, verificar grants/RLS/guards e schema operacional existente; testar sessão real frontend → API → banco e fila com dois clientes; executar VM com dois runtimes isolados e tentativas de acesso cruzado/metadados; testar câmera física RTSP e RTMP separadamente (conexão, evidência/perfil, restart/reconnect e logs sem segredo); testar trial explicitamente iniciado e conversão real no ambiente de teste. Sem esses resultados, em 16/11 oferecer apenas a solicitação assistida e diagnóstico humano, sem anunciar conexão pronta. Nenhum RTSP/RTMP foi homologado nesta execução.

Reversão antes de ativação: retirar chamadas do frontend. Com dados reais, preservar tabelas/instalações/câmeras/antifraude, revogar apenas acesso aos novos RPCs conforme aprovação; nunca resetar trials ou apagar estado para rollback.

## Validação reproduzível

Dependências do lockfile: `npm ci --ignore-scripts`. Runtime validado: Node 22.23.5.

```sh
npm run check
MONITORIA_TEST_DOCKER=true node --import tsx --test test/cloud-assisted*.test.ts test/trial-policy.test.ts test/trial-status.test.ts test/trial-results.test.ts test/agent-0102-repair-pairing.test.ts test/meeting-posto1-vm-support-pairing.test.ts test/robustness-gate2-discovery.test.ts
```

A suíte Docker é opt-in: cria e remove PostgreSQL 17 Alpine descartável, sem porta publicada, montagem de host ou acesso de produção. Testa doze sessões disputando chave idempotente e seis comandos disputando revisão. Sem `MONITORIA_TEST_DOCKER=true`, esse teste é marcado skipped; demais testes usam PGlite e as funções reais de readiness/pareamento/elegibilidade sobre fixture mínima, não uma cópia completa do catálogo de produção. Não substituem migração completa em homologação, advisors no projeto, teste de browser, VM e hardware reais. As áreas congeladas não foram alteradas; os testes de compatibilidade existentes apenas leem seus contratos.
