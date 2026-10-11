"""Trusted TLS only on loopback; no DNS/global trust changes or remote target."""
import http.client,http.server,json,ssl,subprocess,threading
from pathlib import Path
root=Path(__file__).resolve().parents[3];out=root/'work/real-smoke';tls=out/'tls';tls.mkdir(mode=0o700,exist_ok=True)
def openssl(*args):
 subprocess.run(['openssl',*args],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
 openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=MonitorIA isolated QA CA','-keyout',str(tls/'ca.key'),'-out',str(tls/'ca.crt'),'-addext','basicConstraints=critical,CA:TRUE','-addext','keyUsage=critical,keyCertSign,cRLSign')
 openssl('req','-newkey','rsa:2048','-nodes','-subj','/CN=monitoria.cam','-keyout',str(tls/'server.key'),'-out',str(tls/'server.csr'))
 (tls/'extensions').write_text('subjectAltName=DNS:monitoria.cam,DNS:vip.monitoria.cam\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n')
 openssl('x509','-req','-in',str(tls/'server.csr'),'-CA',str(tls/'ca.crt'),'-CAkey',str(tls/'ca.key'),'-CAcreateserial','-days','1','-extfile',str(tls/'extensions'),'-out',str(tls/'server.crt'))
 class Proxy(http.server.BaseHTTPRequestHandler):
  def log_message(self,*args):pass # Never log cookie-bearing requests.
  def handle_request(self):
   host=self.headers.get('Host','').split(':')[0]
   if host not in ('monitoria.cam','vip.monitoria.cam'):
    self.send_error(421);return
   port=3000 if host=='monitoria.cam' else 3001
   conn=http.client.HTTPConnection('127.0.0.1',port,timeout=15)
   try:
    headers={k:v for k,v in self.headers.items() if k.lower() not in ('connection','transfer-encoding')}
    headers['X-Forwarded-Proto']='https';headers['X-Forwarded-Host']=host
    body=self.rfile.read(int(self.headers.get('Content-Length','0')))
    conn.request(self.command,self.path,body,headers);res=conn.getresponse();data=res.read()
    self.send_response(res.status)
    for k,v in res.getheaders():
     if k.lower() not in ('connection','transfer-encoding','content-length'):self.send_header(k,v)
    self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
   finally:conn.close()
  do_GET=handle_request;do_POST=handle_request
 server=http.server.ThreadingHTTPServer(('127.0.0.1',3443),Proxy)
 context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);context.minimum_version=ssl.TLSVersion.TLSv1_2
 context.load_cert_chain(str(tls/'server.crt'),str(tls/'server.key'));server.socket=context.wrap_socket(server.socket,server_side=True)
 thread=threading.Thread(target=server.serve_forever,daemon=True);thread.start()
 try:
  subprocess.run(['npx','--yes','--package=node@22','--call','node --import tsx scripts/fixtures/assistant-local-smoke-v3/https-checkpoint.ts'],cwd=root,check=True)
 finally:server.shutdown();server.server_close();thread.join()
finally:
 for path in tls.glob('*'):path.unlink()
 tls.rmdir()
