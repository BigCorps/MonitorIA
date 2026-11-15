# PR152 — histórico Supabase reconciliado, SQL já aplicado

Destino: **MonitorIA principal `xwejfayeackbrilipgrj`**. Os três SQL foram aplicados pelo conector da conversa principal. Esta etapa fez somente inspeção/reconciliação local, sem escrever em banco ou reparar histórico remoto. Não criar branch Supabase.

## Arquivos completos e ordem

**Não reaplicar estes arquivos no principal.** Prefixos locais foram alinhados às versões reais; os hashes abaixo foram comparados ao SHA256 das statements armazenadas no histórico remoto e são idênticos.

| Ordem | Arquivo completo | SHA-256 |
| --- | --- | --- |
| 1 | [20261115173306_cloud_assisted_onboarding.sql](../../supabase/migrations/20261115173306_cloud_assisted_onboarding.sql) | `b6d22921a482ebb377b503f273c5129dd720d71d5dd11ec8023f0bc0aca8d4f8` |
| 2 | [20261115173315_cloud_assisted_gateway_qualification.sql](../../supabase/migrations/20261115173315_cloud_assisted_gateway_qualification.sql) | `f7e6508b5f80f59d5618eaeed5927f7260eae5b30d191ba6d1f7fb2832fa6dd8` |
| 3 | [20261115173324_cloud_assisted_trial_tracking_mfa_fix.sql](../../supabase/migrations/20261115173324_cloud_assisted_trial_tracking_mfa_fix.sql) | `d10f631094c799d09a1cc71ac311f2a2ecba379edb30a8a5aef09e0098768605` |

Os três SQL foram preservados byte a byte. Renames Git (100%, sem editar SQL):

| Prefixo original no PR | Versão já aplicada no principal |
| --- | --- |
| 20261114231034 | 20261115173306 |
| 20261114233907 | 20261115173315 |
| 20261115152517 | 20261115173324 |

A correção é somente no repositório: Supabase identifica migrations pelo prefixo. Não deixar cópia com o prefixo antigo em supabase/migrations, não criar migration com CREATE repetido e não executar migration repair/remover entradas remotas. Outros checkouts/worktrees precisam atualizar a branch/nomes antes de qualquer CLI. Main ainda não foi mesclada: usar o PR reconciliado para comparar histórico. Nenhuma ação adicional no banco é necessária para estes três arquivos. Futuras mudanças SQL exigem outra migration. Teste offline valida hashes, novos nomes únicos e ausência dos antigos.

## Conferência somente leitura após aplicação

- Confirmar project_id, histórico e estado atual; a inspeção inicial anterior à aplicação foi substituída pela verificação de versões/hashes desta entrega.
- Conferir `private.require_monitoria_service_role`, `private.is_org_member`, `public.current_session_meets_mfa_policy`, readiness canônica e seus grants, `cameras(organization_id,id)` unique, e todas as tabelas operacionais referenciadas. `discovery_runs` precisa existir com o guard habilitado antes de preparar/bind/validate.
- Consultar advisors, policies e triggers atuais; conferir especialmente MFA e privilégios. Os fixtures descartáveis exercitam os motores reais sobre schema representativo, não são clone integral da produção.
- Manter flags cloud OFF. Não alterar Agents/câmeras/pareamentos dos sites locais ou usar IDs produtivos em testes automatizados. Não executar Docker na VPS/produção.

## Efeito e risco para clientes atuais

Sem backfill/DML em registros de clientes. A terceira migration cria uma policy na tabela nova e substitui apenas dois guards cloud. A exceção comercial de plano só vale em site privado registrado como instalação cloud, com owner/admin autenticado, política MFA atual satisfeita e plano exatamente autorizado pelo trial running vigente. Identidade, outros campos, insert/delete cloud continuam protegidos. Instalações locais retornam sem entrar nessa autorização; snapshots locais idênticos com os oito guards OFF/ON foram testados em PostgreSQL descartável.

A policy MFA usa a função vigente da produção, sem redefini-la. O gateway também a consulta antes de usar service role. Nenhum grant de service_role ao cliente ou mudança nos motores de cobrança/antifraude.

Risco residual: aplicação instala triggers globais em tabelas compartilhadas e depende do schema real. Depois da aplicação, verificar definição/grants/RLS/estado dos triggers e observar heartbeat/status das instalações locais por inspeção autorizada, sem mudar planos/tokens ou reiniciar Agents. Não prometer ausência absoluta de risco operacional com base apenas em testes.

## Estado e contenção

- Confirmar as três entradas de histórico, policy `monitoria_require_mfa` RESTRICTIVE e guards ativos; revisar advisors. Nenhuma configuração cloud é ativada pela migration.
- Somente após autorização específica, habilitar Preview e homologar sessão real owner/admin/viewer, duas organizações, câmera adicional autorizada, reconexão, trial explícito e conversão. Operação na nova DataVirtua segue o runbook; VM atual Dreams Foods/Emerson intocada.
- Em falha, manter/desligar flags da funcionalidade cloud e interromper novas instalações por processo administrativo. Preservar tabelas, recibos, estado, câmeras e provas de auditoria; não usar DROP/backfill/repareamento nem revogar credenciais de clientes locais. Correção SQL posterior deve ser outra migration revisada.
