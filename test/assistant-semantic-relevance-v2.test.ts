import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import fixture from "./fixtures/assistant-semantic-relevance-v2.json";
import { projectEmbeddingQuery, projectEmbeddingSource, isSafeEmbeddingText, EMBEDDING_TEXT_VERSION } from "../src/assistant/embedding-v3";
import { expandLexicalQueryV3 } from "../src/assistant/lexical-v3";
import { semanticCompatible } from "../src/assistant/semantic-compatibility-v3";
import { createHybridFixture, asUser, searchFixture, uuid, ORG, CAM, SITE, vector768 } from "./support/assistant-hybrid-db";

test("closed v2 projection preserves vehicle/action distinctions and rejects unrepresented intentions", () => {
  assert.equal(EMBEDDING_TEXT_VERSION,2);
  for (const query of ["carro vermelho","objeto amarelo","pessoa João","duas pessoas","carroça","motorista","motobomba","portabilidade","texto infantil",
    "pessoa sem mochila","não houve entrega","nenhuma criança","exceto moto",'"moto na entrada"',"criança ou adulto","carro perto da bicicleta"])
    assert.equal(projectEmbeddingQuery(query),null,query);
  assert.notEqual(projectEmbeddingQuery("carro"),projectEmbeddingQuery("moto"));
  assert.notEqual(projectEmbeddingQuery("objeto retirado"),projectEmbeddingQuery("objeto presente"));
  assert.equal(projectEmbeddingQuery("motocicleta"),projectEmbeddingQuery("moto"));
  assert.equal(projectEmbeddingQuery("criança"),"acontecimento pessoa");
  assert.doesNotMatch(projectEmbeddingSource("Texto infantil na caixa","object_present"),/crianca|pessoa/);
  assert.equal(projectEmbeddingSource("Não houve retirada de objeto","object_present"),"acontecimento atividade");
  for(const scene of fixture.scenes) assert.ok(isSafeEmbeddingText(projectEmbeddingSource(scene.text,scene.type)));
});

test("compatibility rejects contradictory evidence even at perfect semantic distance", () => {
  const car=fixture.scenes.find(s=>s.id==='car')!,moto=fixture.scenes.find(s=>s.id==='motorbike')!,guitar=fixture.scenes.find(s=>s.id==='guitar')!;
  assert.equal(semanticCompatible("moto na entrada",car),false);
  assert.equal(semanticCompatible("moto na entrada",moto),true);
  assert.equal(semanticCompatible("caminhão",car),false);
  assert.equal(semanticCompatible("objeto retirado",guitar),false);
  assert.equal(semanticCompatible("criança",fixture.scenes.find(s=>s.id==='text-child-mention')!,"child"),false);
  assert.equal(semanticCompatible("criança",fixture.scenes.find(s=>s.id==='child-low-confidence')!,"child"),false);
  assert.equal(semanticCompatible("criança",fixture.scenes.find(s=>s.id==='child')!,null),false);
  assert.equal(semanticCompatible("cachorro",fixture.scenes.find(s=>s.id==='cat')!),false);
  assert.equal(semanticCompatible("pessoa entrou",fixture.scenes.find(s=>s.id==='person-waiting')!),false);
  assert.equal(semanticCompatible("violão",fixture.scenes.find(s=>s.id==='piano')!),false);
  const removed=fixture.scenes.find(s=>s.id==='box-removed')!;
  assert.equal(semanticCompatible("caixa no balcão",removed),false);
  assert.equal(semanticCompatible("caixa retirada do balcão",removed),true);
  assert.equal(semanticCompatible("carro na entrada",car),false);
  assert.equal(semanticCompatible("carro entrou",car),true);
});

