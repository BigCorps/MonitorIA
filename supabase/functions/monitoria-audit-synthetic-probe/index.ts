// One-time synthetic Smart CDN expiry test completed. No privileged access.
Deno.serve(()=>Response.json({ok:false,retired:true},{status:410,headers:{"cache-control":"no-store"}}));
