# Cadeia de migrations entre zonas — validação em clone fiel e procedimento de produção

**Data:** 31/10/2026. **Nenhuma migration foi aplicada à produção.** A inspeção da produção
(`xwejfayeackbrilipgrj`, imagem Supabase `17.6.1.147`) foi exclusivamente de leitura de catálogo
(sem dados de clientes). Gates continuam como estão; nenhuma flag foi alterada.

## 1. Drift do histórico (causa raiz)

- A produção registra 216 migrations; o repositório tem 241 arquivos versionados. Dezenas de arquivos
  têm **versões diferentes** na produção (ex.: `pdv_temporal_sessions_off` = `20261028134816` no repo e
  `20261030182204` na produção; `pdv_dreams_dual_terminal_fiscal_sync` = `20261030224000` × `20261031012105`),
  e outras foram aplicadas com nomes que não existem no repositório.
- O replay integral do repositório em PG 17.6.1.147 limpo falha em 61 arquivos (objetos criados na
  produção por outros caminhos). **Portanto `supabase db push` (com ou sem `--include-all`) não é seguro
  neste projeto**: tentaria reaplicar dezenas de arquivos. A aplicação deve ser explícita, arquivo a arquivo,
  conforme a seção 4.

## 2. Clone fiel (o que foi provado e como)

`scripts/test-pdv-cross-zone-chain-faithful.py` constrói, sem rede (`--network=none`):

1. imagem `supabase/postgres:17.6.1.147` (a mesma versão da produção; roles Supabase reais);
2. `storage.buckets/objects` com as colunas da produção (`scripts/pdv/clone/storage-stub.sql`);
3. replay do histórico do repositório (as 61 falhas são registradas e esperadas);
4. `scripts/pdv/clone/parity-patch.sql`: corpos/ACLs/políticas/triggers **copiados da produção** para o
   fecho de dependências (MFA restritiva, políticas MCP, triggers de acesso operacional cujo reconciliador
   escreve em `camera_visual_entities`, `auth.uid()` do gotrue etc.);
5. comparação da **impressão digital de catálogo** (`scripts/pdv/clone/closure-fingerprint.sql`: colunas,
   defaults, constraints, índices, RLS, políticas, ACLs de tabela e coluna, triggers) com a capturada da
   produção (`production-closure-fingerprint-2026-10-31.txt`). Para as 13 tabelas que a cadeia lê, escreve,
   trava ou referencia (`cameras`, `camera_profiles`, `camera_zones`, `operational_sessions`, `organizations`,
   `sites`, `storage_assets`, `pdv_legal_camera_bindings`, `pdv_legal_sale_records`, `pdv_legal_sale_items`,
   `pdv_temporal_gates`, `pdv_temporal_sessions`, `pdv_temporal_upload_reservations`) a igualdade é **exata**.
   As funções `pdv_*` existentes (inclusive o escritor fiscal `pdv_legal_commit_prepared_batch`) têm md5 de
   corpo/segurança/config/ACL **idêntico** ao da produção.

Limites declarados: tabelas fora do fecho (ex.: `events`, `analysis_jobs`) não são idênticas; Storage/Auth
hospedados (APIs HTTP) não fazem parte deste clone; dados são sintéticos. O fecho foi calculado por FKs
a partir das tabelas usadas pela cadeia; triggers/políticas dessas tabelas foram comparados integralmente.

## 3. Resultados (16 testes, PG 17.6.1.147, sintético)

| # | Prova | Resultado |
|---|---|---|
| 00 | Clone = produção no fecho; versão 17.6; hash da #119 = `ec724ab6…6673`; drift real (replay falha) | ✅ |
| 01 | Guarda da #119 sobre o estado atual da produção: aborta antes de DDL, 14 ausentes, nada criado | ✅ |
| 02 | Cadeia em transação única: `ROLLBACK` restaura exatamente o estado; falha injetada no meio não deixa resíduo; reexecução recupera | ✅ |
| 03 | Reaplicar arquivo antigo falha atomicamente (`already exists`); #119 é idempotente | ✅ |
| 04 | Todas as funções `pdv_visual*`/`pdv_temporal*`: SECURITY INVOKER, `search_path=""`, EXECUTE só `service_role`; 11 tabelas com RLS, sem políticas e sem privilégios para `anon`/`authenticated`; FKs; política restritiva do bucket | ✅ |
| 05 | Isolamento com JWT real (`request.jwt.claims`) de dois donos de organizações diferentes: tabelas PDV e RPCs negadas; `cameras`/`camera_zones` só da própria organização; `service_role` com org alheia não cruza tenant | ✅ |
| 06 | Caminho real de RPC (`reserve_upload`→`register`→`claim`→`commit`) para LIFE e IDEAL; v2 marca `multipleBindings`; quantidades/chave fiscal recusadas; v1 legado não contorna | ✅ |
| 07 | Escritor fiscal real: importação, cancelamento parcial, quantidade fracionária, reprocessamento e cancelamento total invalidam **somente** o terminal afetado; histórico preservado; sem duplicar vendas/itens | ✅ |
| 08 | Venda gravada antes do CAS (com prova temporal aprovada, vendas no contexto) muda o fingerprint e o commit antigo é recusado | ✅ |
| 09 | Escritor após o CAS espera o lock e invalida antes de confirmar; escritor revertido não invalida | ✅ |
| 10 | Estresse: 120 operações concorrentes (escritor fiscal, CAS v2 em duas zonas, edição de zonas com o trigger real de acesso operacional): 0 deadlocks, 0 erros, 38 CAS aceitos/2 recusados por contexto alterado, projeção final nunca desatualizada | ✅ |
| 11 | Backend terminado no meio da escrita fiscal: nada parcial; `SIGKILL` do cluster + recuperação: estado consistente, invalidação persistida | ✅ |
| 12 | Instalação da #119 com transação fiscal aberta: `lock timeout` limpo, nada criado; sucesso após liberar | ✅ |
| 13 | `rollback-cross-zone-chain.sql` restaura a impressão digital da produção; bloqueia se houver linhas; reinstalação possível | ✅ |
| 14/15 | Impressão digital pós-instalação esperada; arquivo transacional único gerado produz exatamente esse estado | ✅ |

