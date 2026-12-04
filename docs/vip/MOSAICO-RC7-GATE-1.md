# MonitorIA VIP Mosaico RC.7 · Gate 1

## Auditoria e implementação

A fonte do Agent parte da RC.6, `3a3b05ffd4bbdfdf5d117bfb4222d0b6f9f149ef`. O backend parte da `main` `5e132070202e7e6554c7b7fa55c2c277d43ebd27`, que já contém o PR #244. A integração da base foi feita na branch exclusiva `codex/vip-mosaic-rc7`.

O [onboarding Standard](../../app/dashboard/standard-onboarding-frame.tsx) guia a ação a partir do estado real da etapa. O [contexto de câmera](../../app/dashboard/onboarding-camera-context.tsx) e a [prévia de configuração](../../app/dashboard/cameras/setup/camera-setup-preview.tsx) separam espera, carregamento e primeira imagem. O [perfil guiado](../../app/dashboard/cameras/guided-camera-profile.tsx) só oferece a ação seguinte quando seu pré-requisito está disponível. O [perfil de câmera](../../app/dashboard/cameras/[cameraId]/camera-profile-panel.tsx) concentra ferramentas avançadas fora da instalação. A RC.7 aplica esses padrões ao shell local. O [heartbeat Standard](../../app/api/agent/heartbeat/route.ts) e o [snapshot Standard](../../app/api/agent/cameras/[cameraId]/snapshot/route.ts) ilustram presença e autorização independente da primeira imagem, mas seguem vinculados aos contratos de instalações e câmeras Standard.

O desktop empacotado tem três telas com uma ação principal por vez. A tela inicial pede a janela das câmeras. O pareamento só é oferecido quando há uma imagem local recente e a instalação está sem vínculo. Antes de aceitar o código, o runtime confirma a sequência e a autorização da imagem com a captura nativa. A terceira tela abre o onboarding VIP. A UI de configuração antiga permanece disponível no simulador de desenvolvimento.

O launcher mantém o runtime sob um Job Object e oferece abrir e encerrar na bandeja. Fechar o Edge mantém o runtime ativo. Encerrar na bandeja aciona o fechamento do servidor, a interrupção da captura e a revogação do monitor local. O launcher tem um prazo de cinco segundos e fecha a árvore privada se o runtime não terminar. A opção de início no logon é por usuário e desmarcada por padrão. Ela inicia o runtime em segundo plano. A escolha e autorização da janela são ações novas após reiniciar o Windows. O identificador do instalador, os caminhos de dados, a identidade DPAPI, o formato dos mapas e o formato da fila foram mantidos.

### Falha observada na RC.6

O editor só habilitava a ação quando a geração e a sequência da imagem em exibição coincidiam com o alvo gravado ao confirmar o grupo. Uma atualização da imagem podia invalidar esse alvo. A rota local ainda exigia autorização operacional atual no backend, mapa local da revisão solicitada, exclusividade da sessão do grupo, confirmação nativa da sequência, dependências com caminhos absolutos e anexação a uma captura recente. Essas rejeições acabavam na mesma mensagem genérica. O primeiro diagnóstico remoto de operação só era agendado após a criação do monitor. A auditoria identifica esses caminhos como causas possíveis. A causa exata da tentativa em Windows não foi reproduzida.

## Contratos propostos para o Gate 2

| Contrato | Comportamento esperado |
| --- | --- |
| Presença da instalação | Requisição assinada da instalação pareada, com nonce consumido atomicamente e escopo de organização e instalação. Resposta separa presença, permissão de configuração e permissão operacional. Entrega respostas pequenas, com identificação de revisão e solicitação de prévia opcional. Presença independe de grupo, teste e análise. |
| Primeira imagem e atualização | O runtime obtém a imagem atual pelo mesmo canal nativo e valida geração, sequência e idade antes de codificar. O onboarding explica e solicita a autorização de envio da prévia de configuração. A prévia é enviada uma vez por origem autorizada, com novas imagens apenas mediante solicitação identificada e sujeita a limite de frequência. O navegador lê com sessão autenticada e escopo verificado. A imagem é temporária, sem URL pública e separada de evidência e faturamento. |
| Diagnóstico da instalação | Registro recente ainda que o monitor não tenha iniciado. Identifica a etapa e um código fechado, além de estado de conexão e captura, idade da imagem e revisão solicitada/aplicada. Preserva o diagnóstico por grupo da RC.6. Evita tela bruta, segredos, nomes livres de janela e logs de processos. |
| Fronteira de sincronização | O backend transmite apenas revisão aprovada para a instalação. Receber a revisão é distinto de aplicá-la. A confirmação local de aplicação exige evidência atual da mesma janela e continuidade de identidade. Uma imagem ambígua, alteração de geometria ou troca de origem impede processamento afetado até validação. |

A provável migration do Gate 2 é aditiva. Deve reter a última presença e o último diagnóstico por instalação, guardar um pedido de prévia de uso único e referenciar um objeto de armazenamento privado com expiração. O estado não deve atualizar o heartbeat Standard. Validar exclusão de objetos, chaves de tenant, replay, acesso de outra organização e permissões em banco descartável. A revisão completa de mapas remotos pertence ao Gate 4. Os limites de homologação pertencem ao Gate 5.

O Gate 1 implementa o ponto local `authorizedSnapshot(signal)` para o próximo transporte. Ele valida idade, sequência, geração e autorização nativa. O Gate 1 consulta o pareamento pelo contrato RC.6, mas ainda não envia a primeira imagem remotamente, não publica presença contínua e não arma o monitoramento a partir do painel. O próximo gate deve implementar essas ligações antes de oferecer um instalador de homologação.

## Verificação e próxima etapa

- `node --import tsx --test test/vip-mosaic-desktop-session.test.mjs test/vip-mosaic-verified-capture.test.ts` cobre os estados e a perda da autorização da imagem. As suítes VIP de captura, pareamento, reconfirmação, gravação e diagnósticos constituem a regressão adicional.
- `node test/vip-mosaic-desktop-browser.mjs` compila o desktop e abre o servidor empacotado em Chromium. O teste confirma CSP, exclusão do simulador, verificação do acesso local, seleção, código, painel e mensagem de imagem indisponível com respostas operacionais simuladas.
- Em Windows descartável, o smoke `scripts/test-vip-mosaic-desktop-windows.ps1` usa `-ExpectWindowSelector` para o primeiro controle da RC.7. Bandeja, logon, DPAPI, instalação por cima da RC.6 e seleção nativa dependem de Windows interativo.
