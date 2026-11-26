# MonitorIA VIP Mosaico · base de desenvolvimento

A branch `feature/vip-agent-mosaic-1.0.0` parte de `46c9d2ff4b67ba30123aa839426c03ad89a096ed`, a revisão do instalador convencional assinado na execução 45631044392. A homologação do Windows convencional ocorre em paralelo. A distribuição da Beta depende da homologação de ambos os fluxos.

## Simulador de DVR/VMS

Na raiz do repositório, com as dependências Node instaladas, execute:

```sh
node tools/vip-mosaic-simulator/server.mjs
```

Abra a URL local impressa no terminal. Escolha o layout, Full HD ou 4K e o cenário sintético. Os três links de grupo abrem páginas independentes com 24, 24 e 16 quadros. Mova cada aba para uma janela separada para exercitar uma futura captura Windows por janela. O cenário pode ser reiniciado para repetir a sequência. O servidor escuta apenas em loopback e serve o simulador com os próprios desenhos sintéticos em Canvas.

Cada grupo usa um cabeçalho próprio no título da janela e cada quadro tem rótulo e relógio. Os cenários cobrem fluxo de pessoas, abertura e fechamento, fila, entrega, movimento simultâneo, iluminação, imagem congelada, quadro preto, desconexão e menu sobreposto. A indicação «SEM SINAL» existe no simulador para testar uma futura classificação visual. Uma aplicação real deve confirmar o conteúdo usando evidência apropriada ao VMS capturado.

## Homologação Windows 1.0.0-beta.2

A prévia usa a janela autorizada durante toda a recuperação. Ao mudar o tamanho da janela, a captura libera o quadro e recria o pool. A leitura da GPU usa apenas a região válida de ContentSize e aguarda o resultado da cópia sem bloquear o Map. Uma imagem estática pode permanecer em exibição. Se a janela for minimizada, a prévia é limpa e aguarda uma imagem atual ao restaurar. A captura para se o item fechar, a sessão bloquear ou a identidade da janela deixar de corresponder.

A primeira imagem recebe até 12 segundos. Uma cópia pendente recebe até 4 segundos. Uma falha recuperável pode acionar até três retentativas na mesma janela, com 500 ms, 1 s e 2 s de espera. A partir da segunda tentativa, a prévia pode experimentar WARP no mesmo Windows Graphics Capture. O Windows continua aplicando as permissões da janela.

Na homologação, confira imagem inicial, redimensionamento, maximização, mudança entre monitores com escalas diferentes, imagem sem movimento por mais de 12 segundos, minimização e restauração, **Copiar diagnóstico**, exportação do BMP, fechamento da janela e bloqueio da sessão. Confirme que trocar ou reabrir a janela exige nova autorização. Registre se a GPU foi hardware ou WARP. O botão copia apenas etapa, HRESULT, dimensões, identificadores de modelo da GPU, DPI e contadores. Os testes de compilação não substituem esta sessão gráfica.

## Configuração visual local

Abra **Configurar quadros** para detectar as divisórias da imagem do simulador ou abrir uma imagem BMP da prévia Windows. O editor exibe miniaturas, medidas, proporção e número por quadro. É possível usar uma grade, desenhar, mover, redimensionar, excluir e nomear várias câmeras. Relendo a mesma proporção, o mapa mantém coordenadas normalizadas para nova conferência. A exportação guarda o identificador do quadro, o nome de operação, o nome sugerido quando disponível e os recortes. A imagem fica fora desse mapa.

A leitura de texto é opcional e depende da API OCR local do navegador. A geometria e os nomes confirmados compõem um mapa para revisão. A validação da origem dos quadros em uma janela real exige um sinal confiável do VMS ou reconfirmação. No simulador, o mapa de fontes é conhecido no momento do desenho. Um quadro com origem alterada é suspenso e os demais continuam disponíveis.

## Núcleo de quadros

- A geometria trabalha com coordenadas relativas e recortes sem sobreposição. A validação aplica o limite informado pelo chamador, até 24 quadros por janela e 64 por organização na validação do núcleo.
- A análise local usa a rotina de movimento da MonitorIA por recorte. Zonas ignoradas são individuais e também afetam a detecção de repetição de imagem.
- O módulo recebe identidade, revisão, resolução e classificação do quadro da futura camada de captura. Quadro atrasado, repetido ou sem verificação de conteúdo fica indisponível. Mudança confirmada de layout ou resolução requer nova autorização e revisão de vinculação.
- A sugestão automática usa divisórias visíveis e continua sujeita à confirmação do usuário. A repetição de pixels é um sinal local de falta de atualização. Cenas realmente estáticas exigirão confirmação de atividade da fonte quando o VMS oferecer esse dado.

```sh
node --import tsx --test test/agent-vip-mosaic.test.ts
node_modules/.bin/tsc --noEmit -p agent/tsconfig.json
```

