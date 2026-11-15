#!/usr/bin/env python3
"""Real MediaMTX + FFmpeg transport test, loopback synthetic frames only. No AI/backend/camera."""
import argparse,json,pathlib,socket,subprocess,sys,tempfile,time
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[2]/'infra/cloud-assisted'))
import importlib.util
module=importlib.util.spec_from_file_location('writer',pathlib.Path(__file__).resolve().parents[2]/'infra/cloud-assisted/write-source.py');writer=importlib.util.module_from_spec(module);module.loader.exec_module(writer)

def port():
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));return sock.getsockname()[1]
def alive(port,process):
    for _ in range(100):
        if process.poll() is not None: raise RuntimeError('relay_exited')
        try:
            with socket.create_connection(('127.0.0.1',port),timeout=.2):return
        except OSError:time.sleep(.05)
    raise RuntimeError('listener_missing')
def spawn(args):return subprocess.Popen(args,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
def main(media):
    with tempfile.TemporaryDirectory(prefix='monitoria-media-smoke-') as directory:
        directory=pathlib.Path(directory)
        rtsp,rtmp,relay_port=port(),port(),port()
        origin=writer.media_config({});origin['rtspAddress']=f'127.0.0.1:{rtsp}';origin['rtmp']=True;origin['rtmpAddress']=f'127.0.0.1:{rtmp}';origin['paths']={'source':{'source':'publisher'}}
        origin_file=directory/'origin.json';origin_file.write_text(json.dumps(origin))
        origin_process=spawn([media,str(origin_file)]);relay=None;publisher=None
        try:
            alive(rtsp,origin_process);alive(rtmp,origin_process)
            publisher_command=['ffmpeg','-hide_banner','-loglevel','error','-re','-f','lavfi','-i','testsrc2=size=320x180:rate=10','-an','-c:v','libx264','-preset','ultrafast','-tune','zerolatency','-g','10','-f','flv',f'rtmp://127.0.0.1:{rtmp}/source']
            publisher=spawn(publisher_command)
            time.sleep(1)
            for protocol,upstream in [('rtmp',f'rtmp://127.0.0.1:{rtmp}/source'),('rtsp',f'rtsp://127.0.0.1:{rtsp}/source')]:
                configuration=writer.media_config({'camera':upstream});configuration['rtspAddress']=f'127.0.0.1:{relay_port}'
                config_file=directory/'relay.json';config_file.write_text(json.dumps(configuration))
                relay=spawn([media,str(config_file)]);alive(relay_port,relay)
                for attempt in [1,2]:
                    # Interrupt and restart the upstream publisher; the unchanged
                    # sidecar must recover without reinstallation or new identity.
                    if attempt==2:
                        publisher.terminate();publisher.wait(timeout=5)
                        time.sleep(.3);publisher=spawn(publisher_command)
                        time.sleep(.5)
                    output=directory/f'{protocol}-{attempt}.mp4'
                    for retry in range(6):
                        try:
                            subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-rtsp_transport','tcp','-i',f'rtsp://127.0.0.1:{relay_port}/stream0','-t','1','-an','-c:v','copy','-y',str(output)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=20)
                            break
                        except subprocess.CalledProcessError:
                            if retry==5:raise
                            time.sleep(1)
                    assert output.stat().st_size>1000
                image=directory/f'{protocol}.jpg'
                subprocess.run(['ffmpeg','-hide_banner','-loglevel','error','-i',str(output),'-frames:v','1','-y',str(image)],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True,timeout=10)
                assert image.read_bytes()[:2]==b'\xff\xd8'
                relay.terminate();relay.wait(timeout=5);relay=None
            print('MediaMTX 1.21.1: RTMP/RTSP pull -> isolated-sidecar RTSP, first JPEG, bounded MP4 and reconnect passed with synthetic loopback source. Commercial camera pending.')
        finally:
            for process in [relay,publisher,origin_process]:
                if process and process.poll() is None:process.terminate();process.wait(timeout=5)
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--mediamtx',required=True);args=parser.parse_args();main(args.mediamtx)
