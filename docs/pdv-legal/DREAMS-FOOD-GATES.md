# MonitorIA — Conferência Inteligente / PDV Legal (Dreams Food)

> Atualização vigente: [validação autorizada Tablet Cloud](TABLETCLOUD-VALIDATION-2026-10-19.md). Autenticação, filial, dois MACs, vendas, detalhe, produto e cancelamento parcial confirmados. Produção continua OFF. Este documento preserva a investigação anterior.

> Estado vigente em 19/10/2026: [contrato oficial e resultado real](OFFICIAL-CONTRACT-2026-10-19.md).
> O restante preserva o histórico dos gates. Requisitos antigos de não autenticar, não consultar
> filiais e exigir credencial exclusiva não impedem as consultas de leitura explicitamente
> autorizadas pelo responsável nesta tarefa. As tentativas oficiais retornaram 401; portal confirmou Ideal Life 37766 e os dois MACs. Piloto segue OFF.

## Status em 15/10/2026
Branch: `feature/pdvlegal-conferencia-inteligente`; derivada da main, **não** da branch Avisos #33.
O cliente piloto é **Dreams Food**, filial **Ideal Life** (confirmada por Walmir e pelo técnico em 17/10/2026). **Código Ideal Life no licenciamento: 37766; confirmar campo correspondente na API.** Há referência à filial MANHATTHAN (37651), mas **não é a filial escolhida para o piloto**. A Ideal Life tem 2 terminais; seus `terminalId` ainda precisam ser confirmados.
Não usar o nome Rios Potengi como razão social; era uma referência à ocorrência/condomínio.
Pilotagem de **30 dias** é autorização comercial excepcional, NÃO o trial padrão de 24h/60min.
Não habilitar produção, credenciais, sync, IA adicional ou notificações automaticamente.
Configuração de credenciais exige **ambas** as flags `PDV_LEGAL_PILOT_CONFIG_ENABLED=true` e `PDV_LEGAL_PILOT_ORGANIZATION_ID=<UUID explícito da Dreams Food>`, mais `PDV_LEGAL_CREDENTIALS_KEY_B64` (chave aleatória de 32 bytes). Nenhuma flag ou segredo foi adicionado à Vercel.

## Correção do escopo de autenticação e filial — 17/10/2026

- Segundo o técnico que já integrou a API ao próprio aplicativo, **cada filial tem identificador próprio**, mas a **credencial/token API é da loja matriz**. Isto deve ser comprovado na demonstração/documentação: não criar uma exigência artificial de credencial independente por filial.
- Modelo da MonitorIA: **uma conexão/credencial lógica por conta autorizada**, com filtros explícitos e vínculos separados de filial, terminal e câmera; orçamento/rate limit tratado como compartilhado pela conta/token até o fornecedor definir o escopo oficial.
- Piloto = **Dreams Food / Ideal Life**; a filial Ideal Life tem **dois terminais**, exigindo `terminalId` próprio na configuração. O código `37651` é de **MANHATTHAN**, não deve ser enviado em requisições do piloto Ideal Life.
- O relato de tempo de disponibilização continua em torno de **90 segundos após pagamento**, medição preliminar, não garantia contratual.
- Próximo passo aceito pelo técnico: demonstração de integração do aplicativo dele. Confirmar origem da credencial, valor de `clientid`, cabeçalhos, corpo `POST /token`, filtro da filial, paginação, detalhe do cupom, controle de data/fuso e operação offline. **Não enviar nem registrar segredos em gravações, prints, chat ou repositório**.
- A credencial de matriz, mesmo exclusiva para integração, **não tem escopo somente leitura no fornecedor**. Bloquear operações e endpoints não permitidos no backend, limitar por autorização escrita às filiais autorizadas e não consultar dados fiscais/pessoais.

