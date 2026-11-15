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

## Migrations aplicadas — histórico principal reconciliado

1. `supabase/migrations/20261115173306_cloud_assisted_onboarding.sql`
2. `supabase/migrations/20261115173315_cloud_assisted_gateway_qualification.sql`
3. `supabase/migrations/20261115173324_cloud_assisted_trial_tracking_mfa_fix.sql`

O responsável autorizou o banco principal `xwejfayeackbrilipgrj`, sem branch Supabase de desenvolvimento. As três migrations foram aplicadas pelo conector da conversa principal com versões novas; os prefixos locais foram reconciliados, preservando SQL/hashes integrais. Não reaplicar ou reparar histórico remoto. [Manifesto e procedimento](CLOUD-ASSISTED-MIGRATIONS.md).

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

1. Conferir somente leitura o histórico já aplicado/reconciliado; não reaplicar as três migrations. Ligar flags somente em Preview autorizado depois da revisão; nenhuma ativação foi feita nesta sessão.
2. Sessão real: owner/admin solicita; viewer só acompanha; usuário de outra organização não vê o
   pedido; dois locais do mesmo usuário não se misturam.
3. Recarregar, repetir o envio (mesma chave, sem duplicar), perder e voltar a conexão.
4. Operador: diagnose → qualify → prepare → bind → validate na VPS (runbook) com câmera real;
   primeira imagem com `captured_at` real e "pronta" com prontidão viva.
5. Cliente confirma o teste só depois de "pronta"; conferir que antes disso nenhum relógio correu.

Sem esses resultados, em 16/11 oferecer apenas a solicitação assistida + atendimento humano.

## Correções da revisão independente — 15/11/2026

- Trial: o guard mantém a identidade/CRUD cloud protegidos e permite ao owner/admin autenticado, com MFA vigente, somente plano/updated_at e flags derivadas canônicas compatíveis com o trial running vigente. O plano do participante prevalece no motor multicâmera. Nenhum usuário recebe service_role; os motores atuais mantêm autorização e antifraude. Entrada em running revalida estado, prontidão e imagem, mesmo com IDs inalterados; conversão durante indisponibilidade permanece possível.
- Acompanhamento: lookup do pedido também em Contexto/Ativar, usando cliente de sessão/RLS. Ao cadastrar câmera, recarregar não remove o painel. Falha de polling conserva o último estado, mostra aviso e bloqueia o CTA até uma leitura bem-sucedida. Sem solicitação cloud, Contexto/Ativar locais permanecem iguais.
- MFA: policy RESTRICTIVE `monitoria_require_mfa` na nova tabela e função canônica consultada pelo gateway antes de retornar principal/usar serviço. Falha de política retorna503; negação retorna403, inclusive mudanças após emissão do JWT.
- Validação: três migrations sequenciais em PostgreSQL17 descartável; SQL real dos dois motores, owner/admin, 24h/60min, MFA/AAL, imagem ausente, retry/ready, replay sem reiniciar relógio e conversão. RLS viewer/foreign/MFA e snapshots locais com os oito guards desativados/ativados. SSR real exercitado com dependências sintéticas em quatro fases/reload; sem API produtiva ou câmera real.
- Flags continuam OFF por padrão; nenhum env, banco, VPS, main ou deploy produtivo alterado. Nenhuma mudança em Agent/instaladores/IA/PDV/pagamentos/notificações. Revisão independente Codex sem bloqueantes concretos, sem equivalência com homologação real.

### Resultados desta correção

- TypeScript Node22 sem emit/incremental: aprovado.
- Aceitação cloud/onboarding com `MONITORIA_TEST_DOCKER=true`: **58/58, zero falhas e zero skips**, incluindo PostgreSQL17 nativo, três migrations sequenciais, motores reais e regressão local.
- Suíte completa local Node22 antes do último teste adicional OFF: **1585 testes,1581 aprovados,1 falha,3 skips**. A falha é o teste de amostragem PTS `agent-integration-source-sequence` com FFmpeg7.1.5, já reproduzida no commit base e na main durante a revisão; não altera este escopo. Um skip decorre de disco abaixo de6GiB e dois são opt-in; concorrência cloud foi executada separadamente com sucesso. O teste adicional dos quatro handlers OFF também passou.
- Regressões de PDV, Avisos/notificações, onboarding/trials e Agents fazem parte da suíte completa; não foram modificados para ocultar a falha de baseline. CI remoto do novo SHA deve ser acompanhado após push, sem presumir verde a partir dos testes locais.
- Revisão independente Codex somente leitura: sem bloqueantes concretos; migrations anteriores intactas e diff sem erros de whitespace. Não equivale à homologação produtiva com sessão/câmera/VPS.

## Preparação final DataVirtua

[Guia PowerShell por etapas](../operations/CLOUD-ASSISTED-POWERSHELL.md). Corrigidos o topdir real do tar1.0.5 e a ausência de manualRtspUrl nessa release: uma fonte por instalação, path interno /stream0 do catálogo congelado. Self-test, FFmpeg/FFprobe e IPC sem pareamento do binário oficial passaram em Ubuntu22.04 descartável; nenhuma equivalência1.0.6 ou homologação real alegada. Gates de console/segunda chave/fresh login após harden antecedem qualquer alteração do firewall.
