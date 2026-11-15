import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
test('cloud migration filenames mirror the applied principal history with byte-identical SQL and no duplicate originals',()=>{
 const directory=new URL('../supabase/migrations/',import.meta.url);
 const records=[
  ['20261114231034','20261115173306','cloud_assisted_onboarding','b6d22921a482ebb377b503f273c5129dd720d71d5dd11ec8023f0bc0aca8d4f8'],
  ['20261114233907','20261115173315','cloud_assisted_gateway_qualification','f7e6508b5f80f59d5618eaeed5927f7260eae5b30d191ba6d1f7fb2832fa6dd8'],
  ['20261115152517','20261115173324','cloud_assisted_trial_tracking_mfa_fix','d10f631094c799d09a1cc71ac311f2a2ecba379edb30a8a5aef09e0098768605'],
 ];
 for(const [original,applied,name,digest] of records){
  assert.equal(existsSync(new URL(original+'_'+name+'.sql',directory)),false);
  assert.equal(readdirSync(directory).filter(f=>f.startsWith(applied+'_')).length,1);
  assert.equal(createHash('sha256').update(readFileSync(new URL(applied+'_'+name+'.sql',directory))).digest('hex'),digest);
 }
});
