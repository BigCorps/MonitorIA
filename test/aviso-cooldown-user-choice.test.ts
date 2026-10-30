import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const s=readFileSync("supabase/migrations/20261021113000_aviso_cooldown_user_choice_and_multirecipient.sql","utf8");
test("customer can opt out of timing delay while every recipient is still idempotent",()=>{
 assert.match(s,/cooldown_minutes BETWEEN 0 AND 1440/);
 assert.match(s,/if r.cooldown_minutes>0 AND NOT/);
 assert.match(s,/NOT \(source_kind=r.source_kind AND source_id=p_source\)/);
 assert.doesNotMatch(s,/DROP CONSTRAINT aviso_dispatch_once/);
 assert.doesNotMatch(s,/DELETE FROM public\.aviso_dispatches/);
});