## Evidência da reunião de 19/10/2026 (gravação analisada; sem segredos)
- Tela E-TECH Copiloto demonstra cadastro de Código + Token e seleção de uma entre 6 filiais. A credencial principal pertence à matriz.
- Tela de licenciamento TabletCloud identifica Dreams Foods CD: código 31142 e Ideal Life: código 37766. São códigos no licenciamento; confirmar com Evando se 37766 é o parâmetro efetivo de filial na API PDV Legal (lojaId, codFilial ou outro).
- Em parte do vídeo o E-TECH mostra Green Plaza (37653) como filial ativa, não a Ideal Life. Não confundir com o piloto.
- A gravação NÃO demonstra corpo POST /token, clientid efetivo, requests/responses GET /v1/venda, paginação, detalhamento de venda, terminalId dos dois caixas Ideal Life ou autorização formal.
- A interface TabletCloud demonstra um serviço terceiro, diferente do Swagger de vendas PDV Legal. Nunca usar seu webhook/API como substituto automático do PDV Legal.
- Segurança: Token API e senha de serviço terceiro foram expostos nas mensagens/gravação. Solicitar rotação/reemissão, usar credencial exclusiva e segura, não copiar segredos para código, logs, GitHub, Vercel ou documentação. Confirmar autorização escrita Dreams Food.
- Todas as flags, migrations, filas, autenticação real e Avisos permanecem OFF; apenas documentação e códigos não secretos foram atualizados.
- Próximo material: Swagger JSON/Postman e exemplos sanitizados para POST /token, filtro filial/terminal, listagem/detalhe, 401/429, horário/offline; confirmar IDs dos dois terminais, horários e autorização.

## Fonte técnica do fornecedor (relato do integrador, requer Swagger e homologação)
- `POST /token`: client_credentials, Código + Token API; JWT + expires_in (~8h), header Bearer e `clientid`.
- `GET /v1/venda`: vendas por filial/período, paginação; detalhes exigem consulta separada.
- Nenhum webhook / carrinho ao vivo. Atraso observado até ~90s em amostra inicial.
- Limites observados ~2 req/s e janela de até 10 dias: **não** considerar oficiais.
- `vendaId + terminalId + filial` identificam uma venda; lojaId/codFilial precisam conciliação no Swagger.
- `dtAbertura`: minuto; `dtMovimento`, `dtCancelamento`, `dtRecebimento`: segundo.
- `isCancelado` na VENDA indica que ocorreu algum cancelamento e **não** a anulação da venda inteira.
- Item cancelado deve permanecer no histórico, inclusive motivo vazio e usuário "totem".
- `valorTotal=0` é candidato a desistência; nenhum status de pagamento definitivo está provado.
- `dtEstorno=0001-01-01` equivale a ausente.
- `codRef` é código usado no caixa: EAN bipado OU código interno digitado.
- Sincronização de relógio totem/câmera, offline, limites oficiais e autenticação exata pendentes. Enquanto o fuso explícito não estiver resolvido, a conciliação permanece inconclusiva; nunca assumir que um timestamp sem offset seja UTC.

## Segurança: credenciais do PDV têm poder amplo
A API NÃO limita credencial a leitura; jamais apresentar "somente leitura" como permissão do fornecedor.
A MonitorIA adotará allowlist local de **GET** somente para vendas, itens, produtos
e POST /token EXCLUSIVAMENTE para autenticar quando o contrato integral for homologado.
Não consultar /v1/filial; não consultar dados fiscais ou pessoais; não armazenar cliente
ou `numCartao`; jamais colocar credenciais no Agent 1.0.3, navegador, URL, logs,
código-fonte, Preview ou testes. Exigir autorização formal por escrito da Dreams Food
e, preferencialmente, credencial exclusiva. Registro de autorização não é controle de escopo.
Esta etapa cria apenas read-adapter e contrato: **não** faz chamada autenticada.

## Gates sequenciais, isolados dos Avisos
1. Contrato normalizado + whitelist + testes de exclusão de PII e sem escrita.
2. UI de Integrações: card em primeiro lugar, marcado "Em desenvolvimento" / "Piloto";
   credenciais apenas após gate com criptografia, RBAC, seleção inequívoca da organização,
   autorização escrita e ambiente testado. Não criar novos menus.
3. Câmera: associar filial, terminal e zona (editor de zonas já existente).
4. Visual: POC com vídeos anotados individualmente, não usar 1–4 frames do Agent como
   contagem definitiva. Sem Agent 1.0.4 isolado; não mudar `agent/**`.
5. Sync: POST /token validado; GET paginado, fila durável, janela sobreposta de vendas,
   revisita cancelamentos/estornos, taxa global distribuída <= limite homologado,
   401 single-flight e backoff, sem escrita no PDV.
