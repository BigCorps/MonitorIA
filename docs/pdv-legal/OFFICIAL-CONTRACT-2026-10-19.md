# PDV Legal — contrato oficial e validação de 19/10/2026

> Atualização vigente: [validação autorizada Tablet Cloud](TABLETCLOUD-VALIDATION-2026-10-19.md). Autenticação, filial, dois MACs, vendas, detalhe, produto e cancelamento parcial confirmados. Produção continua OFF. Este documento preserva a investigação anterior.

## Resultado real

Foram executados dois POSTs `/token`, no host oficial, com `grant_type=client_credentials`: primeiro com Código da matriz e depois com código da filial 37766, após confirmar seu cadastro no portal. Ambos usaram o Token API fornecido pelo responsável e retornaram **HTTP 401**. A segunda tentativa foi fundamentada pelo código da filial confirmado no portal e pelo contrato oficial, sem varredura de códigos.
Nenhum JWT foi emitido; nenhuma consulta autenticada a filiais, vendas, produtos ou terminais
foi executada na API. Não houve tentativa de usar a senha do portal como usuário `users_ws`, varredura de códigos, operação fiscal, notificação, configuração de produção ou contorno de autenticação.
O 401 não permite distinguir token inválido, habilitação ausente ou modalidade incorreta.

Ideal Life = código **37766** confirmado no cadastro de Filiais e seletor do portal oficial, ainda não confirmado em `lojaId` de venda.
Login seguro do portal concluído: conta DREAM FOODS. Cadastro da Ideal Life / Meus Terminais mostra 2 equipamentos: **8CFE728B0857 (LIFE)** e **FC77706E2048 (IDEAL)**. São MACs confirmados no portal, ainda sem confronto com `terminalId` retornado pela API. MANHATTHAN **37651** não é o piloto.
Não há nova medição de latência; aproximadamente 90 segundos continua sendo relato preliminar.

## Fontes consultadas

- https://api.pdvlegal.com.br/index.html
- https://api.pdvlegal.com.br/swagger/v1/swagger.json
- https://api.pdvlegal.com.br/postman/
- https://api.pdvlegal.com.br/postman/PdvLegal_API.postman_collection.json

SHA-256 do Swagger baixado: `81abedcc991cc810158fc3a0ef0ca04ecc033df7407ddd8b891fe88d79f554b6`.
Inspecionados paths, parâmetros, security schemes e DTOs de venda/item/paginação.

## Autenticação

POST `/token`, `Content-Type: application/x-www-form-urlencoded`:

| Modalidade | Campos | Escopo documentado |
|---|---|---|
| `client_credentials` | `grant_type`, `client_id` (int32/código da loja), `client_secret` (tokenapi da loja) | Preso à filial; filial enviada em requisições é substituída pela filial do token |
| `password` | `grant_type`, `client_id` (empresa), `client_secret` (token da empresa), `username`, `password` de `users_ws` | Token da empresa; Postman pede usuário de integração |

Não presumir que login do portal seja usuário `users_ws` ou que credencial da matriz
gere acesso multi-filial usando `client_credentials`. O relato do aplicativo terceiro e o
contrato oficial atual divergem nesse ponto. Necessário confirmar com o fornecedor.

Swagger declara 200 sem schema de resposta. Postman comprova `access_token` e descreve JWT de
8 horas; não especifica `expires_in` no script. O adaptador exige `access_token` e
`expires_in` numérico para evitar inventar validade; falta validar resposta de sucesso real.
Autorização de GET via `Authorization: Bearer <JWT>`.
**`clientid` não aparece no OpenAPI nem nos headers da coleção Postman. Seu valor e necessidade
não foram confirmados.** O cliente legado mantém o header injetado; não foi homologado.
Não usar credencial de portal no servidor MonitorIA. Acesso de portal foi concluído pelo formulário seguro do navegador, sem alteração de dados. Não foram consultados cadastros de clientes/cartões/CPF ou dados fiscais; inspeção restrita ao cadastro da filial, terminais e opções de configuração.

## Vendas, detalhe e paginação

GET `/v1/venda`:

| Query exata | Tipo |
|---|---|
| `DataInicial`, `DataFinal` | string date-time |
| `Filiais` | string |
| `Pagina`, `MaxRegistros` | int32 |

Resposta `VendaResumoDtoPaginadoDto`: `current_page`, `total_records`, `total_on_this_page`,
`total_pages`, `data[]`. Resumo contém `vendaId`, `lojaId`, `terminalId` e horários, mas não itens.
Nenhum default ou máximo de `MaxRegistros`, rate limit, inclusividade de datas ou semântica
precisa de filtro por data foi declarado. Limites locais conservadores: página 25,
janela até 24h neste adaptador; não representam limites oficiais.

GET `/v1/venda/{vendaId}/{terminalId}/{codFilial}`: `vendaId` e `codFilial` int32;
`terminalId` string descrita como **MAC**. 200 `VendaDto`, 401 inválido/expirado, 404 ausente.
Identidade composta validada em resposta antes de persistir. Não usar `pontoVendaId` como MAC.

`VendaDto` inclui `itens[]`, `formaPgtos[]` e também dados de clientes/notas. O adaptador
descarta imediatamente dados pessoais, fiscais, cartões, nomes e textos livres; retorna
apenas o contrato mínimo. Não chama `/dadosfiscais`.

