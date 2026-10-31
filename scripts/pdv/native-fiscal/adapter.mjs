// Test-only PGlite-shaped port. Every query runs on the real isolated server.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
const exec = promisify(execFile);
const container = process.env.PDV_NATIVE_TEST_CONTAINER;
if (!/^pdv-fiscal-audit-[a-f0-9]{12}$/.test(container ?? '')) throw Error('Isolated runner required');
async function sql(database, statement) {
  try {
    const {stdout} = await exec('docker', ['exec', container, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', database, '-c', statement], {maxBuffer: 8 * 1024 * 1024});
    return stdout.trim();
  } catch (error) { throw Error(error.stderr || 'Native SQL failed'); }
}
function literal(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') { if (!Number.isFinite(value)) throw Error('Invalid test number'); return String(value); }
  if (typeof value === 'boolean') return String(value);
  return "'" + String(value).replaceAll("'", "''") + "'";
}
export class PGlite {
  constructor() {
    this.database = 'fixture_' + randomUUID().replaceAll('-', '');
    this.ready = sql('postgres', `CREATE DATABASE ${this.database}`);
  }
  async exec(statement) {
    await this.ready;
    // Roles are cluster-global in native PG; the runner creates them once with
    // production-like BYPASSRLS for service_role. Only fixture CREATE ROLE is removed.
    statement = statement.replace(/create role (anon|authenticated|service_role)(?: bypassrls)?\s*;/gi, '');
    await sql(this.database, statement);
    return [];
  }
  async query(statement, parameters = []) {
    await this.ready;
    statement = statement.replace(/\$(\d+)\b/g, (_, index) => {
      if (Number(index) > parameters.length) throw Error('Missing test parameter');
      return literal(parameters[Number(index) - 1]);
    }).trim().replace(/;$/, '');
    if (/^select\b/i.test(statement)) {
      const raw = await sql(this.database, `SELECT coalesce(json_agg(q),'[]'::json) FROM (${statement}) q`);
      return {rows: JSON.parse(raw)};
    }
    await sql(this.database, statement);
    return {rows: []};
  }
  async close() { await this.ready; await sql('postgres', `DROP DATABASE ${this.database} WITH (FORCE)`); }
}