6. Conciliação: associar sessão a transação unívoca (filial+terminal+horário + relógio),
   revisar humanos; nunca gerar acusação por resultado de IA.
7. Avisos: aproveitar central existente APÓS a fase #33 e gates de entrega aprovados.
   Sem envio ou consumo de créditos nesta branch.
8. QA e homologação: RLS, org A/B, multi-filiais, custos, telemetria sem segredos,
   falha offline/401/429, gravações, retenção e aprovação específica de merge + produção.

## Política de branches
Não alterar branch `feature/avisos-phase2-rules-credits-safe` / PR #33, nem `agent/**`,
OneSignal, financeiro, migrations existentes, env da Vercel ou Supabase em produção.
Criar Draft PR para análise. O primeiro gate **não cria nem renova credenciais**.

## Próximo lote implementado — OFF / PR #34

Entregue em código com testes sintéticos, sem integração externa:
- `src/pdv-legal/sync-plan.ts`: janelas por filial sobrepostas (24h), atraso inicial conservador de 180s, blocos inferiores a dez dias e checkpoint somente após sucesso completo.
- `src/pdv-legal/token-lease.ts`: cache por instância, renovação antecipada, single-flight local e retry único após 401. **Ainda não faz POST /token** sem contrato de body homologado.
- `src/pdv-legal/sync-batch.ts`: preparação paginada com callbacks injetados; checa filial/terminal/cupom, dedup, limites e minimiza PII. **Nenhuma requisição real, persistência ou avanço de checkpoint**.
- `src/pdv-legal/visual-crossings.ts`: contagem determinística de trajetórias ANOTADAS, incluindo devolução, passagem repetida, oclusões, confiança e dados inválidos. **Ainda não detecta produtos automaticamente no vídeo**.
- Os testes sintéticos não medem precisão real da contagem nas câmeras da Dreams Food.

### Gates impeditivos de ativação
1. Receber contrato Swagger/OpenAPI completo de POST /token, paginação e busca detalhada de GET /v1/venda.
2. Receber credencial exclusiva e autorização escrita da Dreams Food, identificador da filial piloto **Ideal Life** e os `terminalId` dos 2 terminais. Não usar 37651 (MANHATTHAN) como filial piloto.
3. Sincronizar relógios NTP/fuso de câmera e totem; medir desvio antes da conciliação visual.
4. Confirmar limite oficial da API, operação offline e tempo de disponibilização das vendas no cloud.
5. Implementar orçamento distribuído de requisições e fila durável de sincronização, com retentativas, leasing, backfill e persistência minimizada. Não adicionar cron sem autorização.
6. Desenvolver detector real de trajetórias de produtos a partir de vídeo, com experimentos anotados; validar sobreposições, itens idênticos, devoluções e desvios fora da área.
7. Integrar aos Avisos SOMENTE após homologação da PR #33, seus gates e autorização separada de entrega.
8. QA Standard/VIP e organizações A/B, privacidade, retenção, billing, PWA e Agent 1.0.3.

### Operação segura
Nunca configurar env/segredos nem executar migrations na produção automaticamente. O card não autoriza ativação; a migration permanece versionada e não aplicada. Não criar menus adicionais.

## Gate de persistência minimizada OFF (16/10/2026)

- Foi corrigida a função trigger da migration preparatória **não aplicada**; o SQL agora usa delimitadores válidos `$$`.
- Nova migration `20261016020000_pdv_legal_minimal_storage_off.sql` cria quatro tabelas privadas por privilégios e RLS: checkpoints pausados, lotes preparados, vendas normalizadas e itens normalizados. Nenhum worker/cron, coleta ou acesso real.
- `src/pdv-legal/storage-rows.ts` mapeia explicitamente apenas campos permitidos, rejeita datas sem timezone e não transmite DTO bruto, textos livres de cancelamento ou dados pessoais/fiscais/cartões.
- `src/pdv-legal/reconciliation.ts` deixa quantidades fracionárias (possível venda por peso) inconclusivas; nunca comparar diretamente quilos com embalagens.
- Teste PostgreSQL WASM roda ambas as migrations em **banco totalmente isolado**, confere RLS, privilégios de service_role, tenant no vínculo câmera/zona, FK de itens, status OFF e ausência de colunas pessoais. **Não equivale a restauração/paridade integral do banco Supabase.**
- Somente apos homologação com Swagger, autorização e credenciais da Dreams Food, relógios calibrados, fila durável com claim e limite global de requisições, retenção, QA e aprovação separada poderemos cogitar sync real.

