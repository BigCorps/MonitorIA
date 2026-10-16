# PG17.6 financial gate: reproducible schema-only subset

`bash tests/avisos-postgres/run.sh` uses the pinned official PostgreSQL 17.6 image, Docker network `none`, no published ports, no remote DSN, no secrets and only synthetic rows. The runner refuses an existing container and removes only the one it created.

`production-subset-schema.sql` is a sanitized **partial** schema-only reconstruction from read-only production catalogs captured 2026-10-15. It versions 35 dependent tables (outgoing FK closure plus auth/organization bootstrap dependencies), 22 enums, 43 real function definitions (including the two real expiration contracts), existing row triggers, policies, owners, grants and default grants. It contains **no production rows or credentials**. Function-body checking is disabled only while restoring the baseline, as in pg_dump; the pending migration executes in a fresh connection with normal checking enabled.

This replaces the old tiny synthetic bootstrap. Synthetic INSERT adapters in `regressions.py` supply the real required fields; they do not alter migration SQL, constraints or security assertions. Monetary operations only use invented local allowances/purchases. The test schema includes definitions of existing commercial tables to reproduce actual FKs and types; these are test fixtures, not commercial product changes.

## Limits: NOT an integral production clone

The real MonitorIA has 134 public, eight private and 27 auth tables; this subset has 35 total. Other tables/views/functions, inbound dependencies outside the subset, complete role attributes/memberships, platform event triggers, GoTrue, PostgREST, Storage, Vault and pgvector are not reproduced by this CI fixture. Roles deliberately have NOLOGIN; the local postgres administrator is a superuser. Not every optional trigger function dependency is present. Catalog reads were separate MCP calls, not a consistent full-database snapshot. Never equate this with integrated authenticated Standard/VIP QA, full Supabase restoration or production approval.

The preceding read-only gate compared 35 table structures and 41 function definitions with their source metadata; this is useful evidence for that subset, not a fresh integral-parity certificate. Current shared helper definitions are pinned in `shared-contract-manifest.json`; the pending migration refuses unknown bodies/signatures/security/volatility before replacing them.

`baseline-phase2.sql` is the EXACT uninstalled phase-2 SQL from commit `376c0b6f03cabb0552ba943c9d0d918acc19c440` (SHA256 `9258b1c300f65d76cf7b70bd30e37a958ce9ed0fd6e6f0d0312644239133e393`), retained **only** to prove both old financial defects fail. Never apply that fixture remotely. The baseline subprocess must produce exactly those two assertion failures and no other errors, then the corrected schema must pass.

The suite executes the complete pending migration with DDL rollback, application, repetition and populated-history digest equality, 43 security regressions, 13 financial scenarios, differential ordinary-assistant commercial contracts and atomic refusal of a drifted shared helper. No worker, provider, extra wallet or production change is involved.

To advance the integral gate: obtain a sanitized, consistent schema-only snapshot in an authorized runtime, or finish dependency/type/role/extension reconstruction with an integral metadata manifest; restore in compatible PG17.6; repeat SQL, financial, restoration and authenticated QA. Do not silently promote this fixture to that role.
