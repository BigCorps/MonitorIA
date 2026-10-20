# Agent Android privado — plano de implementação e critérios de entrega

Estado: implementação nativa em `android-agent/` nesta PR. Debug e release unsigned compilados; assinatura definitiva, distribuição privada e homologação física ainda não concluídas. Evidências e limitações em `android-agent/README.md` e `work/ANDROID-PRIVATE-AGENT-VALIDATION.md`.
Base inspecionada: MonitorIA main 716da00d087defe207958abc0a13a7a1990f85ac.
Ambiente de execução recuperado em20/10/2026; gates locais executados. Não há binding de assinatura persistente e a API GitHub retornou `private:false`: publicação de binários bloqueada.

## Escopo autorizado

Aplicativo nativo independente do dashboard/TWA, distribuído por APK privado apenas a projetos específicos. Sem Play Store, download público no site ou alteração dos instaladores Windows/Linux 1.0.4. Primeiro equipamento alvo: Gertec SK210 com Android13. Projetar inicialmente para a configuração restrita de2GB RAM/16GB; há documentos oficiais com4GB/32GB, identificar a variante por diagnóstico. Uma câmera por padrão; máximo absoluto duas, segunda dependente da validação com o PDV.

## Produto e instalação

1. APK com package próprio e chave de assinatura persistente exclusiva, mantida fora do Git e dos logs.
2. Diagnóstico inicial informa compatibilidade, RAM/espaço disponíveis, codecs, energia, permissões e restrições de execução. Detectar ABIs suportadas; não presumir processo64bits a partir da CPU.
3. Pareamento por código do dashboard, habilitado pelo servidor somente para projetos autorizados. Não basta confiar em platform/version/projectId enviados pelo APK.
4. Configuração local das câmeras IP, com validação do fluxo secundário. Captura da câmera interna do totem fora do escopo inicial. Credenciais RTSP privadas, sem exportação para logs/telemetria.
5. Tela de estado e comando explícito iniciar/parar; notificação persistente enquanto houver serviço ativo.
6. Instalação pode exigir liberação do fornecedor/MDM. Detectar e explicar bloqueios; não contornar controles do totem. Não adquirir Device Owner por conta própria.
7. Atualização privada preserva assinatura, package, dados, câmera e fila. Sem baixar/executar código arbitrário ou APK silencioso fora das permissões efetivamente concedidas.

## Arquitetura proposta

Módulo separado `android-agent/`, Kotlin, componentes Android nativos e processamento limitado. Versões do toolchain/dependências só serão fixadas após leitura das documentações atuais e disponibilidade do ambiente. Não reutilizar o executável Bun Linux no Android.

- Serviço responsável por lifecycle e supervisão de câmera.
- Transporte RTSP/H264 validado e decodificação por hardware quando realmente disponível. Avaliar biblioteca mantida, licença, acesso a quadros e comportamento sem player visível antes de escolher. Não tratar Media3 como extrator pronto nem usar FFmpegKit aposentado sem auditoria.
- Detector leve de alteração/movimento e seleção de evidência; classificação de IA no backend.
- Persistência transacional local de fila e arquivos de evidência, com IDs estáveis e confirmação explícita do servidor antes de apagar.
- Cliente HTTP com allowlist de origens, TLS, timeouts, backoff, hash dos bytes transmitidos, idempotência e reassinatura em redirecionamentos autorizados.
- Telemetria de quadros recebidos por câmera, idade da última captura, reconexões, fila, bytes, disco, erros e limitação de recursos. Não usar existência do serviço como prova de monitoramento.
- Avisos, Pesquisa IA, consentimentos, créditos e PDV continuam no backend. Sem acesso à API do PDV, leitor, impressora, PIN pad ou provedores de mensagens pelo APK.

## Segurança e protocolo

Portar vetores do contrato real em `agent/src/v104/request-proof.ts`:
`MONITORIA-AGENT-POP-V1\n{agentId}\n{keyId}\n{METHOD}\n{pathname+search}\n{timestampMs}\n{nonce}\n{bodySha256}\n`.
Header `x-monitoria-installation-proof`: JSON pop-v1 em base64url, com assinatura Ed25519 e chave pública compatível com o backend. Provar interoperabilidade por vetores fixos Node/Kotlin antes de permitir matrícula.