## Gate de orçamento, trajetória por quadros e transação — OFF

- `20261016040000_pdv_legal_global_read_budget_off.sql`: cria orçamento distribuído por organização, default enabled=false e 1 req/segundo inicial. RPC `pdv_legal_try_reserve_read_slot` com `FOR UPDATE`, SECURITY INVOKER e EXECUTE exclusivo `service_role`. A reserva deve ocorrer para cada GET, inclusive retries, e nunca deve substituir a revisão do limite oficial.
- `src/pdv-legal/retry-policy.ts`: classificação de HTTP 429, 5xx, 401 e erros definitivos; decisões de backoff limitadas. Sem worker/scheduler, não agenda pedidos reais.
- `src/pdv-legal/frame-crossings.ts`: transforma detecções com `trackId`, coordenadas e confiança fornecidas por um **rastreador externo ainda não implementado/homologado** em passagens pela zona atual da câmera; sentido configurável. Exige quadros consecutivos; oclusão/baixa confiança tornam resultado inconclusivo. Não identifica automaticamente produtos em pixels.
- `20261016050000_pdv_legal_atomic_batch_off.sql`: função SQL `pdv_legal_commit_prepared_batch` para persistir cabeçalho, itens e checkpoint na mesma transação, substituindo itens antigos em reconsulta e fazendo rollback integral se um item falhar. Somente service_role, sem executor.
- Testes PostgreSQL isolados: default OFF, reserva única no intervalo, privilégios, rollback de cupom, reconsulta e checkpoint. Testes geométricos sintéticos não medem acurácia no vídeo real.

### Bloqueios que permanecem (nenhum alterado neste lote)
1. Credencial e autorização escrita Dreams Food; Swagger com parâmetros/corpo exatos de POST /token, GET vendas/detalhes/paginação e offline; limite oficial confirmado.
2. Identificador da filial piloto Ideal Life e os 2 `terminalId`, relógios/fuso da câmera e do totem, teste de campo com vídeos e notas de contagem.
3. Worker protegido por autorização explícita, fila durável com claim/lease, polling com janelas de rechecagem, checagem de completion e uso obrigatório do orçamento compartilhado.
4. Detector/rastreador real de produtos por vídeo com avaliação de precisão, custo, queda de quadros e oclusões. As interfaces por quadros são preparação, não substituem o detector.
5. Revisão cruzada de segurança, Supabase RLS, schema, recuperação offline, e homologação do Avisos da PR #33. Não habilitar notificação, cobrança, credencial, env ou produção.

**Política:** não criar novas seções/menus. Reusar Integrações, Câmeras e Avisos; Agent 1.0.3 intocado; PR #34 permanece Draft.

## Gate de fila durável e execução simulada — OFF

- Migration `20261016060000_pdv_legal_leased_sync_off.sql` adiciona leases por organização e filial, claim, renovação, liberação, retentativas enumeradas, máximo de quatro tentativas e commit condicionado ao lease atual.
- Ordem de processamento estrita: se lote anterior aguarda retry ou esgotou tentativas, nenhum lote posterior avança checkpoint. Falhas de payload/autorização e revisão humana exigem intervenção imediata.
- Worker anterior com token vencido não pode renovar, liberar nem persistir; o commit anterior sem fencing token é removido pela nova migration ainda NÃO aplicada.
- `src/pdv-legal/sync-iteration.ts` é executor mockável com gates explícitos, sem endpoint/cron/factory de credencial. Renova lease, reserva orçamento por GET e projeta cupom mínimo antes do commit.
- Testes PostgreSQL isolados cobrem fila OFF, isolamento de organizações, lease obsoleto, retry, bloqueio de lacunas e checkpoint; testes TS são sintéticos e não conectam o PDV.
- Pendente: Swagger de autenticação, credencial exclusiva e autorização escrita Dreams Food, terminalId, relógios calibrados, worker/contagem visual real e aprovação de migrations/ativação separada.
