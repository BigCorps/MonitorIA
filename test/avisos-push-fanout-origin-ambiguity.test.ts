import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const fix=readFileSync("supabase/migrations/20261021210000_aviso_push_fanout_origin_ambiguity.sql","utf8");
test("aviso_begin_send no longer shadows the origin columns of the fan-out tables",()=>{
 const body=fix.split("AS $function$")[1].split("$function$;")[0];
 // A bare `origin` identifier in PL/pgSQL is ambiguous next to b.origin/pd.origin.
 assert.doesNotMatch(body.replace(/--.*$/gm,""),/(^|[^._a-z'])origin([^_a-z']|$)/m);
 for(const required of ["v_origin text","into destination,app,v_origin","b.origin=v_origin and b.app_id=app","'origin',v_origin",
  "'a5bd5c828a056cbc89517b47552e02ac'","destination=any(push_destinations)","private.aviso_revalidate(p_dispatch)"])
  assert.ok(fix.includes(required),required);
 assert.match(fix,/BEGIN;[\s\S]*COMMIT;/);
});
