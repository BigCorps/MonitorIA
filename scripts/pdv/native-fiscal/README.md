# PostgreSQL 17.6 nativo — fiscalização sintética isolada

Este gate cria um contêiner novo, sem rede, portas publicadas ou mounts do host.
Usa somente a imagem **já instalada** `postgres:17.6-alpine`, fixa seu ID durante
a execução, verifica `server_version=17.6` e remove contêiner/dados em `finally`.
Não possui URL, credenciais ou cliente Supabase. Não instala dependências.

Com Node22, Docker, tsx e dependências do projeto previamente disponíveis:

```sh
python3 -B scripts/pdv/native-fiscal/run.py \
  --node /caminho/node22/bin/node \
  --tsx-loader /caminho/node_modules/tsx/dist/loader.mjs
```

Seis suítes PostgreSQL existentes são reaproveitadas sem alterar suas assertions
ou migrations. Arquivos temporários externos recebem apenas imports ajustados
para o adapter psql. Cada fixture usa um banco independente; os roles são criados
uma vez no cluster, pois PostgreSQL nativo compartilha roles entre bancos.
`service_role` possui BYPASSRLS; anon/authenticated não. O adapter executa queries
em conexões independentes, permitindo concorrência real no teste de orçamento.

O teste extra verifica chave de cupom por terminal, reprocessamento sem duplicação,
cancelamento parcial tardio, substituição atômica dos itens, fração preservada,
tenant incorreto e bloqueio dos roles públicos. Oito conexões paralelas disputam
um único permit de leitura. As migrations fiscais originais são executadas a
partir de seus arquivos; nenhuma é alterada.

**Limitação:** são schemas sintéticos reduzidos para dependências externas
(organizations/cameras/Auth/entitlements). Não é clone de produção, não valida
Supabase Auth/MFA/PostgREST, catálogo completo ou API TabletCloud real. Assertions
de privilégios SQL e FK não equivalem a testes completos de RLS da plataforma.
Páginas/HTTP TabletCloud são cobertos separadamente pelos testes sintéticos
existentes; este gate testa persistência e concorrência PostgreSQL.

Execução local em 31/10/2026, base `e755c5d`:

- PostgreSQL `17.6`, imagem `sha256:d741b376874687de90374fd34f55c6b2760e8f7bd7e4ae5cd47f50757fc08cf8`.
- Node `22.23.4`; **13/13 PASS**, zero falhas/skips.
- Contêiner removido ao terminar; nenhum serviço remoto acessado.
- O teste inicialmente detectou colisão de janela na fixture extra; a fixture
  foi corrigida para janelas sobrepostas distintas, sem alteração da migration.

Não habilita captura/conciliação, não demonstra precisão visual nem zero falsos
positivos. Não deve ser incluído em build automático pesado sem aprovação.
