// One-time 2026-12-18 synthetic test finished. No credentials, database, or storage access.
Deno.serve(()=>new Response(JSON.stringify({ok:false,retired:true}),{status:410,headers:{"content-type":"application/json","cache-control":"no-store"}}));
