# SK210 / Dreams Foods — candidato Android 0.2.17 (code 19)

## Incidente confirmado (20 nov 2026)
- A câmera Intelbras CAIXA – Ideal Life continuou online na API, mas vídeos fiscais e clipes comuns ficaram pendentes; o PDV relatou travamento.
- Consultas **somente leitura**: Agent 0.2.16 heartbeat e câmera online, análise de 3 fotos dos acontecimentos comuns concluída; vendas com clipes em pending/retry/unavailable, nenhum ready no recorte; 11 clipes de acontecimentos pendentes sem tentativa.
- A integração PDV Legal, duas zonas e os vínculos fiscais estavam presentes; nenhuma alteração no Supabase é necessária.
- Logs de Storage no período exibiram URLs de upload assinadas, sem operações de upload de MP4 concluídas no intervalo consultado. A etapa exata da falha não pode ser comprovada sem telemetria local.
- O estado térmico Android 3 é severo, medido no próprio SK210; manter pausas para >=4 e demais limites de recurso.
- Não atribuir causa exclusiva à MonitorIA sem diagnóstico do sistema do caixa; priorizar o terminal de vendas.

## Proteções desta versão
1. **Primeiro boot após atualização:** nenhum monitoramento automático até o operador iniciar explicitamente a versão nova; não herdar a aprovação de boot da versão anterior.
2. **Processamento de clipes:** desativado após atualização por padrão. Gravação H.264 direta e captura de ocorrências não mudam. Operador habilita o processamento de MP4/IA somente após confirmar que o caixa está responsivo.
3. **Limites da conferência fiscal:** preservar MP4 e preview enviados primeiro; limitar extração opcional das até 64 fotos a 75 segundos, deixando 35 segundos reservados para confirmação antes do prazo de 5 minutos do claim. Se a IA não puder ser enviada, vídeo pode ficar pronto com interpretação inconclusiva — nunca inventar contagem.
4. **Proteção de trabalho:** watchdog de uma etapa sem progresso por mais de 150 segundos (ou ciclo >265 s) suspende novos jobs de vídeo e mantém câmera, fila e fotos. Não prometer que um decoder nativo bloqueado será encerrado pelo watchdog.
5. **Diagnóstico:** heartbeat registra nome fixo da etapa de trabalho, habilitação, ocupação e idade da etapa, sem URL RTMP, token, imagens, cupom ou dados pessoais. Falhas registram código restrito à etapa da montagem, prévia, envio ou conclusão.
6. **Carga térmica:** estado 3 supervisionado somente com aprovação local; limite de CPU da versão anterior; estados >=4 continuam pausando. Evitar o processamento fiscal enquanto o caixa estiver lento.
7. **Sem mudanças:** IDs/certificado, câmera, Wi-Fi, URL RTMP salva, branch de Supabase, zonas dos dois PDVs, fonte fiscal, modelo Luna, outras versões Windows/Linux, dados e filas preservadas. Nenhum merge na main.

## Matriz obrigatória de validação (CI + inspeção independente)
- Kotlin/JVM: aceite de reboot somente após aprovação para a versão EXATA; estado 3 condicionado; 4/5/6 bloqueados; limite de duração e janela de ACK.
- Emulador Android 13: reinstalação do APK com mesma assinatura; reboot real; fila offline; rede local; MP4 H.264 original com segmentos e montagem completa de venda; imagens JPEG de 960px e 640px com orçamento; integridade de dados.
- Node/TypeScript/DB: venda como registro da timeline mesmo sem vídeo; vínculos fiscais, terminal/zona, autenticação, claim token, timestamps e não duplicação; sem reprocessar eventos anteriores sem mídia.
- Cenários de falha: fonte RTMP ausente, início do vídeo fora do ring, falha de upload, visualização muito demorada, worker sem progresso, boot após upgrade, modo de vídeo desabilitado e temperatura crítica.
- Review de segurança por Codex (se disponível no fluxo GitHub) deve inspecionar: privacidade, bloqueio no servidor, idempotência de claim, falta de limites, alocação nativa, risco de thread parada, consumo no PDV, ausência de regressões.
- Mesmo com CI verde, **a versão NÃO é homologada** até avaliação real no SK210. Não há garantia honesta de ausência absoluta de regressões sem o hardware.

## Homologação física futura — por etapas, preservando o PDV
0. Equipe local recupera primeiro o PDV de vendas. Nenhum teste durante pagamento em andamento.
1. Instalar 0.2.17 **por cima**, sem limpar dados. No primeiro reinício a MonitorIA não inicia sem aprovação do operador.
2. Confirmar primeiro que o PDV está responsivo. Iniciar somente captura e verificar câmera/MP4 ring e acontecimentos leves com vídeos fiscais DESATIVADOS.
3. Após estabilidade, ativar **processamento de vídeos e conferência fiscal**. Validar um atendimento real do caixa esquerdo com MP4 pronto, preview, 3 imagens e análise com interpretação válida/inconclusiva, em janela de trabalho normal. Se caixa desacelerar, desativar a opção imediatamente.
4. Validar uma venda de cada caixa separadamente. Confirmar filial e terminal em cada registro, sem duplicatas ou troca de zonas.
5. Com operação estável, testar Wi-Fi de maneira controlada e reinício fora de horário comercial. Reservar IP do SK210 no roteador.
6. Expandir aos outros mercados **somente após** 7 dias de estabilidade real, com consumo térmico e fila dentro dos limites.

## Critérios de bloqueio
- Qualquer reinicialização inesperada, congelamento de vendas ou falha de pagamento no PDV.
- Uploads de vendas permanecem pendentes apesar de vídeo habilitado e ring disponível.
- Fotogramas com qualidade incompatível, vídeo pronto sem integridade, associação fiscal trocada, falha de autorização ou uso em estado térmico >=4.
- Não publicar na main, não distribuir aos outros mercados até retirada dos bloqueios.
