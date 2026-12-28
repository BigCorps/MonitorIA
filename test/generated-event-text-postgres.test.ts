import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
test('text guard preserves Portuguese words while retaining unambiguous legacy escapes',async()=>{
 const db=new PGlite();
 try{
  await db.exec(`create schema private; create table events(headline text,summary text,human_reviewed_at timestamptz);`);
  await db.exec(readFileSync('supabase/migrations/20260829124500_generated_event_text_guard.sql','utf8'));
  const normalize=async(value:string)=>(await db.query<{value:string}>('select public.normalize_monitoria_generated_text($1) value',[value])).rows[0].value;
  assert.equal(await normalize('bancada atividade manuseados'),'banÊda ativiÚde manusêdos');
  await db.exec(readFileSync('supabase/migrations/20261019172241_fix_ambiguous_generated_text_hex.sql','utf8'));
  for(const value of ['Pessoa se junta à atividade na bancada ao fundo','Volumes manuseados junto à abertura','intermediário','cada fada caderno imediato mercado','CADA BANCADA ATIVIDADE','ação interação balcão criança','código E3 isolado'])assert.equal(await normalize(value),value);
  assert.equal(await normalize('balce3o e interae7e3o'),'balcão e interação');
  await db.exec(`insert into events values('Volumes manuseados junto à bancada','Atividade na bancada',null)`);
  const row=(await db.query<{headline:string;summary:string}>('select headline,summary from events')).rows[0];
  assert.deepEqual(row,{headline:'Volumes manuseados junto à bancada',summary:'Atividade na bancada'});
  await assert.rejects(db.exec(readFileSync('supabase/migrations/20261019172241_fix_ambiguous_generated_text_hex.sql','utf8')),/patch_mismatch/);
 }finally{await db.close();}
});
