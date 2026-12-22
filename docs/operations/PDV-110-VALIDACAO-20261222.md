# MonitorIA 1.1.0 — controle de validação em 22/12

Etapa 5 bloqueada por decisão do responsável. Não integrar, assinar ou distribuir a versão até validar 1–4. Este PR não ativa o diagnóstico em produção.

## 1. Recuperação e diagnóstico
Em 22/12, depois da recuperação do lote de 109, duas retomadas individuais na fila normal (uma por unidade, Caixa 2). Reserva anterior arquivada em pdv_counter_review_retry_v1, somente para falha sem uso persistido, sem Decisions anterior, fontes e escopo conferidos. Não repetir. U1 concluiu com um item e U2 ficou inconclusiva na segunda análise. Decisions compare registrado nos dois casos. Acompanhar resultado contextual e exceções no PR #412. Não limpar histórico para aprovar o verificador.

Distinguir falta de captura, falha técnica e ausência de corroboração. As quatro falhas históricas remanescentes no recorte exigem tratamento individual (sessão vencida, zona sem hash, comparação prévia, multivídeo consolidado). Verificar também as duas capturas ausentes e o vídeo incompleto. Não reiniciar agentes.

## 2. Qualidade
Novo diagnóstico em provider_usage.diagnosticsV1 só para no_corroboration, sem nova escrita. returned e accepted contam amostras propostas e aceitas. duplicateFrame invalida o conjunto. lowConfidence e inconsistentSum podem se sobrepor. Falhas recebem códigos fixos em reason. Nenhum texto de exceção, imagem ou ID adicional. Confirmar em tráfego real após aprovação independente. Manter limites de confiança, hashes distintos, separação temporal e compare. Separar counter, joint e context, contagem fiscal e evidência visual. Não confundir cobertura com economia faturada.

## 3. VM
Seguir MonitorIA-Inference docs/FASE-5E-REPLAY.md. Exigir amostra local autorizada, entrada, permanência, saída, cena vazia, custo líquido após cache, ausência de perda e latência fiscal compatível. Sem supressão ao vivo. Preservar captura única e varredura integral.

## 4. Custo e instalações
Comparar 24h da instrumentação por rota e dias completos 21 e 23 em Pacific Time, separando bytes, duplicatas, invocações e câmeras-hora. Não extrapolar o parcial. Na cloud, três concessões do Caixa reconhecidas na primeira conferência. Windows permanece candidato nos PRs #419, #422 e #423.

Para cada instalação atual e futura, verificar identidade do Agent, câmera, zona e perfil próprios, caixa fiscal confirmado, autorização e horários acordados. Para Syndata, adaptar parâmetros de docs/operations/syndata-parity.sql à instalação e conferir recepção real por terminal, evidências, agenda, área, políticas, análise complementar aplicável, falhas e latência. Separar recursos opcionais do contrato. Não clonar vínculos ou polígonos. Registrar janela, volume e exceções antes de liberar.
