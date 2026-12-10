# RFC Draft — dois terminais em duas zonas de uma câmera

Estado: **proposta de contrato, não implementação**. Base GitHub conferida por fetch: main `a86488c6bae00daedd0aafbe527e1d13f9755cb6`. Esta PR contém somente documentação. Não cria migration, não libera captura, não concilia vendas nem altera configuração de produção. A homologação Linux de uma zona continua independente.

## Problema e mapeamento proposto

A mesma câmera poderá observar dois caixas somente com vínculos explícitos e separados, após implantação e homologação futura:

| Identificação operacional | Terminal canônico | Zona proposta |
| --- | --- | --- |
| IDEAL | `FC77706E2048` | zona1, lado direito |
| LIFE | `8CFE728B0857` | zona2 |

“zona1” e “zona2” são rótulos de projeto; não são UUIDs instalados nem aprovação de polígonos, posição real, câmera ou organização. Os identificadores acima não autorizam acesso por si. Operador autorizado deverá confirmar cada vínculo, perfil e geometria reais; não se deve inferir o caixa pela proximidade, pelo título ou pela ordem das zonas. Esta evolução não promete contagem exata, SKU, pagamento confirmado ou divergência comercial. Oclusão, objeto desconhecido, cruzamento de zonas e pessoas simultâneas mantêm resultado inconclusivo/revisão.

## Inventário do bloqueio atual

| Superfície versionada | Contrato atual e consequência |
| --- | --- |
| `supabase/migrations/20261015230000_pdv_legal_pilot_foundation_off.sql` | `pdv_legal_camera_bindings` tem `UNIQUE(organization_id,camera_id)`. Trigger valida câmera, zona do perfil ativo e conexão pausada; RLS sem grants de navegador. Não comporta dois vínculos na mesma câmera. |
| `supabase/migrations/20261019190000_pdv_legal_live_camera_gate_off.sql` | Índice `pdv_legal_one_camera_per_terminal`: único `(organization_id,branch_code,upper(terminal_id)) WHERE status='draft'`. Preservar a proteção contra atribuição simultânea do mesmo terminal. |
| `src/pdv-legal/integration-assignment.ts` | `Record<cameraId, IntegrationCaptureAssignment>` v1 e rejeição de mais de um binding por câmera. Uma atribuição por entrada; não escolher a primeira quando houver duplicidade. |
| `src/pdv-legal/integration-capture-zones.ts` e `app/api/agent/config/route.ts` | Um `integrationCaptureAssignment` e um `integrationCaptureZone` por câmera. Não existe lista v2 negociada. |
| `agent/src/integrations/activity-capture.ts` / `activity-sessions.ts` | Manager usa `watches` e histórico por câmera; detector associa uma zona ao perfil. Não é seguro apenas duplicar a entrada: a segunda zona pode sobrescrever watcher, compartilhar cooldown indevidamente ou duplicar trabalho. |
| `src/pdv-legal/temporal-ingestion.ts` | Ingress revalida organização, filial, terminal, câmera, zona, direitos e perfil ativo contra um binding. Não aceita um suposto binding fornecido pelo cliente como autorização. |
| `src/pdv-legal/session-evidence.ts` | Consulta binding por câmera usando relação singular; resolução deve evoluir para binding explícito, sem seleção implícita. |
| `src/pdv-legal/live-worker.ts`, `authorized-terminals.ts` | Filtra terminais autorizados e vínculos válidos; deve manter a distinção filial/terminal ao percorrer múltiplas zonas. |
| `src/pdv-legal/temporal-reconciliation.ts` e migration `20261028190243_pdv_temporal_reconciliation_off.sql` | Contexto/prova/conciliação amarram câmera, zona, filial, terminal e perfil. Vendas são por organização/filial/terminal/venda; peers ambíguos impedem conclusão. SQL e normalização não podem transformar dois caixas num único conjunto de vendas. |
| `src/pdv-legal/current-temporal-dashboard.ts`, rota privada de frames e retenção temporal | Evidência deriva da sessão autorizada. A evolução deve preservar RLS/MFA, retenção, URLs privadas com TTL limitado e rótulos sem contagem não comparável. |

