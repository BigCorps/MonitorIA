# MonitorIA VIP Mosaico 1.0.0-rc.4

## O que mudou

- A gravação usa os tempos de captura observados. A RC.3 descartava segmentos se pequenos atrasos ultrapassassem 200 ms de erro acumulado em relação à grade ideal. A RC.4 aceita até 850 ms entre quadros verificáveis consecutivos e começa outro segmento quando há uma lacuna maior. O MP4 usa duração variável por quadro e as três fotografias são extraídas dos JPEGs observados, com os mesmos recortes seguros do vídeo.
- O acompanhamento da identidade preserva a rejeição de trocas de canal, páginas, duplicatas e telas administrativas. Regiões verificáveis do quadro permitem absorver movimento localizado. Quadros inconclusivos ficam fora dos segmentos. Eventos recentes têm prioridade no envio, com confirmação e idempotência existentes.
- A captura tenta D3D11 por hardware, com WARP como recuperação. Até três falhas isoladas `E_FAIL` na obtenção da superfície podem ser descartadas quando a janela e a sessão continuam autorizadas e o dispositivo está saudável. Destruição da janela, bloqueio da sessão e troca de geração interrompem o monitoramento. Um redimensionamento que invalide a geometria exige confirmação.
- A tela VIP mantém a liberação e início do teste, apresenta o código copiável e exibe o último diagnóstico recente do grupo. A prévia, os quadros, o mapa e o início ou interrupção da captura continuam no aplicativo. A confirmação é vinculada à janela, à geração e a uma sequência de pixels autorizados localmente. Ainda não há um canal de comandos ou prévias temporárias com esse vínculo para o painel web. O diagnóstico utiliza prova assinada da instalação, rejeição de repetição, allowlist operacional e escopo da revisão. Ele armazena um único relatório numérico por grupo, sem imagens.
- O instalador mantém AppId, diretório e identidade local da RC.3. O pacote RC.4 exibe a versão atual na janela nativa e carrega os estilos de mesma origem sem exigir estilo inline.

## Validação local

A matriz usa Chromium, as rotas autenticadas em loopback, FFmpeg/libx264, banco PGlite descartável, armazenamento de teste e respostas sintéticas de IA. O cronômetro e RSS são do processo de teste em Linux, que inclui o banco, e não representam desempenho do Agent Windows. A estimativa comercial não foi calculada, pois os recibos sintéticos não contêm uso faturável.

| Câmeras | Janelas | Acontecimentos | Fotos | MP4 | Tempo total | Pico RSS do processo de teste |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 6 | 1 | 2 | 6 | 2 | 5,9 s | 1,04 GiB |
| 12 | 1 | 3 | 9 | 3 | 5,5 s | 1,01 GiB |
| 24 | 1 | 6 | 18 | 6 | 8,4 s | 0,98 GiB |
| 64 | 3 | 16 | 48 | 16 | 16,2 s | 1,07 GiB |

`node --import tsx tools/vip-mosaic-simulator/validate-flow.ts 6` reproduz a primeira linha. Use 12, 24 ou 64 para as demais. A resolução de trabalho é até 960 × 540 por janela. Em 4 × 6, os recortes podem ter apenas 160 × 134 pixels. Em 4 × 4, podem ter 240 × 134 pixels. Avalie com as câmeras reais antes de usar como evidência de detalhe. A RC.4 não amplia artificialmente os recortes e ainda não adota um segundo fluxo de resolução maior.

## Gate de homologação do pacote Windows

1. Compile a fonte fixada no workflow público RC.4 e transfira o pacote CMS ao operador autorizado conforme o processo RC.3. Preserve o pacote e seu SHA-256 até o fim da homologação.
2. Valide a carga sem assinatura em sessão Windows interativa. Use a janela sintética e um backend descartável com captura, grupo, análise, verificação dos hashes e publicação dos eventos de teste. Confirme H.264 e três fotos por evento. Em seguida valide hardware e WARP, sobreposição, monitor apagado, DPI e redimensionamento, bloqueio e desbloqueio, e reinício. Janela minimizada e sessão bloqueada não são modos homologados.
3. Confirme o resultado funcional e só então use o workflow privado com `functional_approved=true`. O workflow executa validação visual antes da assinatura e valida o instalador antes de enviar ao Draft restrito. Faça também a atualização RC.3 → RC.4 preservando o pareamento e o mapa.
4. Depois de confirmar o pacote e a prontidão do piloto, reposicione os 60 minutos para início manual somente na organização piloto. Preserve as seis câmeras, o orçamento de US$ 2 e o histórico. Só considere a 1.0.0 após um acontecimento real com vídeo reproduzível no dashboard.

## Gate de monitor único

Use Windows interativo com um único monitor e uma janela dedicada ao DVR. Em DVR web, mova a aba para uma janela separada do navegador, deixe essa janela restaurada e trabalhe em outra janela sobreposta. A captura é da janela escolhida. Windows Graphics Capture não fixa uma aba específica dentro de uma janela que alterna abas. Captura dedicada de conteúdo do navegador exigiria um adaptador com autorização própria. Não trocamos a captura da janela por captura do monitor ou do aplicativo em primeiro plano.

- Valide em sequência com a fonte de seis câmeras em movimento: janela em primeiro plano, janela totalmente coberta por outro aplicativo, alternância repetida com Alt+Tab, minimização e restauração. A minimização pode interromper a produção de quadros, mas a restauração da mesma janela pode retomar após verificação. Uma janela coberta continua selecionada, ainda que o aplicativo de origem possa limitar o próprio desenho.
- Valide recuperação com hardware e, em uma máquina que use WARP, repita o cenário. Registre um acontecimento com três JPEGs e um MP4 antes e após a interrupção. Confira no backend descartável que os timestamps não atravessam o intervalo sem captura e que as outras janelas não foram gravadas.
- Confirme que fechar/substituir a janela ou bloquear a sessão ainda revoga a captura. Redimensionamento que mude a geometria ou troca de canal/aba pode exigir nova confirmação. O mapa e os vínculos permanecem disponíveis.
- O watchdog deixa de tratar 4,5 s sem quadro como revogação. Ele suspende a disponibilidade e espera por quadros novos enquanto o processo nativo responde. A ausência de atividade no canal nativo por 30 s encerra a sessão. Compare esses dois casos na homologação.
