# MonitorIA Agent 1.1.0 — baseline oficial

Estado de 14/12/2026: consolidação de código-fonte. **Não é uma versão publicada nem homologação integral.**

## Fonte da verdade

- MonitorIA: desenvolvimento do Agent, backend, contratos, onboarding e integração de vendas na main. Baseline de código anterior a este documento: `1491c60b319c630291a37f09a7b7576d73c43301`.
- MonitorIA-Inference: main consolidada em [`ce8384d754f9181c60e905eeeb13343c714e6187`](https://github.com/BigCorps/MonitorIA-Inference/commit/ce8384d754f9181c60e905eeeb13343c714e6187), por merge da [PR #10](https://github.com/BigCorps/MonitorIA-Inference/pull/10). Inclui a linhagem operacional, a documentação da main anterior e a correção temporal da VM (`2d9b57f`). A árvore é idêntica à candidata consolidada `c57251b8`.
- MonitorIA-Downloads: distribuição e qualificação em runner GitHub Actions, a partir de SHAs fixados e acesso de leitura aos repositórios privados. [Workflow de qualificação do Inference](https://github.com/BigCorps/MonitorIA-Downloads/blob/main/.github/workflows/validate-inference-main-consolidation.yml). Não copiar código-fonte, logs privados, segredos ou artefatos não aprovados para o repositório público.

## Estado da homologação

A PR #10 foi integrada por autorização do proprietário para consolidar as mains antes das próximas etapas. A qualificação privada falhou antes de iniciar os testes; a tentativa no Downloads [49278518569](https://github.com/BigCorps/MonitorIA-Downloads/actions/runs/49278518569) chegou ao runner, mas a credencial de leitura existente não teve acesso ao Inference. Suíte integral, compatibilidade entre runtimes e pacotes continuam pendentes. Não declarar o Agent 1.1.0 publicado nem usar o merge como autorização de instalação ou ativação em produção.

PRs Inference #1 e #5 já constavam integradas; #2, #3, #4, #6, #7 e #8 foram encerradas após comprovar que suas HEADs são ancestrais da main. #9 e as demais branches com commits exclusivos são referências de revisão, não novas linhas oficiais de desenvolvimento. Preservar branches antigas quando referenciadas por rollback/homologação ou quando não estiver comprovada equivalência.

## Próximas etapas (executar sequencialmente)

1. Concluir qualificação da baseline do Inference pelo Downloads ou ambiente isolado autorizado. Fixar SHA e registrar resultado.
2. Integrar runtime e captura compartilhada ao Agent, YOLOX, rastreamento, perfis/zonas, OpenCLIP qualificado, Qwen seletivo e fiscal prioritário. Reaproveitar o código existente.
3. Gerenciador adaptativo e scanner curto, recomendações de capacidade convencional e fiscal, proteção de CPU/RAM/disco, filas duráveis e limpeza segura após confirmação.
4. Conexão automática à VM: reutilizar [CLOUD-SELF-SERVICE-HANDOFF](../operations/CLOUD-SELF-SERVICE-HANDOFF.md), provisionador e MediaMTX existentes. Autorizações específicas de autosserviço, vínculo exato de câmera/local/organização, RTMP/RTSP, capacidade e isolamento, primeiro quadro, recuperação, revogação e rollback. Preservar o caminho assistido para métodos não homologados e o onboarding local.
5. Preservar PDV Legal, Syndata, webhooks e futura importação Nextar; não migrar clientes ativos por conta própria. Fiscal V4: Qwen primeiro, Luna somente se necessário, terceira análise contextual somente se a segunda não confirmar; zero IA externa no novo fluxo convencional.
6. Qualificar os computadores de referência e Windows, Linux x64/ARM64, Microsoft Store; preservar identidade, credenciais, interface, atualização e rollback.
7. Gerar, assinar e distribuir somente pacotes homologados, com manifestos e hashes de ambos os SHAs de origem. Separar Store preparada, submetida, aprovada e publicada.

Não repetir benchmarks da VM sem motivo técnico. Operação da VM, Dreams Foods, desempenho fiscal e dimensionamento de 192 câmeras são frente separada; não reinstalar, reiniciar ou alterar clientes nesta etapa. Não alterar cobrança, planos, flags de produção ou versões públicas apenas para atingir a numeração 1.1.0.
