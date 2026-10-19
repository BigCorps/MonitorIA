# PDV Legal / Tablet Cloud — validação autorizada, 19/10/2026

## Estado vigente

O responsável autorizou explicitamente consultas de vendas, itens e produtos da Ideal Life
pela API Tablet Cloud e adaptação da PR #34. Esta autorização substitui a proibição anterior
de usar esse provedor **somente neste escopo**. Não autoriza merge, migrations, configuração
de produção, sincronização recorrente ou Avisos. O relato anterior de 401 em api.pdvlegal
permanece histórico; **o bloqueio de autenticação para as consultas agora está resolvido**.

## Resultados reais de leitura

| Validação | Evidência |
|---|---|
| Autenticação | POST https://api.tabletcloud.com.br/token: HTTP 200 |
| Grant | `password`, usuário/senha de integração + Código e Token API da empresa |
| Validade | Resposta real `expires_in=43199` (~12 h); não presumir 6 h descritas na home |
| Autorização de GET | `Authorization: Bearer`; consultas funcionaram sem `clientid` |
| Filial | GET /filial/get: 6 filiais disponíveis; projeção somente de código/nome da Ideal Life, **37766** |
| Vendas atuais | Página restrita a 37766, 19/10: 8 registros e ambos os MACs |
| Terminal LIFE | **8CFE728B0857**, confirmado em resposta de venda e no portal |
| Terminal IDEAL | **FC77706E2048**, confirmado em resposta de venda e no portal |
| Detalhes | GET /cupom/getByMac para uma venda de cada terminal: HTTP 200, itens/quantidades/pagamento/horários |
| Produto | GET /produtos/get de um produto observado no cupom: HTTP 200; código/referência/unidade UN |
| Cancelamento | Uma página (máximo 100 registros) de 18/10 para encontrar amostra; 8 resumos com cancelamento nessa página; nenhum backfill ou consulta de páginas adicionais |
| Detalhe cancelado | HTTP 200; 5 linhas, 2 mantidas e 3 canceladas, com pagamento registrado e horários por item |

Não confundir contagens das amostras com total do dia. A página de ontem não foi percorrida
integralmente. Nenhuma venda de outra filial foi requisitada. Nenhum cadastro de cliente,
cartão, CPF, endpoint fiscal ou operação de escrita foi consultado. DTOs de cupom e filial
contêm campos excessivos na resposta do fornecedor; foram descartados imediatamente,
sem persistir DTO bruto ou reproduzir segredos em código, documentação ou logs.

## Contrato efetivo

- POST `/token`, `application/x-www-form-urlencoded`: `grant_type=password`, `username`,
  `password`, `client_id` (matriz), `client_secret` (Token API da empresa).
- Resposta: `access_token`, `token_type=bearer`, `expires_in`. Adaptador aceita expiração
  numérica ou string estritamente numérica; usa o prazo recebido.
- GET `/filial/get`: lista; retornar apenas `codigo` e `nome` das filiais autorizadas.
  A resposta inclui dados fiscais e chaves: nunca encaminhar o objeto ao navegador.
- GET `/cupom/get/{offset}/{dataInicial}/{datafinal}/{filiais}`: `offset` é número da página;
  página 1 funcionou; no máximo 100 registros/página. Filiais são códigos separados por vírgula
  no contrato, mas nosso adaptador permite **uma única filial explicitamente autorizada**.
- Datas no path são codificadas; parâmetros de consulta da API `/v1/venda` NÃO são reutilizados.
- Resposta: `current_page`, `total_pages`, `total_records`, `total_on_this_page`, `data`.
- GET `/cupom/getByMac/{VendaId}/{CodFilial}/{MacTerminal}`: detalhe composto validado
  antes da projeção; MAC de 12 hexadecimais normalizado para maiúsculas.
- GET `/produtos/get/{id}`: somente identificadores de produto previamente observados em
  itens de uma venda autorizada; não varrer catálogo ou consultar produtos de outra filial.

Campos nativos do cupom são `venda_id`, `loja_id`, `terminal_id`, `valortotal`,
`iscancelado`, `isestornado`, `dtabertura`, `dtrecebimento`, `dtestorno`.
Itens: `codproduto`, `codigoVenda`, `quantidade`, `iscancelado`, `dtmovimento`, `dtcancelamento`.
Na amostra não houve `codRef`; `codigoVenda` trouxe tanto código interno quanto EAN.
Adaptador usa `codigoVenda` como referência quando `codRef` não existe.
Valor agregado de cancelamento não veio nas amostras: permanece nulo, sem inventar total.

O cupom com cancelamento permaneceu pago: `iscancelado=true` NÃO significa cancelamento
integral. Quantidades dos itens cancelados são excluídas da contagem registrada, mantendo
seu histórico. Datas `0001-01-01T00:00:00` representam ausência, inclusive cancelamento.

## Horários, latência e reconhecimento visual

- Abertura tem precisão de minuto; movimento, cancelamento, recebimento e autorização
  de pagamento vieram com segundos.
- Datas reais vieram **sem offset**. Não assumimos UTC nem adicionamos -03:00 automaticamente.
- O construtor de janela exige timezone explícito verificado no servidor para converter
  uma janela UTC ao horário de consulta do provedor. Isso NÃO prova relógio/fuso da resposta.
- Projeção preserva as datas recebidas; persistência e conciliação existentes bloqueiam
  resultados conclusivos sem fuso. Calibração de relógios e referência temporal seguem gates.
