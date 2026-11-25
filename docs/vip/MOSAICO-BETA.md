# MonitorIA VIP Mosaico · base de desenvolvimento

A branch `feature/vip-agent-mosaic-1.0.0` parte de `46c9d2ff4b67ba30123aa839426c03ad89a096ed`, a revisão do instalador convencional assinado na execução 45631044392. A homologação do Windows convencional ocorre em paralelo. A distribuição da Beta depende da homologação de ambos os fluxos.

## Simulador de DVR/VMS

Na raiz do repositório, com as dependências Node instaladas, execute:

```sh
node tools/vip-mosaic-simulator/server.mjs
```

Abra a URL local impressa no terminal. Escolha o layout, Full HD ou 4K e o cenário sintético. Os três links de grupo abrem páginas independentes com 24, 24 e 16 quadros. Mova cada aba para uma janela separada para exercitar uma futura captura Windows por janela. O cenário pode ser reiniciado para repetir a sequência. O servidor escuta apenas em loopback e serve o simulador com os próprios desenhos sintéticos em Canvas.

Cada grupo usa um cabeçalho próprio no título da janela e cada quadro tem rótulo e relógio. Os cenários cobrem fluxo de pessoas, abertura e fechamento, fila, entrega, movimento simultâneo, iluminação, imagem congelada, quadro preto, desconexão e menu sobreposto. A indicação «SEM SINAL» existe no simulador para testar uma futura classificação visual. Uma aplicação real deve confirmar o conteúdo usando evidência apropriada ao VMS capturado.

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

O renderizador recebe uma gravação de janela já autorizada e o intervalo verificado para a câmera. Confere janela, revisão, resolução e intervalo, gera MP4 sem áudio e JPEG apenas do recorte e valida a duração no FFprobe. Testes com cores diferentes em quadros adjacentes decodificam todos os pixels das evidências para conferir as bordas.

O núcleo exige uma identidade atual de fonte por câmera. Sem esse dado, classifica a captura como indisponível. Uma troca de fontes exige nova confirmação mesmo quando a janela e a resolução continuam iguais. A origem confiável dessa identidade ainda precisa ser implementada na integração com o VMS.

O contrato de análise agrupa 4, 6, 8, 12, 16 ou 24 candidatos, limitando imagens e bytes. Aceita apenas câmeras autorizadas do mesmo grupo e organização. Cada resposta precisa conter todos os slots esperados, uma vez cada. O recibo do provedor é registrado antes da validação semântica e representa uma chamada. O rateio por câmera é analítico. Falhas sem custo confirmado mantêm a reserva.

A migração local prepara pilotos desabilitados por padrão, autorização de câmera por projeto e instalação, orçamento e registro idempotente em `usage_events`. A página interna `/dashboard/admin/vip-mosaic` fica atrás de `MONITORIA_VIP_MOSAIC_ADMIN_ENABLED=true` e da autenticação de operador. Ela distingue valores confirmados e em reserva. A disponibilidade de captura exige a telemetria da futura integração.

## Desempenho medido no simulador

No ambiente Linux de desenvolvimento, o comando abaixo processou 100 observações depois de oito aquecimentos. Cada observação percorreu 64 quadros, distribuídos em duas janelas 4K e uma Full HD.

```sh
node --import tsx tools/vip-mosaic-simulator/benchmark.ts
```

| Medida | Resultado |
| --- | ---: |
| Tempo mediano por observação | 15,34 ms |
| Percentil 95 | 18,17 ms |
| CPU do processo nas 100 observações | 1.598,19 ms |
| RSS ao final | 115,1 MiB |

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
