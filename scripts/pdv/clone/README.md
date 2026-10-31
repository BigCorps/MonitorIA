# Clone fiel para a cadeia PDV entre zonas

Arquivos usados por `scripts/test-pdv-cross-zone-chain-faithful.py` e pelo procedimento de produção em
`docs/pdv-legal/CROSS-ZONE-MIGRATION-CHAIN-VALIDATION.md`. Somente esquema; nenhum dado de cliente.

- `storage-stub.sql`: colunas de `storage.buckets/objects` iguais à produção (o serviço storage-api não roda no clone).
- `parity-patch.sql`: objetos da produção ausentes/diferentes no replay do repositório, restritos ao fecho de
  dependências da cadeia (corpos de `pg_get_functiondef`, políticas, ACLs, triggers). Tabelas `STUB` só têm as colunas usadas.
- `closure-fingerprint.sql`: consulta SOMENTE LEITURA de catálogo; rodar na produção e no clone.
- `production-closure-fingerprint-2026-10-31.txt`: saída na produção em 31/10/2026 (antes da cadeia).
- `expected-closure-fingerprint-after-chain.txt`: saída esperada após a cadeia (gerada no clone).
- `synthetic-seed.sql`: organizações, usuários, câmera, zonas v5 reais, terminais LIFE/IDEAL sintéticos.
- `build-chain-transaction.py`: gera o arquivo de transação única (verifica hashes; nunca inclui `20261028134816`).
- `rollback-cross-zone-chain.sql`: reversão exata da cadeia, com guarda contra descarte de linhas.

Se a impressão digital da produção mudar, regenerar o patch a partir do catálogo e repetir a suíte antes de instalar.