A inspeção de metadados reais somente leitura reportada pelo responsável confirma os dois índices de unicidade; este documento não declara paridade integral do schema nem substitui teste SQL fiel. Skills oficiais Supabase/Postgres orientam este desenho; nenhuma regra delas autoriza instalação.

## Contrato v2 proposto — fail closed

A identidade de autorização será `bindingId` UUID persistido, com revisão imutável por emissão e escopo completo `(organizationId, integrationId, cameraId, profileId, zoneId, branchId, terminalId)`. O servidor resolverá membership/direitos e o vínculo real; cliente não escolhe organização nem reatribui terminal. Mudanças de câmera, zona, perfil, terminal, consentimento ou direitos revogam capacidades anteriores e iniciam nova revisão.

Config v2 deve negociar uma capability específica antes de retornar `integrationCaptureAssignments: AssignmentV2[]`; cada elemento contém versão2, bindingId, revisão/digest, escopo, polígono autorizado, vigência curta e permissões limitadas. No máximo dois vínculos por câmera neste piloto, com ordem determinística apenas para serialização. Rejeitar IDs repetidos, terminal duplicado, zona repetida, perfis divergentes, polígonos inválidos e sobreposição sem política homologada. Não reduzir automaticamente a lista a um item, não converter v2 em v1 silenciosamente e não entregar uma zona ao terminal errado. Clientes v1 permanecem no fluxo já autorizado de uma zona, ou recebem PDV indisponível quando a configuração exigir v2; monitoramento comum permanece separado.

Um único decoder/source por câmera poderá alimentar dois detectores de ROI independentes, cada um identificado por `(cameraId,bindingId,revision,zoneId)` e vinculado à geração/run original. Essa chave inclui zona, mas não substitui limite compartilhado: CPU, memória, tráfego, tentativas de IA e concorrência continuam limitados por câmera, instalação e organização. Cooldown e deduplicação de atividade por binding não permitem dobrar o orçamento global. Trocar um binding encerra suas janelas sem transferir imagens, PTS ou estado para o outro. A fila durável deve manter binding/revisão/escopo no digest e no ACK; mesmo ID com outro conteúdo é conflito, nunca entrega confirmada.

Ingress e RPCs deverão buscar binding por ID **e** verificar todos os campos contra a linha atual e revisão autorizada, agent/captureSession, perfil ativo, direitos, consentimento e vigência. Incluir binding/revisão no registro de sessão, manifesto de evidências e entrada de conciliação. RPC service-only não elimina autorização; funções privilegiadas exigem search_path fixo, grants mínimos e invariantes no banco. Não ampliar escopo ao falhar uma consulta; MFA ausente, vínculo inexistente/revogado ou contexto ambíguo não produz evidência ou conferência.

Normalização mantém terminal canônico uppercase e filial explícita. Vendas tardias, cancelamento parcial, devolução e abandono continuam no motor existente; nenhuma venda de LIFE entra na janela IDEAL. Um objeto cruzando as zonas não representa duas unidades vendidas; registrar ambiguidade e não deduzir identidade entre caixas. O timestamp `last_observed_at`, PTS e provas reais preservam seus contratos; dois polígonos não criam calibração nem homologação visual.

## Migrações futuras — não incluídas nesta PR

