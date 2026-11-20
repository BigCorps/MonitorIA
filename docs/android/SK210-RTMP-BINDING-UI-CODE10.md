# SK210: reparo do vínculo RTMP local (0.2.8-private / código 10)

## Problema confirmado no teste CAIXA – Ideal Life

A imagem real da câmera iMX C já foi recebida no SK210 via RTMP,
mas o usuário não via a janela "Preparar conexão local" e os botões
"Salvar câmera" ou "Iniciar monitoramento" pareciam não fazer nada.

Causa no código 0.2.7:
- "Usar esta fonte" encerrava a prévia antes de testar se o serviço tinha
  `ui.requested=true`; quando estava true, atualizava apenas o texto
  `discoveryNote`, fora de vista, sem abrir janela.
- "Pausar" usava stopService sem verificar o retorno. Se o serviço não
  existia mas a preferência `ui.requested` estava stale, continuava
  bloqueando o diálogo de vínculo.
- "Iniciar" solicitava o serviço mesmo sem vínculo RTMP salvo, e sua
  mensagem era apagada a cada 2 segundos pela atualização da tela.
- "Salvar câmera" era apenas para RTSP, sem aviso claro sobre RTMP.

## Correções de menor impacto

- Diálogo visível: "O Agent precisa ser pausado" com opção
  "Pausar e continuar", mantendo a fila íntegra.
- Pausa verifica stopService: se não houver serviço, limpa apenas o
  marcador `requested` obsoleto; se houver, aguarda o encerramento real
  e bloqueia o salvamento caso não consiga confirmar em até 6 s.
- Confirmar via nome EXATO do cadastro autorizado. A prévia continua
  exigindo quadro real e peer IPv4 local verificado.
- Conexão RTMP só é persistida no Vault AES-GCM após confirmação, sem
  interromper ou apagar a VM e sem iniciar monitoramento automaticamente.
- "Iniciar" verifica vínculo RTMP/RTSP, permissões, e devolve mensagens
  visíveis; status de monitoramento em tela distingue servidor sem
  autorização, ausência de fonte salva e vídeo RTMP sem quadros.
- Renomeia botão RTSP para eliminar ambiguidade. Mantém IDs, URLs,
  chaves, dados e certificados existentes; não altera CameraService
  de captura, API de IA, backend, faturamento, MP4 ou VM.

## Antes de concluir a migração

O backend ainda registrava CAIXA offline, mesmo com Agent Android 0.2.7
online e sessões de captura com zero quadros. O campo
`operational_access_enabled` estava false; verificar contrato/licença
antes de permitir monitoramento real, sem contornar políticas comerciais.
Autorização privada Android expira em 21/11/2026 17:29:28Z; regularizar
antes do piloto contínuo. A migração SQL de compatibilidade code10 está
apenas no repositório; NÃO aplicar em produção sem aprovação separada.

## Teste físico seguro

1. Instalar 0.2.8 sobre 0.2.7, sem apagar a fila nem dados.
2. Na CAIXA confirmar imagem real via RTMP local (não Prateleiras).
3. "Usar esta fonte": se Agent iniciado, aceitar "Pausar e continuar".
4. Na janela de confirmação digitar "CAIXA - Ideal Life" exatamente
   como o cadastro; clicar "Preparar conexão local".
5. Ler confirmação explícita. Só então iniciar o Agent após autorização
   comercial e verificar quadros, eventos, MP4 e vendas.
6. Reverter ao Agent Linux desabilitado se o Android não gerar
   evidências confiáveis; não modificar a VM inteira.

