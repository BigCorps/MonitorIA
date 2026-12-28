import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite as NativePG} from './adapter.mjs';
import {normalizePdvLegalSale} from '../../../src/pdv-legal/contract.ts';
import {preparePdvAuditStorageRows} from '../../../src/pdv-legal/storage-rows.ts';
const org = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const terms = ['FC77706E2048', '8CFE728B0857'];
async function setup() {
  const db = new NativePG();
  await db.exec(`CREATE SCHEMA auth; CREATE SCHEMA private;
    CREATE TABLE auth.users(id uuid primary key);
    CREATE TABLE organizations(id uuid primary key);
    CREATE TABLE cameras(id uuid primary key, organization_id uuid references organizations(id));
    CREATE TABLE camera_profiles(id uuid primary key, camera_id uuid references cameras(id), organization_id uuid references organizations(id), is_active boolean);
    CREATE TABLE camera_zones(id uuid primary key, organization_id uuid references organizations(id), camera_profile_id uuid references camera_profiles(id));`);
  for (const name of ['20261015230000_pdv_legal_pilot_foundation_off.sql', '20261016020000_pdv_legal_minimal_storage_off.sql', '20261016040000_pdv_legal_global_read_budget_off.sql', '20261016050000_pdv_legal_atomic_batch_off.sql']) {
    await db.exec(readFileSync('supabase/migrations/' + name, 'utf8'));
  }
  await db.query('INSERT INTO organizations VALUES ($1),($2)', [org, other]);
  return db;
}
function rows(terminal, quantity = 2, cancelled = false) {
  return preparePdvAuditStorageRows(org, normalizePdvLegalSale({codFilial: '37766', terminalId: terminal, vendaId: 'same-sale-id',
    dtAbertura: '2026-10-20T10:00:00Z', dtRecebimento: '2026-10-20T10:01:00Z', valorTotal: 25,
    isCancelado: cancelled, isEstornado: false, formaPgtos: [{}], itens: [
      {codRef: 'line-A', codProduto: 'A', quantidade: quantity, isCancelado: cancelled},
      {codRef: 'line-B', codProduto: 'B', quantidade: 1, isCancelado: false},
    ]}));
}
async function batch(db, suffix, sales, items) {
  const id = '00000000-0000-4000-8000-' + String(suffix).padStart(12, '0');
  const end = new Date(Date.parse('2026-10-20T11:00:00Z') + suffix * 60000).toISOString();
  await db.query("INSERT INTO pdv_legal_sync_batches(id,organization_id,branch_code,window_from,window_to) VALUES($1,$2,'37766','2026-10-20T10:00:00Z',$3)", [id, org, end]);
  return db.query("SELECT pdv_legal_commit_prepared_batch($1,'37766',$2,$3::jsonb,$4::jsonb) n", [org, id, JSON.stringify(sales), JSON.stringify(items)]);
}
test('native: terminal-scoped idempotency and late partial cancellation replace items atomically', async () => {
  const db = await setup();
  try {
    const a = rows(terms[0]), b = rows(terms[1]);
    await batch(db, 10, [a.sale, b.sale], [...a.items, ...b.items]);
    assert.equal((await db.query('SELECT count(*)::int n FROM pdv_legal_sale_records')).rows[0].n, 2);
    await batch(db, 11, [a.sale], a.items);
    assert.equal((await db.query('SELECT count(*)::int n FROM pdv_legal_sale_items')).rows[0].n, 4);
    const cancelled = rows(terms[0], 2, true);
    await batch(db, 12, [cancelled.sale], cancelled.items);
    const result = (await db.query('SELECT terminal_id,registered_units::text r,cancelled_units::text c,is_reversed FROM pdv_legal_sale_records ORDER BY terminal_id')).rows;
    const changed = result.find(r => r.terminal_id === terms[0]);
    assert.equal(Number(changed.r), 1); assert.equal(Number(changed.c), 2); assert.equal(changed.is_reversed, false);
    assert.equal(Number(result.find(r => r.terminal_id === terms[1]).r), 3);
    const fractional = rows(terms[0], .125);
    await batch(db, 13, [fractional.sale], fractional.items);
    assert.equal(Number((await db.query('SELECT registered_units::text n FROM pdv_legal_sale_records WHERE terminal_id=$1', [terms[0]])).rows[0].n), 1.125);
    await assert.rejects(() => batch(db, 14, [{...a.sale, organization_id: other}], a.items), /scope/);
    assert.equal((await db.query('SELECT count(*)::int n FROM pdv_legal_sale_records WHERE organization_id=$1', [other])).rows[0].n, 0);
    await assert.rejects(() => db.exec('SET ROLE authenticated; SELECT * FROM pdv_legal_sale_records'), /permission denied/);
    await assert.rejects(() => db.exec('SET ROLE anon; SELECT pdv_legal_commit_prepared_batch(null,null,null,null,null)'), /permission denied/);
  } finally { await db.close(); }
});
test('native: parallel connections obtain exactly one read-budget permit', async () => {
  const db = await setup();
  try {
    await db.query("INSERT INTO pdv_legal_connections(organization_id,credential_ciphertext,authorization_reference) VALUES($1,'SYNTHETIC-NOT-A-SECRET','synthetic-authorization')", [org]);
    await db.query('INSERT INTO pdv_legal_read_budgets(organization_id,enabled,min_interval_ms) VALUES($1,true,10000)', [org]);
    const results = await Promise.all(Array.from({length: 8}, () => db.query('SELECT pdv_legal_try_reserve_read_slot($1) allowed', [org])));
    assert.equal(results.filter(r => r.rows[0].allowed).length, 1);
  } finally { await db.close(); }
});
test('native: total reversal and all-items cancellation stay per terminal, reprocess idempotently and never touch the neighbor', async () => {
  const db = await setup();
  try {
    const a = rows(terms[0]), b = rows(terms[1]);
    await batch(db, 20, [a.sale, b.sale], [...a.items, ...b.items]);
    const reversed = preparePdvAuditStorageRows(org, normalizePdvLegalSale({codFilial: '37766', terminalId: terms[0], vendaId: 'same-sale-id',
      dtAbertura: '2026-10-20T10:00:00Z', dtRecebimento: '2026-10-20T10:01:00Z', dtEstorno: '2026-10-20T10:05:00Z', valorTotal: 25,
      isCancelado: false, isEstornado: true, formaPgtos: [{}], itens: [
        {codRef: 'line-A', codProduto: 'A', quantidade: 2, isCancelado: false},
        {codRef: 'line-B', codProduto: 'B', quantidade: 1, isCancelado: false},
      ]}));
    await batch(db, 21, [reversed.sale], reversed.items);
    await batch(db, 22, [reversed.sale], reversed.items);
    const allCancelled = preparePdvAuditStorageRows(org, normalizePdvLegalSale({codFilial: '37766', terminalId: terms[1], vendaId: 'same-sale-id',
      dtAbertura: '2026-10-20T10:00:00Z', dtRecebimento: '2026-10-20T10:01:00Z', valorTotal: 25, isCancelado: true, isEstornado: false, formaPgtos: [{}], itens: [
        {codRef: 'line-A', codProduto: 'A', quantidade: 2, isCancelado: true},
        {codRef: 'line-B', codProduto: 'B', quantidade: 1, isCancelado: true},
      ]}));
    await batch(db, 23, [allCancelled.sale], allCancelled.items);
    await batch(db, 24, [allCancelled.sale], allCancelled.items);
    const r = (await db.query('SELECT terminal_id,is_reversed,reversed_at IS NOT NULL has_reversed_at,has_item_cancellation,registered_units::text reg,cancelled_units::text can FROM pdv_legal_sale_records ORDER BY terminal_id')).rows;
    assert.equal(r.length, 2, 'no duplicate sale rows after reprocessing');
    const life = r.find(x => x.terminal_id === terms[1]), ideal = r.find(x => x.terminal_id === terms[0]);
    assert.equal(ideal.is_reversed, true); assert.equal(ideal.has_reversed_at, true); assert.equal(Number(ideal.reg), 3); assert.equal(Number(ideal.can), 0);
    assert.equal(life.is_reversed, false, 'isCancelado on every item is not a reversal'); assert.equal(life.has_item_cancellation, true);
    assert.equal(Number(life.reg), 0); assert.equal(Number(life.can), 3);
    assert.equal((await db.query('SELECT count(*)::int n FROM pdv_legal_sale_items')).rows[0].n, 4, 'items replaced, never appended');
  } finally { await db.close(); }
});