O simulador e o núcleo são componentes de desenvolvimento. A prévia WGC requer validação em uma sessão gráfica Windows. A captura contínua depende da verificação de conteúdo e identidade de fonte, do IPC protegido, do pareamento e da integração da fila e telemetria. Não foram medidos custos de provedores nem homologados VMS comerciais. O instalador Beta ainda precisa ser integrado e assinado.

## Evidências e análise de grupo

O buffer circular local recebe segmentos finalizados de uma janela e revisão, com limites por idade, bytes e quantidade. A rotação preserva o arquivo em uso pelo renderizador. O renderizador recebe uma gravação de janela já autorizada e o intervalo verificado para a câmera. Confere janela, revisão, resolução e intervalo, gera MP4 sem áudio e JPEG apenas do recorte e valida a duração no FFprobe. Testes com cores diferentes em quadros adjacentes decodificam todos os pixels das evidências para conferir as bordas.

O núcleo exige uma identidade atual de fonte por câmera. Sem esse dado, classifica a captura como indisponível. Uma troca de fontes exige nova confirmação mesmo quando a janela e a resolução continuam iguais. A origem confiável dessa identidade ainda precisa ser implementada na integração com o VMS.

O contrato de análise agrupa 4, 6, 8, 12, 16 ou 24 candidatos, limitando imagens e bytes. Aceita apenas câmeras autorizadas do mesmo grupo e organização. Cada resposta precisa conter todos os slots esperados, uma vez cada. O recibo do provedor é registrado antes da validação semântica e representa uma chamada. O rateio por câmera é analítico. Falhas sem custo confirmado mantêm a reserva. O transporte OpenAI e DeepInfra recebe imagens individuais carregadas pelo servidor e envia apenas identificadores de slots. Os testes exercitam a formação das requisições e a leitura de recibos com respostas simuladas.

A migração local prepara pilotos desabilitados por padrão, autorização de câmera por projeto e instalação, orçamento e registro idempotente em `usage_events`. A página interna `/dashboard/admin/vip-mosaic` fica atrás de `MONITORIA_VIP_MOSAIC_ADMIN_ENABLED=true` e da autenticação de operador. Ela distingue valores confirmados e em reserva. A disponibilidade de captura exige a telemetria da futura integração.

## Fluxo integrado de validação

O script `validate-flow.ts` captura pixels e identidades no mesmo desenho do simulador em Chromium. Ele detecta movimento, grava vídeo local, extrai JPEG e MP4 por câmera, reabre a fila do Agent, agrupa candidatos e registra um recibo por lote na migração do piloto executada em PGlite. O teste também resgata um código VIP assinado, em local lógico dedicado, e confere que a instalação Standard continua ativa. Em seguida, cadastra cada grupo pela rotina assinada, rejeita replays, revisões antigas e câmeras fora do local. A troca de dois canais com dimensões iguais suspende a atribuição. O comando, o modo opcional de laboratório e as pendências Windows ficam no [handoff](HANDOFF-MOSAICO.md).

## Desempenho medido no simulador

No ambiente Linux de desenvolvimento, cada execução processou 100 observações depois de oito aquecimentos. Foram usadas uma janela Full HD para 12 câmeras, uma 4K para 24 e duas 4K mais uma Full HD para 64.

```sh
node --import tsx tools/vip-mosaic-simulator/benchmark.ts 12
node --import tsx tools/vip-mosaic-simulator/benchmark.ts 24
node --import tsx tools/vip-mosaic-simulator/benchmark.ts 64
```

| Câmeras | Mediana | Percentil 95 | CPU em 100 observações | RSS ao final |
| ---: | ---: | ---: | ---: | ---: |
| 12 | 2,77 ms | 3,05 ms | 297,07 ms | 76,9 MiB |
| 24 | 6,45 ms | 6,89 ms | 634,88 ms | 78,8 MiB |
| 64 | 15,85 ms | 20,22 ms | 1.641,88 ms | 99,5 MiB |

A medição cobre apenas recorte e detecção em imagens sintéticas pré-alocadas. Requisitos de hardware, consumo de GPU, captura WGC, gravação contínua e estabilidade prolongada dependem de medição no Windows.

| Teto por chamada | Chamadas para 24 candidatos com espaço no orçamento de imagens e bytes |
| ---: | ---: |
| 1 | 24 |
| 4 | 6 |
| 6 | 4 |
| 8 | 3 |
| 12 | 2 |
| 16 | 2 |
| 24 | 1 |

A tabela é uma contagem determinística. Custo, precisão, tokens e latência do provedor ainda precisam ser medidos com as mesmas cenas no fluxo individual e no agrupado. As metas VIP 12/24/64 continuam premissas comerciais para análise, sem promoção automática.
