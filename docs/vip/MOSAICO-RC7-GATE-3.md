# MonitorIA VIP Mosaico RC.7 · Gate 3

Base `dc2b3676779c155c66a0b2332d9e5282f129e617` em `codex/vip-mosaic-rc7`.

O onboarding usa a navegação progressiva do [Standard](../../app/dashboard/standard-onboarding-frame.tsx), extraída para o mesmo [componente de etapas](../../src/components/onboarding-steps.tsx), mantendo os links, o CSS e os estados anteriores do Standard. O código destacado e a espera automática seguem o [pareamento existente](../../app/dashboard/site-pairing-code.tsx). A imagem carrega automaticamente como na [prévia Standard](../../app/dashboard/cameras/setup/camera-setup-preview.tsx). A identificação se apoia na imagem individual e no nome, como no [perfil guiado](../../app/dashboard/cameras/guided-camera-profile.tsx). A aparência usa o símbolo e as cores do VIP e a tipografia da aplicação.

## Jornada e persistência

- A página inicial explica qual instalador recebido precisa ser aberto e emite o código existente após a ação do cliente. A emissão é persistida sem guardar o código em texto legível. Se o navegador fechar antes do pareamento, a página volta à etapa de conexão e permite emitir outro código. Um vínculo já concluído dispensa um novo código.
- O status do backend conduz o avanço pelo pareamento, presença e primeiro JPEG do Gate 2. A imagem só pode ser usada para selecionar quadros depois de carregada no navegador e enquanto a captura é recente. A atualização sob demanda espera uma nova imagem confirmada e impede salvar com a imagem anterior durante a troca.
- A seleção permite conferir a sugestão geométrica, escolher uma divisão predefinida e marcar somente os quadros desejados. Usa as coordenadas normalizadas e a detecção do editor existente. Para identificar, prévias recortadas mostram uma câmera por vez e permitem nomes personalizados, preenchimento sequencial e aprovação em lote. O campo opcional de contexto fica salvo com o rascunho.
- Cada etapa confirmada é gravada por instalação em PostgreSQL. Atualizar a página ou abrir outra sessão retoma a última etapa confirmada. Alterações feitas no formulário se tornam persistentes ao avançar. A prévia vence conforme a política do Gate 2, enquanto a seleção e os nomes salvos permanecem. Os grupos operacionais existentes são consultados separadamente e reaparecem na conferência.
- A conferência mostra conectividade, imagem atual, confirmação da configuração e autorização. A confirmação exige revisão aplicada assinada da instalação. Para indicar operação ativa, exige ainda captura recente, direito comercial vigente, liberação operacional da instalação e observação da mesma revisão. O Gate 3 salva a seleção no site. A aplicação remota e a ação para iniciar a operação pertencem aos próximos gates.

O novo fluxo é selecionado por `MONITORIA_VIP_MOSAIC_RC7_ONBOARDING_ORGANIZATION_IDS`, somente no escopo de um piloto Mosaico já autorizado e para proprietário ou administrador. A variável vazia mantém o fluxo já disponível para o piloto. Nesta entrega, a habilitação foi exercitada apenas no laboratório.

## Contratos para o Gate 4

| Operação | Contrato |
| --- | --- |
| `GET /api/vip/mosaic/onboarding` | A sessão seleciona a organização. Entrega identificador da instalação, presença, captura, imagem e solicitação pendente, limite administrativo, rascunho, câmeras existentes e confirmações operacionais. |
| `POST /api/vip/mosaic/onboarding` com `action: "selection"` | Recebe `previousRevision`, `imageId` e os quadros selecionados com identificadores e retângulos normalizados. Confere a imagem atual, a presença recente, as dimensões efetivas, o limite, o tamanho mínimo e a ausência de sobreposição. Salva o estágio de nomes e gera uma revisão. |
| `POST /api/vip/mosaic/onboarding` com `action: "names"` | Recebe a revisão anterior e um nome e contexto por quadro já selecionado. Preserva a geometria e registra a revisão de conferência. Não cadastra câmeras operacionais nem inicia o trial. |
| `GET /api/vip/mosaic/setup?installation=<uuid>&image=1&preview=<uuid>` | Complemento compatível ao Gate 2. O identificador opcional fixa a imagem exibida à imagem de referência. Uma imagem substituída ou vencida retorna 404. |

A [migration](../../supabase/migrations/20261203202000_vip_mosaic_rc7_onboarding.sql) mantém um rascunho isolado por instalação com identificação estável, revisão, geometria, tamanho da imagem, origem e nomes. A escrita compara a revisão esperada dentro da transação e bloqueia a instalação durante a alteração. As funções e tabelas ficam restritas ao papel de serviço. O limite advém do piloto e, quando configurado, do limite do trial. O Gate 4 pode usar essa identificação e revisão para construir o editor completo, registrar o mapa operacional e confirmar a sua aplicação. Desenho, redimensionamento e movimentação livres permanecem no escopo do Gate 4.

## Validação reproduzível

```sh
bash scripts/validate-vip-mosaic-gate3.sh /tmp/monitoria-gate3-capturas
node --import tsx --test test/vip-mosaic*.test.ts test/vip-mosaic-desktop-session.test.mjs
npm run check
```

O navegador executa os componentes de produção em um servidor HTTP de laboratório com PostgreSQL 17, PostgREST, o runtime do Gate 2 e quadros de vídeo gerados pelo FFmpeg. A sessão do navegador e o processo gráfico nativo são providos pela fixture. A suíte valida o fluxo visual e os dados reais gravados, com nova sessão, cookies ausentes e restaurados, desconexão da rede e reinicialização do runtime com a mesma identidade. O teste usa um limite de oito câmeras e escolhe três dos seis quadros visíveis. O trial continua em rascunho e o uso de IA permanece zerado. Não há distribuição de instalador nesse ambiente.

## Arquivos da entrega

- Onboarding e estilos em `app/vip/onboarding/{mosaic-onboarding.tsx,mosaic-onboarding.module.css,mosaic-setup-images.tsx,mosaic-actions.ts,page.tsx}`.
- Navegação compartilhada em `src/components/onboarding-steps.tsx` e `app/dashboard/standard-onboarding-frame.tsx`.
- API, sessão e contrato em `app/api/vip/mosaic/onboarding/route.ts` e `src/lib/vip-mosaic-{onboarding-contract,onboarding-server,onboarding-settings,onboarding-transport,pairing-code,setup-transport}.ts`.
- Banco em `supabase/migrations/20261203202000_vip_mosaic_rc7_onboarding.sql`.
- Laboratório em `scripts/validate-vip-mosaic-gate3.sh`, `test/vip-mosaic-setup-transport.test.ts` e `test/support/vip-mosaic-onboarding-browser.ts`.
