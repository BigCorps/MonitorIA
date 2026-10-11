import os,json,subprocess,sys
from pathlib import Path
root=Path(__file__).resolve().parents[3];out=root/'work/real-smoke';keys=json.loads((out/'keys.json').read_text())
env=dict(os.environ)
for name in list(env):
 if name.startswith(('OPENAI','MONITORIA_ASSISTANT','MONITORIA_HYBRID','MONITORIA_EMBEDDING')):env.pop(name,None)
# Explicit empties/OFF override Next dotenv loading, rather than deleting credentials.
env.update(OPENAI_API_KEY='',RESEND_API_KEY='',MONITORIA_ASSISTANT_HYBRID_V3_ENABLED='false',MONITORIA_ASSISTANT_HYBRID_V3_ROLLOUT='manual',MONITORIA_ASSISTANT_HYBRID_V3_ORGANIZATIONS='',MONITORIA_ASSISTANT_EMBEDDINGS_V3_ENABLED='false',NEXT_PUBLIC_SUPABASE_URL='http://127.0.0.1:54321',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=keys['anon'],SUPABASE_SERVICE_ROLE_KEY=keys['service'],NEXT_TELEMETRY_DISABLED='1',VERCEL_ENV='production' if os.environ.get('MONITORIA_LOCAL_HTTPS_CHECKPOINT')=='true' else 'preview')
if sys.argv[1]=='build':
 with (out/'web-build.log').open('w') as log:subprocess.run(['npx','--yes','--package=node@22','--call','npm run check && npm test && npm run build'],cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT,check=True)
else:
 port=sys.argv[1]
 subprocess.run(['npx','--yes','--package=node@22','--call','node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port '+port],cwd=root,env=env,check=True)