test("pending SQL v2 projection and semantic compatibility agree with local evaluator",async(t)=>{
  const db=await createHybridFixture();
  try {
    for(const [i,scene] of fixture.scenes.entries()) {
      const id=uuid(200+i);
      const payload={people:scene.age?[{apparentAgeGroup:scene.age,apparentAgeGroupConfidence:scene.ageConfidence??0}]:[]};
      await db.query(`insert into events(id,organization_id,camera_id,site_id,headline,summary,primary_event_type,started_at,expires_at,analyzed_payload)
        values($1,$2,$3,$4,$5,$5,$6,'2026-10-09T14:00:00Z','2099-01-01',$7)`,[id,ORG,CAM,SITE,scene.text,scene.type,JSON.stringify(payload)]);
      for(const type of ('vehicleTypes' in scene?scene.vehicleTypes:[])??[]) await db.query('insert into event_vehicles values($1,$2,$3)',[id,ORG,type]);
      const text=(await db.query<{text:string}>('select assistant_embedding_text as text from events where id=$1',[id])).rows[0].text;
      assert.equal(text,projectEmbeddingSource(scene.text,scene.type),scene.id);
      await db.query(`insert into event_embeddings(event_id,organization_id,model,dimensions,embedding,source_hash,text_version,expires_at)
        select id,organization_id,'text-embedding-3-small',768,$2,assistant_embedding_hash,2,expires_at from events where id=$1`,[id,vector768()]);
    }
    // Orthogonal lexical results are intentionally retained. Compare ONLY semantic provenance.
    for(const q of fixture.questions) await t.test(q.text,async()=>{
      const queryResult=(await db.query<{text:string}>("select public.assistant_embedding_query_v2($1) as text",[q.text])).rows[0].text;
      assert.equal(queryResult,projectEmbeddingQuery(q.text));
      const expanded=(await db.query<{text:string}>("select public.assistant_lexical_expansion_v3($1) as text",[q.text])).rows[0].text;
      assert.equal(expanded,expandLexicalQueryV3(q.text));
      const found:any=await asUser(db,()=>searchFixture(db,{p_query:q.text,p_embedding:vector768(),p_semantic_query:q.text,p_apparent_age_group:q.age,p_limit:50}));
      const actual=found.events.filter((e:any)=>e.matchType!=='lexical'&&Number(e.id.slice(-12))>=200).map((e:any)=>e.id).sort();
      const expected=fixture.scenes.flatMap((scene,i)=>semanticCompatible(q.text,scene,q.age)?[uuid(200+i)]:[]).sort();
      assert.deepEqual(actual,expected);
    });
    await asUser(db,async()=>{
      const missing=await searchFixture(db,{p_query:'remessa',p_embedding:vector768(),p_semantic_query:null});
      assert.ok(missing.events.every((e:any)=>e.matchType==='lexical'));
      const bypass=await searchFixture(db,{p_query:'nenhuma moto',p_embedding:vector768(),p_semantic_query:'moto'});
      assert.ok(bypass.events.every((e:any)=>e.matchType==='lexical'));
      for(const query of ['carro vermelho','objeto amarelo','pessoa João']) {
        const altered=await searchFixture(db,{p_query:query,p_embedding:vector768(),p_semantic_query:query});
        assert.ok(altered.events.every((e:any)=>e.matchType==='lexical'));
      }
      const unrelated=await searchFixture(db,{p_query:'carro vermelho',p_embedding:vector768(),p_semantic_query:'carro'});
      assert.ok(unrelated.events.every((e:any)=>e.matchType==='lexical'));
      const expanded=await searchFixture(db,{p_query:expandLexicalQueryV3('violão'),p_embedding:vector768(),p_semantic_query:'violão'});
      assert.ok(expanded.events.some((e:any)=>e.id===uuid(213)&&e.matchType!=='lexical'));
    });
    const pending=await readFile('supabase/migrations/20261010190245_assistant_hybrid_search_v3.sql','utf8');
    assert.match(pending,/md5\('v2:'/);
    assert.doesNotMatch(pending,/text_version\s*=\s*1/);
  } finally {await db.close();}
});
