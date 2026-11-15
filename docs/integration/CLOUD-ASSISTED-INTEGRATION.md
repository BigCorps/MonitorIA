# Onboarding cloud assistido — integração backend + frontend (15/11/2026)

Branch: `feature/cloud-assisted-integration`, criada a partir de `feature/cloud-assisted-backend`
(`927ed84a`). Os três commits de `feature/onboarding-dual-route` (`116cf14c`, `e681f191`,
`4f25d192`) foram aplicados por cherry-pick (`-x`), sem conflitos e sem alterar o conteúdo deles.
Base comum: main `ffbf0792`. Nada foi mesclado na `main`.

## O que a integração faz

| Item | Implementação |
| --- | --- |
| Gateway | `CloudAssistant` usa `createCloudAssistedGateway` (contrato `onboarding-dual-route.v1`). Sem backend ativo, usa `createConversationHandoffGateway` (WhatsApp), igual a antes. |
| Local | `siteId={site.id}` vem do servidor (`FirstRunSetup`, sessão autenticada). O navegador não escolhe local nem organização; a API ainda deriva a organização do local e confere a associação. |
| Permissão | Owner/admin registram o pedido. Os demais papéis só acompanham e recebem o WhatsApp como caminho. |
| Idempotência | `src/onboarding/dual-route/persistence.ts`: uma chave UUID estável por local + intenção (`cloud_assisted`/`vms_assisted`), reutilizada em toda nova tentativa. Só UUIDs vão para o `localStorage` — nenhuma resposta do formulário. |
| Recuperação | Ao abrir a página, lê o pedido salvo (ou o ativo **do mesmo local**) e mostra o acompanhamento sem reenviar. Recibo aceito com leitura falha mostra "pedido recebido", sem alegar ausência e sem nova intenção. |
| Estados reais | Leitura só com a página visível, mínimo de 15 s (60 s quando pronta), recuo exponencial até 120 s em erro. Falha de leitura mantém o último estado e nunca o promove. Desconexão faz voltar para "Primeira imagem"/"Conexão" e trava de novo a escolha do teste. |
| Relógio do teste | Nenhum código novo inicia teste. Só em `ready` aparece o link para `/dashboard/commercial-choice`, onde o cliente escolhe e confirma (24 h / 60 min, fluxo existente). |
| Busca local | Se o local tem pedido assistido ativo e o computador da nuvem já foi pareado pela equipe, o passo "Preparar" mostra o acompanhamento em vez da busca local (que a migration bloqueia para locais da nuvem). Sem pedido ativo, nada muda. |

## Ativação (todas desligadas por padrão)

O backend só fica ativo com **as duas** flags no ambiente autorizado
(`src/cloud-assisted/activation.ts`):

| Variável | Papel |
| --- | --- |
| `MONITORIA_ONBOARDING_DUAL_ROUTE=true` | Mostra as duas rotas no primeiro acesso. |
| `MONITORIA_CLOUD_ASSISTED_GATEWAY_ENABLED=true` | Liga o gateway real. |
| `MONITORIA_CLOUD_ASSISTED_PRODUCTION_APPROVED=true` | Exigida **apenas** com `VERCEL_ENV=production`. Sem ela, produção fica no WhatsApp. |
| `MONITORIA_ONBOARDING_DUAL_ROUTE_PREVIEW=true` | Página `/preview/onboarding-duas-rotas` (nunca abre em produção). |

Sem ativação, as três rotas de API (`/api/onboarding/cloud-assisted`, `/api/admin/cloud-assisted`,
`/api/admin/cloud-assisted/{id}`) respondem `404 assisted_service_disabled` antes de qualquer acesso
ao banco. Nenhuma variável foi alterada nesta entrega.

## Migrations (pendentes, nesta ordem, somente em homologação autorizada)

1. `supabase/migrations/20261114231034_cloud_assisted_onboarding.sql`
2. `supabase/migrations/20261114233907_cloud_assisted_gateway_qualification.sql`

A integração não adiciona migration. Nada foi aplicado em nenhum banco remoto.

## Vercel: deploy `BLOCKED` da branch backend

Deployment `dpl_7zjUtvQaVH7C1m1KvAewHCauBWZs` (`927ed84a`) ficou `BLOCKED` sem build, com
`errorLink` para
<https://vercel.com/docs/deployments/troubleshoot-project-collaboration#team-configuration>.
Os três commits da branch backend têm autor `Ithiel Almeida <ith.almeida@gmail.com>`; os
deployments que passaram (main e `feature/onboarding-dual-route`) têm outros autores. A Vercel
bloqueia deploys de repositório privado quando o autor do commit não é membro da equipe/plano do
projeto. Correção (decisão do responsável, sem build extra): incluir o autor como membro do time
na Vercel (se o projeto estiver em plano Hobby, colaboradores exigem plano pago) **ou** fazer os commits com a
identidade Git já vinculada à conta Vercel. Esta branch tem HEAD com outro autor, então seu
Preview não deve ser bloqueado pela mesma regra.

## Gate de homologação (16/11) — ainda pendente

Feito aqui: TypeScript, suítes das duas branches + integração, build web, fluxo no navegador
(desktop 1366 px e celular 390 px) com API interceptada.

Falta, no ambiente de teste autorizado (não é possível sem credenciais/ambiente):

1. Aplicar as duas migrations em homologação e ligar as duas flags só no Preview.
2. Sessão real: owner/admin solicita; viewer só acompanha; usuário de outra organização não vê o
   pedido; dois locais do mesmo usuário não se misturam.
3. Recarregar, repetir o envio (mesma chave, sem duplicar), perder e voltar a conexão.
4. Operador: diagnose → qualify → prepare → bind → validate na VPS (runbook) com câmera real;
   primeira imagem com `captured_at` real e "pronta" com prontidão viva.
5. Cliente confirma o teste só depois de "pronta"; conferir que antes disso nenhum relógio correu.

Sem esses resultados, em 16/11 oferecer apenas a solicitação assistida + atendimento humano.
