# MonitorIA VIP Mosaico RC.7 · Gate 4

Base `f1188b0f2353333ff1a18d7342ad76ace009ef93`, branch `codex/vip-mosaic-rc7`. A `main` consultada estava em `4bf18c5c947921018e169645aa186d13af740de4`, com mudanças de acontecimentos fora deste escopo.

## Editor e recorte

O [editor do Mosaico](../../app/vip/onboarding/mosaic-frame-editor.tsx) segue o [editor de zonas Standard](../../app/dashboard/cameras/%5BcameraId%5D/camera-profile-panel.tsx) ao sobrepor controles à imagem original. Um clique seleciona o quadro e mostra a prévia e as oito alças. Arrastar o interior move o quadro. Arrastar a borda ou o canto altera somente os eixos correspondentes. Arrastar uma área livre desenha outro quadro. Há ampliação, detecção local, grades predefinidas, desfazer, exclusão e opção de ignorar um quadro. A substituição de quadros por uma sugestão exige confirmação.

As posições são relativas ao elemento de imagem efetivamente desenhado. Coordenadas CSS, posição de rolagem e tamanho do painel ficam fora do mapa. O ponteiro é capturado por gesto. Cancelamento descarta a edição em andamento. Bordas são alinhadas em passos de dois pixels no raster original, para coincidir com a área válida no vídeo 4:2:0. O mínimo de 48 × 32 pixels reaproveita os limites da detecção e verificação de quadros. Quatro bordas dentro da imagem, IDs únicos e ausência de sobreposição são verificados no navegador, no servidor ou no Agent conforme a camada. Bordas compartilhadas são válidas.

A prévia JPEG conserva as dimensões do raster nativo. Quando precisa caber no limite de transferência, a qualidade JPEG é reduzida. Atualizar a imagem preserva o desenho. Mudança de proporção ou de origem, mesmo com as mesmas dimensões, exige conferência antes de avançar. A [geometria compartilhada](../../agent/src/vip-mosaic/layout.ts) determina o recorte do [vídeo](../../agent/src/vip-mosaic/evidence.ts), da [foto](../../agent/src/vip-mosaic/frame-crop.ts) e das prévias no navegador. A comparação de pixels é feita antes de compressão e redimensionamento da evidência.

## Publicação e confirmação

1. O site valida o rascunho e associa os quadros à última imagem autorizada da instalação. Uma edição da mesma região preserva a identidade do quadro, o nome e o contexto. O salvamento usa a revisão anterior como condição de escrita.
2. `POST /api/vip/mosaic/onboarding` com `action=publish` registra a revisão confirmada no site, com instalação, organização, grupo, origem, dimensões, imagem de referência e identificadores dos quadros. A publicação é idempotente por revisão.
3. O runtime consulta `POST /api/agent/vip-mosaic/setup-map` após o heartbeat, com prova Ed25519, nonce e origem. Valida geometria, identidade visual e referência vinculada à geração e à época da captura. Persiste a revisão atomicamente no perfil local. A retenção de referências usadas na verificação é limitada a dois quadros em memória.
4. O Agent confirma o resultado pelo mesmo contrato assinado. O banco responde à repetição da mesma confirmação e recusa uma revisão superada. A página só indica a configuração aplicada quando a confirmação e a revisão de configuração no heartbeat coincidem. A confirmação operacional continua independente.
5. Se uma revisão for rejeitada, o runtime mantém a anterior somente enquanto a origem, a geometria e a referência visual continuarem válidas. Após interrupção que invalida a referência, o site conserva os quadros salvos e solicita nova conferência.

A [migration aditiva](../../supabase/migrations/20261203210000_vip_mosaic_remote_setup_maps.sql) cria o histórico dos mapas de configuração e os RPCs de publicação, leitura e confirmação. A escrita é serializada por instalação. Tabelas e funções são restritas ao papel de serviço. O backend verifica vínculo, piloto, site e chave da instalação. O mapa e o histórico armazenam metadados. A imagem de referência conserva a expiração do Gate 2.

## Validação

```sh
bash scripts/validate-vip-mosaic-gate4.sh /tmp/monitoria-gate4-evidencias
node --import tsx --test test/vip-mosaic*.test.ts test/vip-mosaic-desktop-session.test.mjs
node test/vip-mosaic-desktop-browser.mjs
npm run check
npm --prefix agent run check
```

O laboratório usa Chromium, PostgreSQL 17, PostgREST e o runtime que recebe o protocolo da captura nativa. A fonte é um raster sintético de 960 × 540 com cores, números, bordas e regiões identificáveis. O browser usa ponteiro real, zoom CSS de 80%, 100%, 125% e 150%, escala de pixels de 1,25, ampliação do editor e viewports de 1440, 1280 e 390 pixels. Foram exercitadas grades de 1, 4, 6, 9, 12, 16, 24, 32 e 64 quadros, seleção de vizinhos, edição de quadros pequenos e um mosaico irregular. A reconfirmação foi testada com uma nova origem de mesma proporção e com um raster de proporção 1:1.

A suíte persiste três quadros de um mosaico irregular, recupera o recibo perdido depois do commit e usa o recorte das fotos para comparar os pixels do Agent com a região esperada. Ela também atualiza a imagem com o desenho preservado, publica uma correção geométrica sem trocar os IDs, rejeita a reutilização de um ID em outro quadro e confirma a preservação da revisão anterior. Há verificações de publicação concorrente, assinatura adulterada, nonce repetido, revisão obsoleta, origem divergente e outra organização ou instalação. Recarregar, perder a rede e reiniciar o runtime preservam o rascunho. O trial permanece em rascunho e o uso de IA é zero.

O laboratório aplica as migrations num PostgreSQL descartável e usa sessão web de teste. Captura física WGC, DPI do Windows, produção com DVR e enquadramento real por fabricante permanecem para homologação. Os mapas aqui são revisões de configuração pré-trial. Eles permanecem editáveis no site e têm IDs estáveis. O cadastro operacional de câmeras, a importação dos mapas locais legados e a adoção pelo monitoramento automático ainda exigem integração. O Gate 5 precisa tratar a restrição legada de seis câmeras no piloto e a capacidade operacional de 24 por grupo. O teste visual de 32 e 64 quadros não autoriza ampliar uma franquia.

## Arquivos alterados

- Editor e onboarding em `app/vip/onboarding/{mosaic-frame-editor.tsx,mosaic-onboarding.tsx,mosaic-onboarding.module.css,mosaic-setup-images.tsx}`.
- APIs em `app/api/{agent/vip-mosaic/setup-map,vip/mosaic/onboarding}/route.ts` e contratos em `src/lib/vip-mosaic-{onboarding-contract,onboarding-server,onboarding-transport,setup-map-transport,setup-transport}.ts`.
- Instalação, sincronização e recorte em `agent/src/vip-mosaic/{desktop-monitor,evidence,fixed-mosaic,frame-crop,installation,layout,setup-contract,setup-map-contract,setup-map}.ts` e `tools/vip-mosaic-simulator/{local-capture,server,setup-map-sync,setup-runtime}`.
- Banco em `supabase/migrations/20261203210000_vip_mosaic_remote_setup_maps.sql`.
- Homologação em `scripts/validate-vip-mosaic-gate{2,4}.sh`, `test/vip-mosaic-setup-transport.test.ts` `test/vip-mosaic-verified-capture.test.ts` e `test/support/vip-mosaic-{editor,onboarding}-browser.ts`.
