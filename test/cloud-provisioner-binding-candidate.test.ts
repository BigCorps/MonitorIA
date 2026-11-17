import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assistedDb, uuid } from "./support/cloud-assisted-db.js";

const migration = readFileSync(new URL("../supabase/migrations/20261117200000_cloud_provisioner_jobs.sql", import.meta.url), "utf8");

// Regressão do piloto Potengi: discover retornou found=1, connected=1 e connectedCameraIds=[].
// O UUID real precisa vir do banco, restrito a organização + Agent + instalação, nunca inventado.
test("real SQL: candidato ao vínculo recupera só a câmera real da instalação e satisfaz o bind", async () => {
  const db = await assistedDb();
  try {
    await db.exec(migration);
    const q = async <T = any>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]?.r;
    const candidate = (id: string) => q<any>("select public.cloud_assisted_binding_candidate($1) r", [id]);
    const request = await q<any>("select public.request_cloud_assisted_onboarding($1,$2,'cloud_assisted','rtmp',$3) r", [uuid(1), uuid(100), uuid(300)]);
    await assert.rejects(() => candidate(uuid(999)), /request_not_found/);
    assert.deepEqual(await candidate(request.id), { status: "not_prepared" });

    await q(`select public.manage_cloud_assisted_onboarding('${request.id}','${uuid(1)}',0,'diagnose') r`);
    // Agent local já existente no site original do cliente: nunca pode ser escolhido.
    await db.exec(`insert into public.agents(id,organization_id,site_id,name,status,platform) values('${uuid(400)}','${uuid(10)}','${uuid(100)}','Local','online','linux')`);
    const plan = await q<any>("select public.manage_cloud_assisted_onboarding($1,$2,1,'prepare',null,null,null,$3) r", [request.id, uuid(1), "a".repeat(64)]);
    assert.deepEqual(await candidate(request.id), { status: "agent_not_paired" });

    const agent = (await db.query<{ agent_id: string }>(
      "select * from public.consume_agent_pairing_code($1,'Cloud',$2,'linux','x64','1.0.6','{}')", ["a".repeat(64), "tokenhash"],
    )).rows[0].agent_id;
    assert.deepEqual(await candidate(request.id), { status: "camera_not_registered", agentId: agent });

    const camera = (id: number, org: string, site: string, status = "paired") =>
      db.exec(`insert into public.cameras(id,organization_id,site_id,name,status,pairing_status) values('${uuid(id)}','${org}','${site}','C${id}','online','${status}')`);
    const link = (agentId: string, id: number, enabled = true) => db.exec(`insert into public.agent_cameras values('${agentId}','${uuid(id)}',${enabled},now())`);
    // Iscas: outra organização, Agent local do site original, câmera sem vínculo,
    // vínculo desabilitado e câmera não pareada. Nenhuma pode aparecer.
    await camera(501, uuid(20), uuid(200));
    await assert.rejects(() => link(agent, 501), /unsafe_binding/); // gatilho existente já impede vínculo cruzado
    await camera(502, uuid(10), uuid(100)); await link(uuid(400), 502);
    await camera(503, uuid(10), plan.connectionSiteId);
    await camera(504, uuid(10), plan.connectionSiteId); await link(agent, 504, false);
    await camera(505, uuid(10), plan.connectionSiteId, "pending"); await link(agent, 505);
    assert.deepEqual(await candidate(request.id), { status: "camera_not_registered", agentId: agent });

    await camera(510, uuid(10), plan.connectionSiteId); await link(agent, 510);
    const ready = await candidate(request.id);
    assert.deepEqual(ready, { status: "ready", agentId: agent, cameraId: uuid(510), installationId: plan.installationId });

    // O candidato satisfaz exatamente as regras da ação 'bind' existente.
    const bound = await q<any>("select public.manage_cloud_assisted_onboarding($1,$2,2,'bind',$3,$4,null,null,true) r", [request.id, uuid(1), ready.agentId, ready.cameraId]);
    assert.equal(bound.state, "validando");
    assert.equal(bound.cameraId, uuid(510));

    // Duas câmeras reais: ambíguo, sem devolver nenhum UUID de câmera.
    await camera(511, uuid(10), plan.connectionSiteId); await link(agent, 511);
    const ambiguous = await candidate(request.id);
    assert.equal(ambiguous.status, "ambiguous_cameras");
    assert.equal("cameraId" in ambiguous, false);

    await db.exec("select set_config('test.role','authenticated',false)");
    await assert.rejects(() => candidate(request.id), /service_role_required/);
  } finally {
    await db.close();
  }
});