1. Inventariar schema/constraints/RPCs reais e pendentes, backup/recuperação e dados inconsistentes em réplica fiel; não exportar imagens/dados pessoais. Identificar dependências por versão/hash antes de preparar arquivo novo pelo CLI oficial.
2. Versionar nova migration aditiva, sem editar migrations aplicadas: identidade/revisão duráveis do binding, constraints de escopo e políticas/grants. Planejar substituição **somente** da unicidade por câmera por unicidade de vínculo/zona apropriada, mantendo terminal único por organização/filial no conjunto elegível. Não remover a restrição antiga antes de existir proteção substituta testada; limite de dois deve resistir a INSERTs concorrentes, não apenas validação de UI.
3. Evoluir assinaturas/snapshots de RPCs e sessões/evidências com binding/revisão, mantendo leitura do histórico v1 sem reinterpretá-lo. Nenhuma FK poderá promover zona ausente a “todas as zonas”. Recibos e histórico não podem ser reatribuídos ao editar/excluir vínculo.
4. Introduzir negociação v2 e gates separados, inicialmente OFF, sem seed de autorização nem autoativação. Só depois preparar mudança de manager/fila/config nos Agents em PR própria compatível. Android não é alterado por esta proposta e exige homologação própria antes de declarar suporte v2.
5. Medir locks, timeout, concorrência, idempotência, rollback e restauração em PostgreSQL17 compatível. A troca de índice/constraint deve ser atômica; operações incompatíveis com transação exigem estratégia explícita, nunca instalação parcialmente protegida.

## Matriz mínima de homologação futura

Estes são critérios planejados, **não testes executados nesta PR**:

1. Dois bindings válidos IDEAL/zona1 e LIFE/zona2 na mesma câmera: duas capacidades e uma única fonte, sem troca de evidências.
2. Organização B tenta usar binding/câmera/zona da A: negar no HTTP, RPC e banco, inclusive service-path com escopo incoerente.
3. Usuário sem membership ou MFA exigido: negar configuração sensível e evidências; sessão expirada/revogada também nega.
4. Duas criações concorrentes para o mesmo terminal ou terceira zona da câmera: somente estado permitido é commitado, sem janela sem constraint.
5. Dois polígonos iguais/sobrepostos, perfil diferente ou múltiplos vínculos ambíguos: fail closed, sem escolher primeiro/mais próximo.
6. Editar/revogar binding durante captura ou envio: fechar escopo antigo, invalidar capacidade, não misturar fila/PTS com nova revisão.
7. Replay, mesmo sequenceId com digest diferente e ACK perdido: conflito ou reACK idempotente somente do corpo aceito; sem análise duplicada.
8. Troca de filial/terminal, timezone ou atraso de venda: seleção exata do caixa e recheck determinístico sem nova inferência desnecessária.
9. Pessoas simultâneas, objeto atravessando zona, oclusão e abandono: revisão/inconclusivo; nenhuma soma ou acusação artificial.
10. Cancelamento parcial/devolução e dois itens visualmente iguais: preservar normalização comercial e limites de comparabilidade existentes.
11. Exclusão de câmera/zona/usuário/vínculo: histórico correto, evidência não pública, URL limitada à retenção, nenhuma atribuição global por NULL.
12. Cooldown concorrente, retries, restart e quotas: cada binding independente dentro do cap compartilhado; falha de rede/ACK desconhecido não libera capacidade presumidamente.
13. Cliente v1 diante de config v2 e rollback OFF: nenhum fallback silencioso para outra zona; monitoramento comum autorizado permanece compatível.
14. Teste de recursos numa câmera real e Ubuntu/Windows/Android autorizados separadamente: decode compartilhado, gaps explícitos, RAM/CPU/temperatura e latência medidos. Teste sintético não homologa operação física.

## Rollback e gates de aprovação

Rollback inicial é desabilitar exclusivamente a capability/gate v2 e parar novas janelas, mantendo fila/histórico privados conforme retenção e sem forçar captura v1 sobre dois bindings. Concluir reconciliação dos ACKs já aceitos sem reenviar. Não apagar zonas/vínculos nem desfazer migrations destrutivamente para “voltar”. Reativação v1 exige configuração inequívoca e autorização própria; não escolher um terminal automaticamente.

Gates separados: aprovação deste RFC; implementação aditiva + revisão independente; SQL fiel/concorrência/segurança; Preview autenticado; prova física e orçamento compartilhado; backup/janela; autorização operacional específica. Merge do RFC não instala suporte a dois terminais, não habilita reconciliação e não autoriza nenhuma alteração em produção.
