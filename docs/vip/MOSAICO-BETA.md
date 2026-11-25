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

O simulador e o núcleo são componentes de desenvolvimento. Captura nativa e classificação de menus e identificação de trocas de canais na mesma janela e resolução, consentimento e indicador no Windows, IPC protegido, pareamento, evidências em vídeo e integração com análise agrupada e telemetria são entregas seguintes. Nenhuma medição financeira, compatibilidade de fabricante ou assinatura do instalador VIP foi validada nesta etapa.