`VendaItemDto`: `codProduto`, `codRef`, `quantidade` double, `isCancelado`, `dtMovimento`,
`dtCancelamento` nullable. Venda: `dtAbertura`, `dtRecebimento`, `dtEstorno`, `isCancelado`,
`isEstornado`, `valorTotal`, `valorCancelamento`. Swagger fornece tipos, não garante precisão,
fuso, pagamento definitivo ou semântica de cancelamento. Mantidas regras relatadas pelo técnico:
cancelamento parcial não cancela tudo, sentinela 0001-01-01 é ausente e cancelamento não é fraude.
Sem fuso explícito não haverá conciliação automática conclusiva.

## Descoberta documentada, ainda não chamada

- GET `/v1/filial`: `Pagina`, `Nome`, `Cnpj`; descoberta autorizada deve projetar só código/nome,
  sem consultar CNPJ. Não foi liberado automaticamente no cliente HTTP de runtime.
- GET `/v1/produtos`: `NomeProduto`, `NomeGrupo`, `Pagina`.
- GET `/v1/produtos/{codigo}`: produto individual; não foi necessário buscar dados reais.
- GET `/v1/pontovenda`: `pagina` default 1. Não é evidência de inventário MAC dos terminais.
- GET `/v1/dispositivo/filial/{codFilial}` existe, mas não foi consultado nem habilitado no
  runtime. Campos e permissões precisam revisão antes de qualquer uso fora do escopo GET aprovado.
- Terminais podem ser extraídos de `terminalId` nos resumos de vendas da filial validada;
  isso comprova terminais observados na janela, não a totalidade de dois cadastrados.

Não há contrato identificado de carrinho ao vivo/webhook de vendas, garantia de sincronização
offline, atraso máximo, quotas ou Retry-After. Não inventar esses comportamentos.

## Vídeo

Gravação de 256,58 segundos revisada visualmente em amostras distribuídas ao longo do vídeo;
sem transcrição de áudio. Mostra aplicativo E-TECH com Código/Token e seleção de filial,
licenciamento com códigos e uma interface TabletCloud de terceiro. Não mostra requests HTTP,
body OAuth, paginação, terminais MAC ou detalhe JSON oficial. Não reproduzir segredos ou
capturas da gravação em entregáveis. Não usar TabletCloud em substituição à API PDV Legal.

## Implementação e contenção

- `official-api.ts`: POST OAuth isolado, parâmetros de listagem exatos, paginação estrita,
  GET detalhe com MAC codificado, rejeição de respostas de outra filial e projeção mínima.
- `official-source.ts`: conexão explícita por organização/filial e terminais verificados,
  integrada ao batch existente; lease de token por instância, refresh único no 401;
  orçamento obrigatório por HTTP, inclusive OAuth e retry. Sem worker/cron/rota ativa.
- `authorized-terminals.ts`: associação da câmera exige inventário confiável do servidor,
  `PDV_LEGAL_VERIFIED_TERMINALS_JSON` com entradas `{organizationId,branchId,terminalIds}`.
  Nada configurado nos ambientes; sem inventário a ação falha fechada.
- Correção de exportações Server Actions e MAC; NaN/Infinity/confiança acima de 1 inconclusivos.
- Não generalizada UI de seleção de filiais: faltam autenticação matriz validada e descoberta
  autorizada. Formulário atual continua preparatório, sem promessa de conexão homologada.

## Próximas operações, em ordem

1. Fornecedor confirmar modalidade e habilitação da credencial atual: matriz via `password`
   com usuário de integração `users_ws`, ou token de filial via `client_credentials`.
   Confirmar `clientid` e formato de validade da resposta. Não pedir segredo em relatório.
2. Repetir uma autenticação no fluxo confirmado; validar `lojaId=37766` e confrontar
   os MACs do portal com os `terminalId` da API e detalhe mínimo. Testar cancelamento e medir latência com venda observável.
3. Concluir seleção simples na UI a partir da descoberta real; revisar relógios/zona e retenção.
4. Autorizações separadas: merge PR #34; migrations listadas na PR; secrets e flags de ambiente
   para organização explícita; sincronização recorrente restrita com orçamento e prazo de 30 dias.
5. Medir contagem em vídeos reais anotados. O motor visual continua experimental e não homologado.
   Avisos exigem autorização posterior na central existente, sem alterar PR #33.

Nenhuma dessas ativações está implicitamente autorizada. O piloto real ainda está bloqueado.

## QA desta execução

- TypeScript: `npm run check` aprovado.
- Suíte completa: 799 testes aprovados, zero falhas (inclui 64 testes PDV).
- Casos sintéticos: OAuth, 401 e refresh limitado, 429/5xx/rede, paginação, MAC,
  isolamento organização/filial/terminal, minimização, filas/leases/RLS em PostgreSQL isolado.
- Revisão independente de segurança concluída; correções incorporadas.
- Build local: compilação e TypeScript aprovados; geração de páginas bloqueada por
  variáveis públicas Supabase ausentes. Runtime local Node 24; projeto exige Node 22.
- Preview anterior b761dc2 READY; acesso sem sessão a Integrações retorna login,
  sem expor configuração. QA autenticado e nova Preview dependem da publicação desta branch.
- Nenhuma migration, alteração da main/PR #33, Agent, cobrança ou onboarding.

## Preview final desta execução

Commit de código `c49dc8907b252885d5c536b6a0a7e6bdd4e97afc` publicado exclusivamente na branch da PR #34.
Vercel `dpl_HJYmXYZ6VWjwMQizjTaj9SfNsf5P`: READY, build no ambiente Vercel concluído.
https://monitoria-i3andfqdb-ithiels-projects.vercel.app
Smoke GET /dashboard/integrations sem sessão: HTTP 200 com tela de login e sem formulário de segredo.
QA autenticado de cadastro/seleção permanece pendente; as flags estão desligadas e não houve migração.
Atualização documental posterior registra descoberta no portal e segundo 401, sem nova alteração de runtime.