- Não houve venda simultaneamente observável no caixa: não é possível medir atraso de
  publicação nesta amostra. Relato preliminar de 90 s não é garantia.
- Não há detector de produtos homologado; contagem visual segue experimental. Não geramos
  acusações, alertas ou notificações com cancelamentos ou contagens inconclusivas.

## Código e validação

- `tabletcloud-api.ts`: OAuth, descoberta mínima de filial, paginação nativa, detalhe,
  produto observado e mapeamento ao contrato normalizado existente.
- `tabletcloud-source.ts`: factory por organização/conexão/filial/terminais; nenhum fallback
  silencioso para outro host; orçamento por cada HTTP (incluindo OAuth e retry); refresh único
  após 401; sem DB, rota pública, cron ou I/O em importação/construção.
- Usuário/senha de integração devem ser secrets exclusivamente no servidor; cliente final
  informa Código/Token da própria empresa. Nenhum valor real foi gravado no repositório
  ou adicionado a ambientes. A seleção do provedor deve ser explícita no futuro executor.
- 810 testes passaram, zero falhas (75 PDV); TypeScript aprovado. Revisão independente
  concluída; ajuste de caixa dos MACs e mensagens da descoberta incorporados. Build/Preview do novo commit a verificar.

## O que falta para o piloto de 30 dias

1. QA autenticado do fluxo de configuração após preparação aprovada do ambiente. Descoberta pontual já conectada ao formulário por flag separada: autentica, projeta somente filiais autorizadas e terminais observados na primeira página da amostra. O cadastro fica pausado mesmo após validação. Em Câmeras, filial/terminal são selects a partir do inventário confiável do servidor, revalidado na ação.
2. Aprovar e preparar schema/cofre/segredos e organização piloto explícita; nenhuma migration
   ou env configurada neste trabalho. Credenciais não serão enviadas ao navegador/Agent.
3. Resolver fuso e sincronização dos relógios antes de persistência e associação a vídeo.
4. Preparar entrada operacional do worker, retenção e agendamento com orçamento e término
   de 30 dias; não habilitar automaticamente e não ignorar os gates de lease/checkpoint.
5. QA autenticado da configuração no ambiente aprovado e amostras reais anotadas de câmera,
   inclusive oclusão, devolução e produtos repetidos. Não depender de 1–4 quadros para contagem.
6. Autorizações separadas: merge PR #34; 5 migrations preparatórias; secrets/flags e cadastro
   restrito; sincronização recorrente. Avisos somente em etapa posterior na central existente.

## Referências públicas

- https://api.tabletcloud.com.br/
- https://api.tabletcloud.com.br/Help
- https://api.tabletcloud.com.br/Help/Api/GET-filial-get
- https://api.tabletcloud.com.br/Help/Api/GET-cupom-get-offset-dataInicial-datafinal-filiais
- https://api.tabletcloud.com.br/Help/Api/GET-cupom-getByMac-VendaId-CodFilial-MacTerminal
- Exemplo C# oficial: header Bearer, sem `clientid` nos exemplos inspecionados.

Não confundir esse contrato com o Swagger v1 de api.pdvlegal.com.br: preservado em
`OFFICIAL-CONTRACT-2026-10-19.md` para rastrear a investigação anterior.

## Configuração preparada, ainda não executada

- `PDV_LEGAL_API_PROVIDER=tabletcloud`: seleção explícita, sem fallback entre provedores.
- `PDV_LEGAL_PILOT_CONFIG_ENABLED`, `PDV_LEGAL_PILOT_ORGANIZATION_ID` e `PDV_LEGAL_CREDENTIALS_KEY_B64`: gates/cofre existentes.
- `PDV_LEGAL_AUTHORIZATION_REFERENCE`: referência interna da autorização; não exigir do cliente campos técnicos.
- `PDV_LEGAL_INTEGRATION_USERNAME` e `PDV_LEGAL_INTEGRATION_PASSWORD`: secrets exclusivamente no servidor; nunca fornecer esses valores à interface.
- `PDV_LEGAL_DISCOVERY_ENABLED`: habilita somente descoberta pontual quando administrador envia o formulário; não liga cron/sync.
- `PDV_LEGAL_VERIFIED_TIME_ZONE`: zona explícita para janelas de consulta após validação da referência temporal; não altera automaticamente timestamps de resposta.
- `PDV_LEGAL_VERIFIED_TERMINALS_JSON`: inventário por organização/filial/MAC; suporta `branchName` para seleção legível.
- Reserva distribuída exigida inclusive no formulário: `pdv_legal_try_reserve_read_slot`, orçamento habilitado apenas para organização aprovada. Sem reserva, nenhuma chamada externa da descoberta.
- Descoberta limitada a até 5 filiais previamente autorizadas; 1 página de 100 por filial; amostra de últimas 24h; não confundir terminais observados com inventário completo.
- Consulta de leitura ao Supabase MonitorIA nesta execução não encontrou tabelas `pdv_legal_%`. Busca de organizações por nomes contendo Dreams/Ideal Life não encontrou resultado. Isso não prova ausência de conta sob outro nome: identificar UUID correto antes de configurar ou criar qualquer registro. Nenhuma alteração de onboarding/plano/organização foi executada.
- Cinco migrations preparatórias continuam não aplicadas; provisionamento, orçamento, secrets, merge e sincronização exigem autorização separada.
