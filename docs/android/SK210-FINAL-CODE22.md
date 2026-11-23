# Dreams Foods e SK210

## Candidata privada

A versão `0.2.20-private` tem versionCode 22 e mantém o pacote `cam.monitoria.agent.privatepilot`. A base é `e79a676fe9a8f5835404f268efeab374f4711610`, revisada na PR #194. A atualização em campo depende do certificado original e conserva o cofre, a fila e a configuração da fonte. A aprovação de boot e a habilitação do processamento pesado são específicas da versão instalada.

## Correções

- Cada clipe comum informa progresso no poll, montagem, upload e confirmação. O watchdog mede 150 segundos na mesma etapa. Um ciclo pode concluir trabalhos independentes sucessivos sem somar seus tempos como se fossem um travamento.
- Os workers consultam a autorização local, o prazo da configuração e a proteção de recursos entre etapas, inclusive na espera por segmentos e antes de abrir os próximos extratores. O nível crítico suspende novos processamentos. No nível 3 supervisionado, a amostragem fiscal é espaçada e o fallback para decodificação em resolução integral é desabilitado.
- A montagem, a decodificação e a retenção usam o mesmo executor de mídia. O envio de acontecimentos e o heartbeat continuam no executor de rede. Quando o enriquecimento das fotos demora, o acontecimento pode seguir com as imagens duráveis originais. O gravador RTMP continua copiando H.264 diretamente. Uma reconexão preserva os segmentos que a montagem ainda está lendo.
- Cada claim fiscal tem um orçamento monotônico desde o GET. MP4 e preview compartilham o tempo disponível, incluindo a leitura e o hash anteriores ao HTTP. A conclusão dispõe de 65 segundos de reserva. Depois dos dois uploads íntegros, uma confirmação independente da extração opcional pode concluir com IA inconclusiva se o decoder travar. A confirmação em andamento pode terminar após a pausa local. Os arquivos que o decoder ainda usa ficam protegidos.
- O preview é finalizado por troca atômica de arquivo. Uma confirmação incerta mantém as mídias locais. A manutenção leve expira trabalho local de 24 horas também com os vídeos desligados, gravando um registro de perda antes da exclusão. O backend pode encerrar novas tentativas fiscais após cinco claims ou depois que a janela nominal da fonte de 35 minutos expira.

## Evidência recuperada

- PR #192, `513d28c`: os gates sintéticos e a assinatura terminaram. A publicação do workflow [44835883902](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/44835883902) falhou. A revisão encontrou lacunas no watchdog, na pausa e na retenção.
- PR #193: o SHA intermediário `df0c190` teve falha na publicação do workflow [44836631321](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/44836631321). O SHA final `c5d5f49` passou e gerou o [manifesto code20](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/android-preview-c5d5f499e8c4-44836899223).
- PR #194: o [manifesto code21](https://github.com/BigCorps/MonitorIA-Downloads/releases/tag/android-preview-e79a676fe9a8-44839775109) registra 69 testes JVM, 32 Android 13, 22 Node, 48 PostgreSQL e 41 do driver de publicação. O SHA final recebeu revisão sem novos achados naquele diff. Ele corrige o tempo do POST opcional de IA, e o code20 já exige início explícito ou autorização exata de boot.

## Produção, somente leitura

Em 21/11/2026, a organização Dreams Food - Ideal Life tinha vendas nos dois terminais da filial 37766. Os dois vínculos `draft` são o estado consultado pela integração do piloto para duas zonas distintas. Às 00:56 UTC, havia 472 partes fiscais prontas e 35 indisponíveis no histórico, incluindo 18 `source_expired_before_capture` e 7 `video_capture_or_upload_failed`. Dos 85 clipes comuns pendentes naquele momento, 66 tinham `event_video_capture_failed` e 14 estavam na janela nominal de 35 minutos, cuja existência local requer confirmação no equipamento. A leitura do banco não comprova que um MP4 local antigo ainda exista.

## Próxima instalação supervisionada

1. Conferir identidade do pacote, SHA-256 e certificado com o manifesto do candidato. Atualizar por cima da instalação existente.
2. Abrir a versão manualmente com processamento pesado desligado. Fazer uma venda por terminal e conferir horário, filial, terminal, câmera e zona. A venda precisa aparecer mesmo antes do vídeo.
3. Com o PDV responsivo, habilitar os vídeos. Conferir MP4 comum e fiscal, as três fotos do painel, a conferência associada e a ausência de duplicatas após uma reconexão.
4. Observar CPU, memória livre, espaço, temperatura e responsividade do PDV. Exercitar o nível 3 supervisionado e o nível crítico quando o Android os reportar, sem forçar aquecimento do caixa. Testar tela apagada, pausa e reinício conforme a política do equipamento.
5. Verificar recuperação depois da mudança de Wi-Fi ou da perda temporária de internet. A conclusão dentro do claim depende da rede, do processo em execução e da disponibilidade da CPU durante a suspensão do Android.