Validar suporte Ed25519 e armazenamento no equipamento. Não afirmar que Ed25519 é não exportável/TPM/StrongBox sem comprovação; se a chave Ed25519 for de software, protegê-la com cofre cifrado por chave Android Keystore, registrar a limitação e testar recuperação. Backup de dados sensíveis desabilitado, sem exportar chave/RTSP/bearer.

Pareamento Android precisa de política própria no backend: a rota atual só cria grant automaticamente para version1.0.4. Não declarar versãoWindows falsamente para passar pelo gate. Criar autorização explícita por projeto/plataforma, mantendo grant temporário e prova de posse. Perda de chave não pode liberar bearer isolado ou sobrescrever chave cadastrada.

## Continuidade e orçamento de recursos

Definir limites numéricos mediante medição, não prometer CPU/RAM sem benchmark.
- Uma conexão/decoder por câmera; máximo2; limites também no servidor.
- Redução de resolução/amostragem sob pressão de recursos ou temperatura.
- Limitação deve registrar perda/redução de cobertura, sem manter indicador verde enganoso.
- Fila limitada por bytes/idade e reserva mínima de disco; preservar evidência pendente e tornar qualquer descarte observável.
- Nenhuma gravação contínua ilimitada. Decidir buffers de evidência e política de retenção conforme plano real.
- Reconexão/watchdog independente por câmera, descarte de referências temporais antigas e preservação de acontecimento interrompido.
- Nunca encerrar/reiniciar o PDV ou alterar seus periféricos. Ausência de acesso à saúde de outro app não prova ausência de impacto.

## Serviço contínuo Android

Verificar classificação correta do foreground service com as regras atuais. Não usar dataSync/mediaProcessing ou mediaPlayback como atalho para vigilância24/7. Documentar justificativa do tipo escolhido e testar no Android13 e nas versões adicionais suportadas. Sideload não remove limites do sistema.

BOOT_COMPLETED, modo quiosque, tela apagada, Doze e retomada dependem das permissões/firmware/MDM efetivos. Detectar serviço parado e falta de heartbeat. Device Owner é opcional e depende de autorização/provisionamento do cliente. Não prometer reinício automático antes de testar.

## Gates obrigatórios

A — Projeto compila, lint e testes unitários; dependências/licenças revisadas; nenhum segredo no APK.
B — Protocolo backend: pareamento válido/inválido/expirado, projeto não autorizado, grants, prova, nonce repetido, corpo/URL alterados, relógio, revogação e troca de chave.
C — Captura com servidor RTSP de teste: H264, perda/retorno de rede, decoder travado, duas câmeras isoladas, detector após reconexão, timestamps e evidências.
D — Fila: offline, reinício, armazenamento cheio, resposta perdida e confirmação repetida sem duplicação ou exclusão prematura.
E — Android instrumentado: serviço, permissão negada, tela apagada, boot, restrições de energia, memória, temperatura simulada e upgrades preservando dados.
F — Build release assinado com chave persistente; verificar package/version/certificado/hash; artefato privado com acesso autorizado e instruções de instalação/remoção.
G — SK210 físico junto ao PDV: medir antes/depois latência do fluxo de venda e periféricos, memória, temperatura e estabilidade prolongada. Começar com1câmera; habilitar2somente após aprovação de desempenho. Teste físico é do cliente com acompanhamento por telemetria.

## Critério para avisar ao responsável

Só entregar para o cliente após gatesA–F comprovados no SHA exato. Informar claramente que é piloto privado e gateG ainda é teste real. Fornecer APK acessível, checksum, versão, instruções, limitações e plano de reversão. Não declarar compatibilidade geral com marcas/variantes ou funcionamento24/7 homologado sem evidência.

## Próxima execução

Quando houver ambiente funcional: continuar nesta branch, reler main/AGENTS e contratos; implementar o módulo Android e política backend em passos revisáveis; executar os gates, sem merges/deploys/publicações não necessários. Não pedir credenciais ou testes técnicos manuais ao responsável; segredos de assinatura devem ser provisionados por canal seguro quando necessários.

Fontes de hardware:
- https://www.gertec.com.br/produtos/smart-kiosk-sk210/
- https://www.gertec.com.br/wp-content/uploads/2025/03/SK210.pdf
- https://www.gertec.com.br/wp-content/uploads/2024/11/Manual_Usuario_SK210_R04.24.pdf
