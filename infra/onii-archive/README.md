# Preservação antecipada do arquivo fiscal Onii em Linux

Componente optativo para o arquivo móvel de **30 horas** de uma única câmera por processo. O código público V4, a autenticação e o contrato da montagem fiscal continuam como na revisão de origem. Nenhum serviço é instalado ou ativado pela presença deste diretório.

## O que muda

O processo V4 verifica o buffer em ciclos de dez segundos e espera pelo menos cinco segundos após a última escrita. A limpeza local pode retirar um arquivo nesse intervalo ou enquanto o FFmpeg ainda escreve. A existência de saltos de sequência, por si só, não identifica a causa.

- O observador Linux usa inotify no diretório da câmera já autorizada. Na criação de cada TS, abre um descritor somente para leitura e observa o fechamento do escritor no próprio arquivo. Se a limpeza remover o nome nesse intervalo, o descritor ainda permite copiar os bytes após o fechamento.
- O limite simultâneo é de 12 descritores de segmentos com validade de 30 segundos. Há verificação de identidade do arquivo, tamanho, pacotes MPEG-TS e autorização até o momento de criar o vínculo no arquivo privado. O link nunca substitui um original existente. Não se modifica a data do original nem a numeração.
- A varredura periódica continua para recuperar notificações perdidas. Ela só copia após observar um sucessor da mesma geração e validar os pacotes. Se a câmera ficar offline antes de gerar um sucessor e o observador não tiver visto o fechamento, o último segmento pode faltar.
- A verificação de cópias do Agent inclui as pastas temporárias `.sources` no ciclo normal antes de a venda ser importada. Só restaura lacunas delimitadas da mesma geração, com câmera, evento, nome, hora, tamanho e conteúdo coerentes. A restauração anterior de `.pinning` continua. Falhas de leitura, arquivos incompletos, perda de autorização ou limites de disco impedem a respectiva cópia.
- O observador, a varredura e os reparos compartilham a contagem do arquivo e um único orçamento. Mantêm o teto de 24 GiB e a reserva de 20 GiB livres. Não há nova conexão de vídeo, novo detector, endpoint, upload ou requisição de autorização adicional.
- O leitor não recria quadros ausentes nem junta sessões distintas. A montagem e a validação final seguem no helper V3. Uma câmera que não transmitiu o trecho ou um arquivo removido antes da abertura do descritor continuam sujeitos a lacunas.

## Verificação sem implantação

Na raiz do repositório em Linux com Python 3.10+, FFmpeg e FFprobe disponíveis, executar

```sh
python3 -IB -m unittest discover -s infra/onii-archive
```

O teste de integração gera um vídeo sintético. Simula a remoção de três segmentos durante a escrita e confere a montagem de uma janela de 140 segundos usando o helper original. Quando um segmento realmente falta, a validação fiscal ainda recusa o recorte.

Para gerar somente um candidato em diretório temporário privado, usar

```sh
tmp=$(mktemp -d)
python3 -IB infra/onii-archive/patch.py "$tmp/candidato.py"
```

O gerador exige o conteúdo exato da V4 revisada e recusa sobrescrever um arquivo existente. `--since-utc` aceita o marco administrativo em segundos de uma instalação que já concluiu a transição para 30 horas. Esse argumento apenas conserva a informação no log. **Não instalar em unidades com retenção de 72 horas ou transição ainda vigente.**

## Instalação e reversão por unidade

1. Verificar organização, câmera, origem ativa, helper, versão instalada, vigência, rotação, espaço e o último segmento de cada ângulo. Conferir os validadores de versão do leitor paralelo. A ativação exige autorização operacional específica.
2. Guardar os arquivos anteriores validados. Preparar a atualização de todos os validadores que dependem da versão do coletor. Nunca iniciar dois escritores no mesmo arquivo. Só trocar o coletor sem montagem ou transferência em curso. Preservar o serviço de câmeras e as evidências.
3. Confirmar a autorização e o progresso dos contadores na mesma execução de serviço. Em `CAPTURA_ANTECIPADA`, conferir `online`, avanço de `copied` ou `rescued` e ausência de crescimento contínuo de `expired`, `unavailable`, `limited`, `io_error`, `restarts` e `overflow`. `rescued` registra cópias cujo original foi removido após a abertura. `ORIGINAIS_SOURCES` registra cópias protegidas usadas para completar lacunas. Contadores reiniciam com o processo.
4. Em caso de falha, restaurar a versão anterior e os validadores correspondentes. Confirmar nova gravação, autorização e prazos. Não apagar segmentos recuperados.
5. Comparar novos saltos de sequência, reinícios de sessão e recortes fiscais por venda distinta. Comparar períodos equivalentes de movimento. A ausência de uma venda ou de telemetria não comprova sucesso.

## Preservação complementar de trechos parciais

Esta rotina privada usa a lista de janelas de 140 segundos que ainda estão pendentes no serviço fiscal. O operador deve manter o coletor normal ativo e limitar a autorização às duas câmeras da mesma unidade. O fluxo é opcional. O repositório não instala agendamentos nem contém credenciais.

- O adaptador da unidade verifica o relatório do dia civil anterior em Brasília, o vínculo da instalação e a autorização para as duas origens, inclusive até dez segundos de borda. Um relatório ausente continua pendente. Uma lista vazia confirmada dispensa a geração de arquivos.
- `partial_batch.export` recebe o dia, a lista já autorizada, as pastas privadas de CAIXA e GERAL, uma pasta temporária nova, a função de revalidação e `partial_media.parts`. Janelas idênticas usam um único recorte por ângulo. O número de pendências continua independente do número de janelas.
- O gerador lê somente segmentos preservados nas últimas 30 horas e recusa arquivos instáveis. FFprobe e FFmpeg trabalham com descritores selados e sem credenciais. Cada quebra de sequência, de sessão, de formato ou de continuidade temporal separa os trechos. Cada MP4 deve passar por decodificação. Os horários do índice são estimados.
- O adaptador deve interromper a execução quando a autorização expirar ou mudar. Ao receber `authorize(True)`, deve consultar de novo a lista e a permissão antes da entrega. As duas pastas de gravação permanecem intactas. A liberação local é conjunta e não há envio de mídia, alteração da fila, análise, publicação ou confirmação de venda.
- Em Linux, usar diretório privado descartável com limpeza automática em até 24 horas. Manter a saída inacessível até concluir a revalidação. O lote traz `CAIXA.zip`, `GERAL.zip` e `resumo.json`. Verificar tamanho e SHA-256 de cada ZIP por canal confiável. Cada ZIP contém `indice.json`, instruções e as partes disponíveis. A GERAL serve de contexto. Não somar os ângulos nem tratar ausência de imagem como ausência de produto.
- O processamento prioriza as janelas mais antigas. Por ângulo há limites de 400 janelas, 1.500 partes e 490 MiB de mídia, além do índice. A rotina reserva 230 MiB livres no volume temporário. Conferir `limite`, `revisar` e `sem_segmentos` mesmo quando a criação dos arquivos terminar com sucesso.

Para desativar, suspender apenas o agendamento auxiliar da unidade. Deixar os arquivos temporários vencerem no prazo vigente. O procedimento não depende de reiniciar os gravadores ou de distribuir uma nova versão do Agent.
