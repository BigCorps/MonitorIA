# Guias de integração na Central de Ajuda

Os guias são públicos e ficam em `/ajuda`. O catálogo também inclui as páginas no sitemap. Os botões de avaliação e de diagnóstico abrem a área autenticada de Integrações.

| Procedimento | Rota | Referência técnica indicada |
| --- | --- | --- |
| Gerar a chave da API do VMpay | `/ajuda/gerar-chave-api-vmpay` | [Central da VM Tecnologia](https://vmtecnologiasupport.zendesk.com/hc/pt-br/articles/53645801387931-Como-gerar-uma-Chave-de-API-no-VMpay) |
| Solicitar a configuração do Accesys | `/ajuda/integracao-accesys` | [Integração API Accesys](https://ajuda.trackmarket.com.br/integracao-api-accesys.html) |
| Solicitar acesso à API do Touchpay | `/ajuda/liberacao-api-touchpay` | [Liberação de API Touchpay](https://ajuda.trackmarket.com.br/liberacao-api-touchpay.html) |
| Solicitar a configuração do Mercatus | `/ajuda/integracao-mercatus` | [Integração API Mercatus](https://ajuda.trackmarket.com.br/integracao-api-mercatus.html) |
| Exportar vendas do Onii e diagnosticar o arquivo | `/ajuda/exportar-vendas-onii` | [Importação Onii](https://ajuda.trackmarket.com.br/importacao-onii.html) |

## Pontos a confirmar em revisão

- Revisão de 17/12/2026: os artigos de referência e a documentação oficial da VM Tecnologia foram consultados. Os passos de geração da chave VMpay e o link do formulário de solicitação foram confirmados na fonte oficial. As referências secundárias sobre Accesys, Touchpay, Mercatus e Onii ajudam a orientar a coleta de dados e a exportação, mas não comprovam homologação nem garantem que as telas de terceiros sejam as mesmas em todas as versões. Nenhum texto, imagem ou fluxo específico do painel concorrente foi copiado.
- Accesys, Touchpay e Mercatus usam o formulário existente de avaliação. A configuração, a liberação e a forma de entrega de credenciais dependem da resposta do fornecedor e da avaliação técnica.
- Para Onii, o repositório confirma o diagnóstico inicial por CSV ou Excel e o reconhecimento de campos nos relatórios de transações e de itens. O painel sinaliza que o carregamento diário aguarda validação. A referência secundária menciona Transações, filtros, Atualizar e Salvar; conferir na versão do cliente, priorizando transações com itens, e reproduzir o diagnóstico com um arquivo autorizado, com os dados pessoais removidos.
- Para VMpay, o guia de geração direciona para o artigo da VM Tecnologia após a aprovação da API. A MonitorIA orienta a configuração pelo suporte. As pendências da liberação inicial estão no [repasse do VMpay](VMPAY-HELP-HANDOFF.md).

## Integrações PDV em operação

| Sistema | Rota | Fluxo documentado |
| --- | --- | --- |
| PDV Legal | `/ajuda/integracao-pdv-legal` | Autorização por filial, credencial oficial no painel, vínculo de terminal à zona e conferência da venda no Monitoramento. |
| Syndata | `/ajuda/integracao-syndata` | Instalação Windows autorizada, leitura local pelo conector, vínculo assistido de terminal à zona e conferência da venda no Monitoramento. |

- Para a PDV Legal, a referência do fluxo de cliente é [Integração por filial](../../app/dashboard/integrations/pdv-official-branch-form.tsx), a [validação da filial](../../app/dashboard/integrations/pdv-official-branch-actions.ts) e a [conferência de produtos em Câmeras](../../app/dashboard/cameras/%5BcameraId%5D/pdv-conference-settings.tsx).
- Para a Syndata, a referência é a [instalação assistida](../../app/dashboard/syndata-pilot-installer-card.tsx), a [configuração pela equipe](../../app/dashboard/admin/pdv/page.tsx) e o [leitor local](../../pdv-connector/syndata_reader.py).
- Os dois guias usam [Monitoramento](../../app/dashboard/events/page.tsx) e o [detalhe da venda](../../app/dashboard/events/pdv-sale/page.tsx) para comprovar separadamente a chegada do registro fiscal e a disponibilidade da evidência visual.
