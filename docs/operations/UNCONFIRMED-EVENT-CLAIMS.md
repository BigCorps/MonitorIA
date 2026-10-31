# Acontecimentos sem confirmação visual

O contrato atual `AnalyzedEvent` não contém citações verificáveis de quadros
anteriores/posteriores. Um objeto com estado `removed`, uma observação, texto,
tag ou confiança declarada pelo modelo não comprovam uma retirada.

A normalização operacional passa a projetar como `other`, com confiança zero,
texto inconclusivo e revisão obrigatória:

- claims relevantes com confiança zero;
- classificação principal `object_removed`, enquanto não existir contrato de
  evidência verificável aprovado.

Com confiança zero, essa projeção neutra remove claims estruturados residuais, estados,
relações, pessoas, veículos, objetos e tags que poderiam alimentar classificação/avisos.
Com `object_removed` principal e confiança positiva, a projeção remove apenas os claims
de retirada (tipo, tags, objetos/observações/relações/estados de retirada) e mantém
pessoas, veículos, estados de porta/equipamento e sinais de sessão independentes, que
têm confiança própria e alimentam avisos de abertura e acesso restrito. Ela
**interrompe novos avisos automáticos de retirada produzidos por esses eventos**
até a implementação e aprovação do contrato de evidências. Não desativa regras,
não apaga avisos antigos e não altera entregas já materializadas.

Claims secundários de retirada em outro evento com confiança positiva são
removidos seletivamente: mantém-se tipo principal, pessoas, veículos e confiança
independentes. Observações/objetos de retirada e tags classificadoras são
excluídos; copy livre contraditória é substituída por apresentação conservadora
da classificação principal. Exige revisão da sugestão descartada.

Tags contendo `retirada` também são retiradas para impedir o mapeador histórico
de headlines de promovê-las a uma retirada confirmada. Isso pode remover uma
tag legítima de contexto, como `retirada_de_pedidos`, mas não apaga pessoas nem
reclassifica o acontecimento independente. Não há afirmação de reconhecimento
semântico perfeito desses textos.

Relações tipadas `removes` e transições visuais `present`→`absent` também são
retiradas da projeção; sinais, relações, estados e notas com afirmações diretas
de remoção em vocabulário fechado são descartados individualmente. Estados de
equipamento/porta e sinais independentes permanecem. O filtro textual não é
interpretação semântica universal: paráfrases livres fora desse vocabulário
continuam uma limitação do contrato. Não se afirma que todo texto arbitrário
foi validado como evidência. Contexto legítimo de retirada de pedidos, sozinho,
não elimina um sinal de atendimento.

`other` continua sendo um acontecimento inconclusivo, visível para revisão. Pode
continuar em contagens gerais; não deve ser apresentado como retirada confirmada
nem como ausência de acontecimentos. `no_relevant_change` original permanece
inalterado quando consistente; claims secundários contraditórios de retirada
são limpos, mantendo `no_relevant_change` e sem criar revisão artificial.

A função não modifica o input bruto. Os originais já presentes em checkpoints
pagos permanecem conforme retenção existente; não há nova cópia de saída bruta
em model_chain, usage, logs ou outra relação. Checkpoints pagos ainda não
committados recebem a projeção ao retomar, sem nova chamada de IA. Eventos já
committados seguem o recovery histórico existente e não são reescritos.

Não altera migrations, flags, credenciais, Agent, inferência, prompts ou modelos.
Não implementa máscara de zonas ignore nem homologação de contagem PDV, relógio,
identidade entre zonas ou precisão visual. Confiança positiva não é precisão
medida. A correção não significa zero falsos positivos no produto.

Regressões cobrem confiança zero, retirada positiva sem evidências, claims
estruturados de alta confiança, tags residuais, recuperação idempotente e
`no_relevant_change`. Um teste executa o predicado SQL existente de aviso de
retirada com threshold zero: a fixture bruta gera candidato e a projeção não.

## Impacto validado

Revisão de impacto (branch `fix/zero-confidence-event-guard`). Referências de linha
no estado deste commit.

