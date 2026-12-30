# Diagnóstico antes da instalação da dupla de visita

O arquivo `preflight_vm.py` roda sozinho com Python 3.9 ou mais recente no host Linux. A checagem do serviço considera o interpretador real da unit, `/usr/bin/python3`, que precisa ser 3.11 ou mais recente. É possível estimar a capacidade antes de instalar o receptor.

Execute primeiro como usuário comum no host da VM Cloud. O exemplo considera a entrada e o caixa a 512 kbps cada. Os números são ilustrativos. Use os limites efetivos dos dois fluxos na ordem caixa e entrada.

```bash
python3 -IB preflight_vm.py --slot 23 --port 21023 --kbps 512 512
```

- Sem argumentos, simula 1.024 kbps por canal e mantém a taxa como pendência. O slot padrão 23 e a porta 21023 são candidatos. A ferramenta não reserva nenhum deles.
- Passe `--volume-gib` para testar o tamanho proposto para a **nova** imagem e `--other-growth-gib` para considerar também o crescimento projetado das outras cargas no mesmo disco. Omitir a segunda opção deixa uma pendência. Só use zero se confirmado. O espaço livre medido já desconta imagens existentes.
- `--namespace-id` aceita o UUID planejado para a rede privada da VM e permite detectar um diretório, namespace, imagem ou cadastro preexistente. Não informe chaves, credenciais nem IDs das câmeras.
- O script lê somente metadados e binários instalados. Não chama `cloudctl health`, não altera serviços ou firewall, não monta volumes, não lê gravações e não tenta login. Se a leitura do inventário privado, de um binário ou das regras nftables exigir privilégios, peça a um administrador autorizado que execute a mesma cópia revisada em terminal local. Preserve permissões e proprietários. Com acesso insuficiente o resultado permanece incompleto.

## Interpretação do JSON

`blocked` indica ao menos uma verificação reprovada. `incomplete` indica medições ausentes ou inacessíveis. `manual_review` permite prosseguir para a revisão operacional. Códigos de saída respectivos 3, 2 e 0. Argumentos inválidos retornam 64. A saída mantém `ready: false` mesmo após passar nas checagens. Não há liberação automática.

Os grupos de `storage.filesystems` mostram `freeBytes` do sistema de arquivos, `reserveBytes` que devem permanecer livres, `growthBytes` projetados para a imagem e as demais cargas informadas e `shortfallBytes` que faltariam. O cálculo agrupa os caminhos pelo dispositivo. Se a pasta de imagens ainda não existe, mostra uma projeção provisória usando o disco de `/var/lib`. Repetir após preparar o destino e imediatamente antes da instalação. Em armazenamento compartilhado, thin provisioning ou quotas, conferir também limites do provedor e crescimento nos demais discos.

**A imagem do Agent e a folga da VM são contas diferentes.** O diário de fechamento exige 22 GiB mais 65.536 bytes livres tanto na raiz quanto no diretório de segmentos da câmera. Uma imagem tradicional de 2 a 8 GiB falha mesmo que a raiz tenha espaço. Para a dupla, o cálculo considera o perfil de visita que utiliza uma imagem nova dedicada. Não redimensionar uma imagem legada. Só contabilizar a retenção de 30 horas nesse volume se o destino do arquivo temporário realmente estiver nele. Se estiver fora, refazer a previsão para os discos efetivos antes da instalação.

| Taxa por canal | Imagem mínima calculada | Espaço livre mínimo antes da nova imagem, se raiz compartilhada |
| --- | ---: | ---: |
| 512 kbps | 44 GiB | 68 GiB |
| 1.024 kbps | 62 GiB | 86 GiB |
| 2.048 kbps | 98 GiB | 122 GiB |

A tabela usa dois fluxos e exclui o crescimento das demais cargas. A imagem inclui 30 horas de segmentos, uma hora de sobreposição, mais 35 minutos de buffer separados, margem de 20% sobre a mídia, 128 MiB para dois diários, 1 GiB de trabalho e o piso de 22 GiB mais 65.536 bytes. A projeção deixa 10% da imagem para custos do sistema de arquivos e arredonda para cima. A raiz deve conservar 24 GiB livres. Em discos separados a pasta de volumes e `/var/lib` devem conservar pelo menos 20 GiB em cada dispositivo. Essas margens não provam duração nem garantem o desempenho.

O cálculo usa a RAM disponível e a cota visível do cgroup, preservando 2 GiB após descontar os limites de 1.024 MiB do Agent e 192 MiB do receptor. A razão de carga usa o maior valor de 1, 5 e 15 minutos dividido pela capacidade de CPU. Acima de 0,70 a checagem bloqueia. Repetir em horário de pico. Não incluem inferência, ampliação de outros serviços ou o consumo de RAM do PDV.

## Rede, versões e aceite

A verificação local cobre o inventário disponível, as interfaces previstas, o TCP em escuta, as tabelas próprias do firewall e DNAT explícito de porta simples. Confirmar manualmente regras com intervalos, conjuntos ou tabelas de terceiros, isolamento entre organizações, permissões do provedor e acesso externo. Como a checagem busca conflitos antes do cadastro, uma instalação já cadastrada ocupa seus próprios recursos.

Por padrão não há consulta externa. Com `--gateway-host` é feita uma resolução DNS do subdomínio direto autorizado da MonitorIA. Com `--test-tls` adicional é negociada uma única sessão TLS 1.2, sem autenticação de cliente ou vídeo, apenas se o nome apontar a um único IPv4 público da própria VM. O certificado é verificado com a cadeia de confiança do host. O DNAT de entrada pode tornar o resultado local inconclusivo. Confirmar o acesso e a confiança do certificado em Android fora da VM.

O hash do Agent é comparado ao runtime fixado. As assinaturas de texto do comando IPC e do diário no binário são indícios de compatibilidade. O recebimento do pacote oficial de FFmpeg e FFprobe é conferido pelo registro local. Antes de aceitar o piloto, validar a montagem real, a dupla exata configurada no processo, os fechamentos e seus horários, cobertura independente das duas câmeras, gravação e recuperação ao longo do ciclo de retenção, destino privado em R2 e uma revisão completa de visita. O diagnóstico não concede acesso nem comprova nenhuma dessas etapas.
