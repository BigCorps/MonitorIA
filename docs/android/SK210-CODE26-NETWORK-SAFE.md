# SK210 code 26 — candidato 0.2.24-private: proteção do caixa em falhas de rede

## Evidência e limitação
29/11: heartbeat 18:32:19 BRT, 5 falhas consecutivas de envio, 8 acontecimentos em fila, 1.09 GiB livres, estado térmico 0, detector e supervisor ativos no último registro. Câmera e acesso remoto também ficaram indisponíveis. Após retorno da câmera, o PDV com Agent permaneceu travado; outro caixa operava normalmente. Causa física não provada; sem logcat/ANR/bugreport do intervalo.

## Comportamento do candidato
- Canal PDV somente. Primeiro erro de transporte em controle/evento ou heartbeat sem ACK por 90 s: fecha mídia e interrompe chamadas concorrentes, preserva fila/segmentos. Não se espera a lease de dez minutos.
- Probe autenticado com timeout 12 s, backoff 20/40/60/120/300 s. Duas respostas config + heartbeat em ciclos distintos antes de reabrir captura. Mudança de rede invalida ACK atrasado; validação Android é apenas hint.
- Uma tentativa de envio ordinário por ciclo; três falhas de ACK levam a repouso seguro. Sem drenar em paralelo com probes. Sem recodificação ou vídeo pesado sem fonte saudável.
- Reconexão de câmera com cooldown 15/30/60/120/300 s, reinício de contador somente após 60 s de frames recentes. Finalização de eventos em worker separado, fencing de callbacks antigos, sem recuperação/consulta SQLite no loop de repouso.
- CPU >55% de um núcleo, RAM livre <512 MiB ou térmico >=3 pausam trabalho pesado. Supervisor continua pulsando; não reinicia o caixa por falta de internet. Reinício do processo próprio continua limitado a travamento interno, com consentimento.
- Não ampliar janela de autorização, não apagar arquivos/outbox, não alterar perfil de zona nem backend fiscal. Canal convencional mantém política atual.

## Bloqueio de liberação
Testar unit, lint, compilação de ambos os canais e instrumentação. No SK210 de homologação, validar queda WAN com LAN ativa por 30–60 min, perda Wi-Fi, câmera fora do ar com WAN ativa, oscilações rápidas, reinício do Agent e do dispositivo, vendas reais/simuladas enquanto offline, recuperação automática e fila sem duplicações. Medir responsividade PDV, RAM livre, CPU, temperatura, I/O e ACKs. Repetir ciclos; não instalar no cliente antes de validar. ExoPlayer.release ainda exige seu looper; não afirmar imunidade a travamentos nativos/OEM. Se houver falha no caixa, retirar Agent do PDV e avaliar VM/host separado.

A retenção de arquivos MP4 continua independente da câmera e do botão de vídeo: no repouso WAN apenas uma manutenção espaçada (dez minutos), sem claim, montagem nem upload. O backend candidato aceita explicitamente as versões 0.2.23 e 0.2.24 para os comandos autorizados; publicar essa compatibilidade antes do APK real, após validação. O cenário sintético integrado de falha e retorno verifica o próprio serviço com transporte controlado; não substitui o teste de carga físico.

## Complemento: acontecimentos atuais têm prioridade
Fila local PDV seleciona primeiro evidência dos últimos dez minutos, depois FIFO de antigas aptas. Falha isolada de ACK é tratada como falha do item, não de toda a rede; erro de transporte continua acionando repouso seguro. Retry histórico local de 2 a 15 minutos. Nova sessão de captura após validação da rede distingue interrupções. Backend PR #242 limita recuperação de clipes antigos, preserva registros e prioriza clipes recentes. Esta alteração exige nova validação do candidato; não implica APK compilado.
