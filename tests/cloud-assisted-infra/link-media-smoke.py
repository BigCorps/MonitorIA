#!/usr/bin/env python3
"""RTMP link capability smoke test, synthetic frames/localhost only.
No internet, customer cameras, credentials, paid APIs or persistent artifacts.
"""
import argparse,importlib.util,json,pathlib,socket,subprocess,sys,tempfile,time
ROOT=pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'infra/cloud-assisted'))
spec=importlib.util.spec_from_file_location('writer',ROOT/'infra/cloud-assisted/write-source.py')
writer=importlib.util.module_from_spec(spec);spec.loader.exec_module(writer)

def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        return sock.getsockname()[1]

def run(args,timeout=12):
    return subprocess.run(args,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=timeout).returncode

def spawn(args):
    return subprocess.Popen(args,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def alive(number,process):
    for _ in range(60):
        if process.poll() is not None:raise RuntimeError('relay_exited')
        try:
            with socket.create_connection(('127.0.0.1',number),timeout=.2):return
        except OSError:time.sleep(.1)
    raise RuntimeError('relay_not_listening')

def main(media):
    with tempfile.TemporaryDirectory(prefix='monitoria-rtmp-link-') as folder:
        path=pathlib.Path(folder)
        rtsp=port();rtmp=port()
        capability='live/'+('A'*43)  # fixture only; production uses CSPRNG
        source={'protocol':'rtmp','ingestMode':'push_rtmp_link','ingressPort':rtmp}
        config=writer.push_link_media_config(source,capability,1)
        config['rtspAddress']=f'127.0.0.1:{rtsp}'
        config['rtmpAddress']=f'127.0.0.1:{rtmp}'
        config['authInternalUsers'][1]['ips']=['127.0.0.1']
        cfg=path/'media.json';cfg.write_text(json.dumps(config))
        server=spawn([media,str(cfg)]);publisher=None
        video=['ffmpeg','-hide_banner','-loglevel','error','-re','-f','lavfi','-i',
               'testsrc2=size=320x180:rate=10','-an','-c:v','libx264','-preset',
               'ultrafast','-tune','zerolatency','-g','10','-f','flv']
        def publish(name):
            return spawn(video+[f'rtmp://127.0.0.1:{rtmp}/{name}'])
        def read(name,dest):
            return run(['ffmpeg','-hide_banner','-loglevel','error','-rtsp_transport','tcp',
                        '-i',f'rtsp://127.0.0.1:{rtsp}/{name}',
                        '-t','1','-an','-c:v','copy','-y',str(dest)],timeout=18)
        try:
            alive(rtmp,server);alive(rtsp,server)
            # Wrong secret must fail to publish.
            bad=publish('live/'+('B'*43))
            try:
                bad.wait(timeout=12)
                if bad.returncode==0:raise AssertionError('unauthorized_publish_accepted')
            finally:
                if bad.poll() is None:bad.terminate();bad.wait(timeout=5)
            publisher=publish(capability)
            time.sleep(2)
            if publisher.poll() is not None:raise AssertionError('authorized_publish_failed')
            for attempt in range(2):
                dest=path/f'valid-{attempt}.mp4'
                if read(capability,dest)!=0 or dest.stat().st_size<=1000:
                    raise AssertionError('private_read_failed')
                if attempt==0:
                    publisher.terminate();publisher.wait(timeout=5)
                    publisher=publish(capability);time.sleep(2)
            # A second path must not be readable even within localhost.
            if read('live/'+('B'*43),path/'bad.mp4')==0:
                raise AssertionError('unauthorized_read_accepted')
            print('PASS: unique secret path; wrong publisher denied; local RTSP read; reconnect; wrong read denied.')
        finally:
            if publisher and publisher.poll() is None:publisher.terminate();publisher.wait(timeout=5)
            if server.poll() is None:server.terminate();server.wait(timeout=5)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mediamtx',required=True)
    args=parser.parse_args();main(args.mediamtx)