Executar: `python3 scripts/test-pdv-cross-zone-chain-faithful.py` (≈ 90–120 s; Docker; imagem via
`PDV_CLONE_IMAGE`, padrão `mirror.gcr.io/supabase/postgres:17.6.1.147`).

Achado colateral (pré-existente, fora do escopo, sem alteração): em produção `operational_sessions` concede
`arwdDxtm` a `anon` e `authenticated` no nível de tabela; a proteção depende só de RLS (que está ativa e com
política restritiva de MFA). Recomenda-se revisão de privilégios em tarefa separada.

## 4. Procedimento de produção (somente com autorização expressa)

Pré-condições: janela autorizada; sincronização fiscal pausada; nenhum worker temporal/reconciliação ativo;
gates comerciais OFF; operador com papel `postgres`.

1. **Backup**
   - Confirmar backup/PITR do projeto no painel Supabase (Database → Backups) e anotar o horário.
   - `pg_dump --schema-only -n public -n private -f pre-chain-schema.sql` e
     `pg_dump --data-only -t public.pdv_legal_camera_bindings -t public.pdv_temporal_gates -t public.pdv_temporal_sessions -t public.pdv_temporal_upload_reservations -f pre-chain-pdv-data.sql`.
2. **Verificação de drift (somente leitura)**
   - Executar `scripts/pdv/clone/closure-fingerprint.sql`; comparar com
     `production-closure-fingerprint-2026-10-31.txt` para as 13 tabelas do fecho. **Qualquer diferença: parar**
     e revalidar no clone.
   - Executar `scripts/pdv/sql/readonly-cross-zone-prerequisites.sql`: esperado 14 `MISSING`, 2 `present`.
   - `sha256sum supabase/migrations/20261031015437_pdv_cross_zone_atomic_context_off.sql` =
     `ec724ab63cc2ec6e65b44fe2162ca555828c0b6ec44c49d5b336705a67d96673`.
3. **Aplicação (uma transação)**
   - `python3 scripts/pdv/clone/build-chain-transaction.py chain.sql` (verifica hashes, remove BEGIN/COMMIT
     internos, **nunca inclui** `20261028134816`). Anotar os SHA-256 impressos.
   - `psql "$DB_URL" -X -v ON_ERROR_STOP=1 -f chain.sql`. Erro de `lock timeout` = nada aplicado; repetir
     quando o escritor fiscal estiver ocioso.
   - Registrar o histórico **sem** `db push`: `supabase migration repair --status applied 20261027190220 20261027194524 20261028010751 20261028013121 20261028190243 20261031015437`.
     Não registrar `20261028134816` (equivalente já aplicado como `20261030182204`).
4. **Health check**
   - Inventário: 16 `present`. `select count(*) from pg_proc where proname like 'pdv_temporal_%_v2'` = 3;
     triggers `%temporal_v2` = 6.
   - Impressão digital do fecho = `expected-closure-fingerprint-after-chain.txt`.
   - `pdv_temporal_gates`, `pdv_visual_pilot_gates` (vazia) e flags inalterados; nenhuma conciliação habilitada.
   - Advisors do Supabase (segurança) sem novos alertas para as tabelas criadas.
5. **Rollback**
   - Primeira linha de defesa: manter gates/consumidores OFF (schema inerte).
   - Reversão de schema: `psql -f scripts/pdv/clone/rollback-cross-zone-chain.sql` (aborta se houver linhas
     nas tabelas novas; exportar antes e confirmar com `pdv.rollback_discard_chain_rows`), depois
     `supabase migration repair --status reverted <as seis versões>`.
   - Último recurso: PITR para o horário anotado no passo 1 (afeta todo o banco; decisão do responsável).

A instalação da cadeia **não** ativa captura, conciliação, cobrança, nem comprova quantidade de produtos.
