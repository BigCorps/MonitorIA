import {createClient} from '@supabase/supabase-js';import {readFile} from 'node:fs/promises';
const keys=JSON.parse(await readFile('work/real-smoke/keys.json','utf8')),fixtures=JSON.parse(await readFile('work/real-smoke/fixtures.json','utf8'));
const admin=createClient('http://127.0.0.1:54321',keys.service,{auth:{persistSession:false,autoRefreshToken:false}});
const b=await admin.storage.createBucket('event-keyframes',{public:false});if(b.error)throw new Error('private_bucket_creation_failed:'+b.error.statusCode);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aDdQAAAAASUVORK5CYII=','base64');
for(const [label,f] of Object.entries(fixtures) as any)for(const kind of ['ready','expired']){
 const u=await admin.storage.from('event-keyframes').upload(f.org+'/synthetic-'+kind+'.png',png,{contentType:'image/png'});
 if(u.error)throw new Error('local_storage_upload_failed:'+u.error.statusCode);console.log(label+': synthetic '+kind+' PNG uploaded to actual private Storage');
}
