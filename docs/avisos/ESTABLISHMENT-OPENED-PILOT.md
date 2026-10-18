# Aviso “Loja abriu” — preparação do piloto

Este aviso representa o resultado visual confirmado `establishment_opened` de uma
sessão `opening_procedure` concluída. `opening_late` continua sendo atraso; não há
mudança de significado nem novos pedidos de IA. Nenhum binário do computador muda.

## Caminho de produção preparado

O scanner chama uma materialização limitada antes da seleção habitual. A ponte só
considera organizações do piloto habilitado e câmeras com sessões operacionais
habilitadas, com resultado e evidências da mesma sessão, câmera e organização,
confiança mínima de 0,65 (ou o mínimo superior da câmera/organização/marcador), evidência retida e
observação recente. O opt-out global de inteligência é respeitado. Uma regra ativa
é o opt-in explícito para o novo código; o catálogo legado `enabled_codes` não é
reescrito nem exigido para esta ocorrência. A regra precisa existir e estar ativa antes do resultado e da
observação. Não há carga retroativa ao aplicar a migração ou ativar uma regra.

A fonte resultante fica em `intelligent_alerts`, com ID estável histórico por
organização/sessão, código próprio e horários originais. O reprocessamento não muda
seus horários, sua revisão ou evidências, mesmo após resolução. O refresh legado
não resolve automaticamente essa ocorrência positiva. A janela de envio continua
sendo de 15 minutos, e a evidência é revalidada no enqueue e antes do envio.

Scanner, outbox, claim, consentimentos, isolamento, reserva de crédito e protocolo
ACK mantêm seus contratos. Evidências são acessadas pelo recibo privado normal;
não há URLs públicas nem credenciais no payload.

## Push e WhatsApp juntos

São duas regras com o mesmo código/câmera e destinatário, cada uma com seu canal.
A deduplicação existente inclui a regra: cada canal envia no máximo uma vez por
fonte/destinatário nessa regra. Repetir o scanner ou reconectar não cria novo envio.
Push custa zero; WhatsApp custa um crédito e respeita todos os limites pagos.
Não criar regras duplicadas para o mesmo canal sem intenção explícita.

## Gates antes de ativar o piloto

1. Revisar e aplicar a nova migração de backend; não modificar migrations antigas.
2. Integrar o contrato receptor minhAi correspondente à PR #84, que adiciona o mesmo
   código e texto fixo `Loja abriu`. O template Meta existente recebe esse texto
   como variável; um receptor antigo rejeita o código novo. Confirmar publicação
   dos dois contratos antes de ligar regras.
3. Confirmar na organização piloto: câmera adequada, reconstrução de sessão e
   confirmação visual operacional; regras apenas nessa câmera; destinatário membro.
4. O destinatário confirma o aparelho Push e o próprio número WhatsApp pelo fluxo
   normal de consentimento. Nenhum cadastro de outro produto ou número citado no
   chat substitui essas autorizações.
5. Confirmar allowlist, runtime, remetente, saldo e limites pagos existentes. A
   migração não muda nenhum desses gates, não cria regras e não envia mensagem.
6. Observar uma nova abertura real posterior à ativação; confirmar evidência,
   dispatch por canal e ACK/entrega. Testes automatizados não comprovam entrega no
   aparelho nem a adequação visual da câmera real.

Limitações: a confirmação depende da análise visual e da reconstrução atual de
sessões; não comprova abertura comercial legal nem identidade de quem abriu.
Várias câmeras podem confirmar o mesmo local em sessões distintas; para este piloto
usar uma câmera de entrada por regra. Continuidade entre sessões distintas não é
inferida por esta ponte. Uma sessão reconstruída com evidência antiga não é reenviada.

O piloto também exige revisar a referência visual de abertura e a configuração de
acesso operacional; esses parâmetros não são ativados pela migração. Sem uma
transição observável, iniciar o monitoramento com a loja já aberta não prova a hora
de abertura. O horário comercial declarado não agenda nem garante um aviso às 9h;
uma abertura anterior ao início da observação pode não ser detectada.
