# PDV 0.2.23-private / code 25 — recuperação operacional

Causa observada em 29/11: heartbeat final 10:44:04 BRT, thermal=3, processRecoveryAttempts=3, nenhum evento depois de 09:30; venda 1611296188 importada pelo PDV às 11:04:37, sem vídeo. Limite permanente e pausa persistente de vídeo na 22 confirmados no código.

Esta alteração é primeira entrega de código, não APK homologado. Mantém pacote, assinatura, vault, fila e protocolo fiscal. Não altera canal convencional, contrato de autorização, proteção térmica crítica ou credenciais. Exige aprovação explícita nesta versão e instalação previamente pareada. Supervisor não exportado, processo separado, heartbeat local sem segredos, valida UID/processo/PID antes de recuperar o processo. Não contorna parada forçada do Android, MDM ou bloqueio do sistema.

## Gate obrigatório antes de assinar/publicar
- Comandos remotos implementados no heartbeat autenticado e admin Dreams: reconectar câmera/detector, recuperar vídeo, modo econômico, diagnóstico. Validar prova criptográfica, escopo agente/org/site, expiração, idempotência, recibo após ação e recuperação do journal após interrupção. Sem shell, comandos arbitrários, credenciais ou reiniciar o PDV. Recebimento/aceitação não confirma recuperação de frames.
- Confirmar supervisor com falhas simuladas: kill de processo, main looper travado, decoder travado, bloqueio HTTP, perda de Wi-Fi/RTMP, falta de memória, temperatura 3 e >=4, pausa intencional, autorização revogada, boot e upgrade code24→25 com a mesma chave. Confirmar operação em dispositivo real SK210 e comportamento OEM/MDM.
- Confirmar continuidade de detector/frames, fila durável, ACK fiscal, clipes, dois terminais, sem duplicatas, sem reprocessar vendas vencidas nem apagar evidência. Diagnóstico remoto deve distinguir heartbeat/decoder/detector/worker; validar exposição no admin e armazenamento das métricas.
- Executar unit tests Kotlin, testes instrumentados, lint, assembleRelease e verificação de assinatura e versionCode, com pipeline privado/Downloads aprovado. Não publicar como release estável antes dos gates.
- Preservar também o canal convencional. Não modificar outros produtos nem reiniciar o PDV.

Boot: BOOT_COMPLETED retoma apenas instalação pareada e consentimento na versão atual, mesmo se BOOT_COUNT estiver indisponível. Supervisor independente inicia com consentimento anterior, mantém fila e exige nova autorização do servidor. A retomada após parada forçada/bloqueio OEM segue dependente de Android/MDM. Supervisor também é reativado se seu heartbeat local expirar. Temperatura crítica 4+ preservada.
