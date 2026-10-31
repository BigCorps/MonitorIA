# Acontecimentos sem confirmação visual

O contrato atual `AnalyzedEvent` não contém citações verificáveis de quadros
anteriores/posteriores. Um objeto com estado `removed`, uma observação, texto,
tag ou confiança declarada pelo modelo não comprovam uma retirada.

A normalização operacional passa a projetar como `other`, com confiança zero,
texto inconclusivo e revisão obrigatória:

- claims relevantes com confiança zero;
- qualquer claim `object_removed`, inclusive em observações, objetos ou tags
  canônicas, enquanto não existir contrato de evidência verificável aprovado.

Essa projeção remove claims estruturados residuais, estados, relações, pessoas,
veículos, objetos e tags que poderiam alimentar classificação/avisos. Ela
**interrompe novos avisos automáticos de retirada produzidos por esses eventos**
até a implementação e aprovação do contrato de evidências. Não desativa regras,
não apaga avisos antigos e não altera entregas já materializadas.

`other` continua sendo um acontecimento inconclusivo, visível para revisão. Pode
continuar em contagens gerais; não deve ser apresentado como retirada confirmada
nem como ausência de acontecimentos. `no_relevant_change` original permanece
inalterado. Outros eventos com confiança positiva mantêm a política existente.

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
