from http.server import ThreadingHTTPServer,BaseHTTPRequestHandler
import http.client,json,subprocess
def ip(name):
 r=subprocess.run(['docker','--host=unix:///var/run/docker.sock','inspect','monitoria-real-smoke-'+name,'--format','{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}'],capture_output=True,text=True,check=True);return r.stdout.strip()
dest={"auth/v1":(ip('auth'),9999),"rest/v1":(ip('rest'),3000),"storage/v1":(ip('storage'),5000)}
class Gateway(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def handle_request(self):
  prefix=next((x for x in dest if self.path.startswith('/'+x+'/')),None)
  if not prefix:self.send_error(404);return
  host,port=dest[prefix];path=self.path[len(prefix)+1:];body=self.rfile.read(int(self.headers.get('content-length',0)))
  headers={k:v for k,v in self.headers.items() if k.lower() not in ['host','connection','transfer-encoding']}
  headers['X-Forwarded-Host']='127.0.0.1:54321';headers['X-Forwarded-Proto']='http';headers['X-Forwarded-Path']=self.path
  c=http.client.HTTPConnection(host,port,timeout=15);c.request(self.command,path,body or None,headers);r=c.getresponse();data=r.read()
  self.send_response(r.status)
  for k,v in r.getheaders():
   if k.lower() not in ['connection','transfer-encoding','content-length']:self.send_header(k,v)
  self.send_header('content-length',str(len(data)));self.end_headers();self.wfile.write(data);c.close()
 do_HEAD=do_GET=do_POST=do_PUT=do_DELETE=do_PATCH=do_OPTIONS=handle_request
ThreadingHTTPServer(('127.0.0.1',54321),Gateway).serve_forever()
