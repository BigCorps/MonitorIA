# Acontecimentos sem confirmação visual

O contrato atual `AnalyzedEvent` não contém citações verificáveis de quadros
anteriores/posteriores. Um objeto com estado `removed`, uma observação, texto,
tag ou confiança declarada pelo modelo não comprovam uma retirada.

A normalização operacional passa a projetar como `other`, com confiança zero,
texto inconclusivo e revisão obrigatória:

- claims relevantes com confiança zero;
- classificação principal `object_removed`, enquanto não existir contrato de
  evidência verificável aprovado.

Essa projeção neutra remove claims estruturados residuais, estados, relações, pessoas,
veículos, objetos e tags que poderiam alimentar classificação/avisos. Ela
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
