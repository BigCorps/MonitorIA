# MonitorIA — operação semanal de conteúdo SEO/GEO

## Estado e escopo
A infraestrutura do site já contém metadados, canônicas, JSON-LD, sitemaps,
robots.txt e páginas informativas Standard/VIP. A nova área `/artigos` lê
exclusivamente artigos públicos do catálogo opcional `marketing_articles`,
sem mexer no Agent, eventos, câmeras, pagamentos ou integrações PDV.

**Ativação do catálogo: pendente de aprovação separada de SQL em produção.**
O arquivo `docs/marketing/editorial-schema.sql` é um **roteiro de ativação**
e NÃO é executado automaticamente ao publicar código. Antes de ativar,
validar a migration e o RLS em ambiente isolado e receber autorização explícita.
Sem tabela o site mantém as rotas operacionais e não mostra artigos publicados.

## URLs e contrato
- Listagem: `https://monitoria.cam/artigos`; detalhe: `/artigos/<slug>`.
- Sitemap: `/sitemap.xml` inclui a listagem e artigos publicados automaticamente;
  não declara datas fictícias para páginas institucionais sem versionamento.
- RSS: `/rss.xml` inclui até 20 artigos recentes.
- Metadados: canônica absoluta, Open Graph/Twitter e BlogPosting JSON-LD.
- Atualização da leitura pública: cache máximo nominal de 1 hora, sem chamadas
  a modelo de IA por visita; cada artigo fica no domínio MonitorIA.
- O conteúdo editorial é texto plano estruturado em JSONB (sem HTML livre).
- A listagem vazia é `noindex`. RLS/grants impedem acesso público a rascunhos
  e artigos agendados para o futuro.

## Processo semanal sugerido
1. Consultar Search Console e perguntas reais de clientes; validar intenção
   comercial e se já existe página equivalente.
2. Selecionar uma pauta por semana (piloto de 8 semanas) e registrar fontes
   verificáveis, objetivo de busca, público e CTA desejado.
3. Redigir em PT-BR no feminino: **a MonitorIA**. Evitar `Agent`, RTSP e
   termos internos na comunicação ao cliente. Não afirmar reconhecimento facial,
   identidade de pessoas, leitura de placas ou gravação contínua em nuvem.
4. Revisar dados no código atual + `docs/PRODUCT-CONTRACT.md` antes de
   citar funcionalidades, preços, ofertas, integrações ou prazos de retenção.
5. Criar/editar linha com `status='draft'` e JSONB `sections`; revisar com
   humano. Depois definir `status='published'` e `published_at` em UTC,
   no passado ou no futuro para agendamento. Nunca publicar dados de clientes,
   imagens ou acontecimentos particulares sem consentimento e revisão.
6. Conferir URL, título, descrição, canônica, conteúdo, RSS e sitemap. O Google
   pode levar dias ou mais para indexar; não prometer posição ou citação em IA.
7. Acompanhar cliques, impressões, consultas e conversões; revisar conteúdo
   periodicamente. Métricas GEO por amostragem não equivalem a todas as buscas.

## Campos da linha `public.marketing_articles`
- `slug`: minúsculo, hífen, único e estável;
- `title`, `excerpt`, `category`, `meta_title`, `meta_description`;
- `sections` JSONB, por exemplo:
  `[{"heading":"O que muda","paragraphs":["Explicação em linguagem clara."],"bullets":["Benefício verificável."]}]`;
- `status`: `draft`, `review` ou `published`;
- `published_at`: momento UTC do agendamento (obrigatório se published);
- `updated_at`: data da **mudança significativa** (não editar apenas para
  parecer recente). A revisão deve ser feita antes de mudar status.

Não foi criado endpoint público de escrita nem painel administrativo:
a inserção e a aprovação são operadas por SQL Editor/MCP autorizado.
Não usar chave `service_role` em componentes web ou clientes públicos.

## Checklist antes da ativação
- [ ] Aprovação explícita para aplicar a definição SQL e verificar permissões.
- [ ] Auditoria RLS: `anon` pode somente SELECT em publicados e já liberados.
- [ ] Teste: draft, review e agendado NÃO aparecem na página, RSS ou sitemap.
- [ ] Teste: artigo publicado aparece em detalhe, canônica, RSS e sitemap.
- [ ] Testes `npm run check` + `node --import tsx --test test/editorial-seo.test.ts`.
- [ ] Conferir resultado em `monitoria.cam`; não alterar a landing VIP.
- [ ] Integrar Search Console e painel de desempenho em rodada posterior.

## Primeiras pautas candidatas
1. Como pesquisar acontecimentos nas câmeras sem assistir horas de gravação.
2. Câmeras com IA: quando não é necessário substituir o DVR.
3. Análise visual em lojas: como revisar eventos sem afirmar que houve venda.
4. O que a IA consegue — e não consegue — inferir a partir das imagens.

Cada pauta deve acrescentar evidência e contexto novo às páginas já existentes,
não criar páginas quase idênticas só para ocupar palavras-chave.
