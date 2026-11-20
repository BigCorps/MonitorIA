# SK210 — estabilização de RTMP e MP4 (0.2.10-private, código 12)

## Evidência física (CAIXA – Ideal Life)

Nas capturas de 20/11/2026, o MonitorIA Agent Android 0.2.9:
- Alternou entre "Receptor RTMP ativo, mas a Intelbras não está publicando"
  e "1 câmera com quadros recentes • 0 gravando MP4".
- Exibiu "Cobertura pausada: limite de recursos. Fila preservada".
- O Agent continuou com heartbeat. A sessão iniciada às 14:07Z ainda
  estava com zero quadros contabilizados às 14:11Z; a anterior somou
  42 quadros e quatro acontecimentos. MP4 de eventos e vendas pendentes.

## Falhas objetivas no código

1. `CameraService.reconcile` criava fingerprint de `config.toString()`.
   O endpoint oficial `/api/agent/config` inclui a propriedade de câmera
   `status` (online/offline), atualizada conforme chegam quadros. Uma
   mudança de estado era incorretamente interpretada como alteração
   de autorização/stream, encerrando a `RtmpCamera` e o listener RTMP.
   Em seguida a câmera aparecia offline e outro polling podia reiniciar
   o listener novamente: feedback loop de conexão.
2. `ResourceBudget.mayCapture` considerava CPU >85% de um núcleo em
   **uma** janela de dois segundos suficiente para pausar completamente
   as câmeras, mesmo que fosse um pico de codec/MP4. O bloqueio era
   reavaliado com recuperação de 30 janelas estáveis (~60 segundos).
   Limites de disco/temperatura/memória/fila também eram agrupados em
   uma mensagem genérica, sem evidência do motivo exato.

## Correções

- Remover apenas `status` e os dois campos voláteis já excluídos de
  `pdvTemporal` do fingerprint. Permanecem sensíveis a alterações
  reais: autorização, perfil, câmera, endereço, IP, agenda, vigência,
  câmera fiscal e configuração de captura.
- Debounce de CPU: limite original de 85% permanece, mas 3 janelas
  **consecutivas** (~6 s) são necessárias para pausar por CPU.
  Não há bypass nem relaxamento de limites críticos: disco, memória,
  temperatura e fila continuam interrompendo imediatamente.
- Mensagem de pausa indica a categoria (CPU, disco, temperatura etc.).
- MP4 na UI informa explicitamente se está aguardando o primeiro
  segmento fechado, indisponível no codec ou se já finalizou segmentos.
  Nunca confundir quadro de vídeo com evidência MP4 pronta.
- 4 regressões JVM para evitar reset por status/lease e garantir
  alteração autorizativa ainda reinicia, debounce CPU e limites
  críticos imediatos.
- Migração de pareamento code12 somente preparada; **não executada**
  no Supabase. Não alterar VM, câmeras, PDV, preços, API/IA ou produção.

## Homologação

1. Pausar Agent 0.2.9 preservando a fila e instalar 0.2.10 *por cima*
   com o certificado original, sem limpar dados.
2. Manter a URL RTMP já salva na câmera Intelbras CAIXA e no Vault do
   Android. Iniciar apenas uma vez. Não abrir a prévia temporária.
3. Conferir status de recursos, períodos online consecutivos sem
   reinício do receptor, contagem de quadros/eventos e segmentos MP4
   durante operação real do caixa.
4. Validar vídeo de acontecimento e vídeo fiscal, sem falso preenchimento
   de cobertura ausente; verificar horários e correlação PDV.
5. Se ocorrer novo "Cobertura pausada", usar a **categoria de recurso**
   mostrada na tela para uma decisão fundamentada: CPU sustentada pode
   exigir otimização de codec/stream antes da produção.
6. Em falha persistente, preservar a fila e reverter somente a câmera
   CAIXA ao Agent VM previamente desabilitado mediante intervenção
   controlada, sem desligar a VM inteira.

O status online do Agent ou uma única imagem nunca bastam para aprovar
uma migração fiscal. Manter o antigo caminho disponível para rollback.
