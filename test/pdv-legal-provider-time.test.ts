import assert from "node:assert/strict";
import test from "node:test";
import {instantFromPdvLocal} from "../src/pdv-legal/provider-time";

test("horário de caixa só vira instante com timezone explícito",()=>{
  assert.equal(instantFromPdvLocal("2026-10-19T09:34:12","America/Sao_Paulo"),
    "2026-10-19T12:34:12.000Z");
  assert.equal(instantFromPdvLocal("2026-10-19T09:34:12.123456","America/Sao_Paulo"),
    "2026-10-19T12:34:12.123Z");
  assert.equal(instantFromPdvLocal("2026-10-19T12:34:12Z","America/Sao_Paulo"),
    "2026-10-19T12:34:12.000Z");
  assert.equal(instantFromPdvLocal("0001-01-01T00:00:00","America/Sao_Paulo"),null);
});
test("rejeita fuso desconhecido, data inválida e hora de verão ambígua",()=>{
  assert.throws(()=>instantFromPdvLocal("2026-10-19T09:34:12",""),/pdv_timezone_not_verified/);
  assert.throws(()=>instantFromPdvLocal("2026-02-30T10:02:00","America/Sao_Paulo"),/pdv_time_invalid/);
  assert.throws(()=>instantFromPdvLocal("2026-03-08T02:30:00","America/New_York"),/pdv_timezone_ambiguous/);
  assert.throws(()=>instantFromPdvLocal("2026-11-01T01:30:00","America/New_York"),/pdv_timezone_ambiguous/);
});