| Categoria | Veredito | Evidência |
|---|---|---|
| Abertura/fechamento | Preservado (corrigido nesta revisão: `object_removed` positivo apagava o estado da porta; verbo solto "removeu o cadeado" descartava a observação de abertura) | testes "retirada principal positiva vira inconclusiva…", "verbo genérico de retirada…"; abertura vem de `visual_state_transitions`/`visual_state_observations` (`20261018222321_aviso_establishment_opened_bridge.sql:30-92`, `20261021093500_…pilot.sql`), alimentadas por `stateObservations` (`20260731223000_visual_state_engine_v1.sql:522`) |
| Presença de pessoas | Preservado (exceto confiança zero, ver riscos) | testes "pessoa positiva e contexto de retirada de pedidos…", "retirada principal positiva…"; `event-processor-v2.ts:765` usa `normalizedEvent.people` |
| Acesso restrito | Preservado | `sessionSignals` mantidos (teste "retirada principal positiva…"); sessão `restricted_area_access` (`20260801193000_operational_sessions_v1.sql:532`) |
| Movimentação de objeto | Preservado | teste "movimentação de objeto, intrusão e abertura…" (`object_moved`, `zone_intrusion`, `person_entered` intactos) |
| Retirada com evidência suficiente | Não existe contrato visual aprovado. Toda retirada fica inconclusiva e nenhum aviso de retirada é enviado; a tela informa isso sem prometer exceções | `event-analysis.ts:152-167`; predicado SQL executado no teste "claims residuais…" (`20260808193000_…intelligent_alerts.sql:345-362`) |
| Acontecimentos inconclusivos | Persistidos como `other` com revisão; continuam relevantes | `complete_agent_analysis_job` considera relevante tudo exceto `no_relevant_change` (`20260728233000_continuous_event_analysis.sql:89-91`) |
| Avisos já configurados | Regra não é apagada nem pausada; tela mostra "Em revisão · aviso suspenso" e aviso explicativo. Outros códigos não mudam | `app/dashboard/avisos/page.tsx:124-127,147`; `aviso_scan` só enfileira a partir de `intelligent_alerts` do mesmo `alert_code` (`20261018222321_…bridge.sql:99-125`) |
| Créditos/cotas | Sem cobrança para aviso suprimido: sem `intelligent_alerts` de retirada não há `aviso_enqueue`, logo não há reserva. Sem débito duplo: dispatch é único por regra/origem/destinatário | `aviso_scan` `not exists(... aviso_dispatches ...)`; nenhuma função SQL alterada |
| Retentativas/checkpoint pago | Retomada não chama IA de novo e não inverte o resultado: projeção é idempotente | `event-processor-v2.ts:460` (retomada) vs `:592/:617` (checkpoint grava a projeção); testes "claims residuais…" e "retirada principal positiva…" re-normalizam e comparam |
| Chamadas pagas de IA | Inalteradas; guarda é pós-processamento local | sem mudança em `analyzeEventForPlan`/prompts |
| Sinais auxiliares/A-B | `vision_model_experiments` recebe a mesma projeção | `event-processor-v2.ts:739-742` |
| Pesquisa/MCP | Eventos projetados não aparecem como "retirada" (tipo `other`, sem tag de retirada); eventos antigos não são reescritos | `src/assistant/semantic-compatibility-v3.ts:18-25` |

Riscos remanescentes: (1) confiança zero de qualquer tipo ainda apaga estados de porta,
sinais e pessoas do mesmo evento (decisão do PR; a observação tem confiança própria);
(2) estados `present`→`absent` de objetos de referência configurados pelo cliente também
são descartados; é o candidato natural a um futuro contrato de evidência; (3) evento
`object_removed` reclassificado fica com confiança 0, então não conta para fila excessiva;
(4) paráfrases livres fora do vocabulário seguem limitação conhecida; (5) páginas públicas
ainda citam "retirada" como capacidade descritiva (`app/ia-para-cameras/page.tsx`).
