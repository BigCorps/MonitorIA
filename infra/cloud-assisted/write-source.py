#!/usr/bin/env python3
"""Prompt hidden local source URLs; pin numeric upstreams; never print credentials."""
import argparse,getpass,importlib.util,json,secrets,socket,sys
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit
from cloudctl import ROOT,atomic,checked_uuid,local_root,public_v4,validate

def pinned_url(url,source,resolver=socket.getaddrinfo):
    if any(ord(c)<33 for c in url) or '\\' in url:raise ValueError('source_rejected')
    parsed=urlsplit(url)
    if parsed.scheme!=source['protocol'] or parsed.fragment or not parsed.hostname:raise ValueError('source_rejected')
    port=parsed.port or (554 if parsed.scheme=='rtsp' else 1935)
    if port!=source['port']:raise ValueError('source_rejected')
    # Inspect A AND AAAA; pilot denies IPv6 rather than ignoring it. Mixed DNS is rejected.
    answers=resolver(parsed.hostname,port,type=socket.SOCK_STREAM)
    addresses={public_v4(answer[4][0]) for answer in answers}
    if not addresses or source['address'] not in addresses:raise ValueError('unapproved_dns')
    if len(addresses)!=1:raise ValueError('repin_requires_single_approved_answer')
    # Preserve locally supplied userinfo/path/query, but NEVER resolve hostname in runtime.
    userinfo=parsed.netloc.rsplit('@',1)[0]+'@' if '@' in parsed.netloc else ''
    return urlunsplit((parsed.scheme,userinfo+source['address']+':'+str(port),parsed.path,parsed.query,''))

def media_config(sources):
    if len(sources)>1: raise ValueError('one_source_per_installation')
    # The Cloud Agent 1.0.6 uses scoped discovery of MediaMTX /stream0; never scan the LAN.
    # Exactly one pull upstream: no aliases opening duplicate camera sessions.
    return {'logLevel':'error','logDestinations':['stdout'],'api':False,'metrics':False,'pprof':False,'playback':False,
        'rtsp':True,'rtspAddress':'10.253.0.1:8554','rtspTransports':['tcp'],'rtmp':False,'hls':False,'webrtc':False,'srt':False,'moq':False,
        'paths':{camera:{'source':url,'sourceOnDemand':True,'rtspTransport':'tcp'} if url.startswith('rtsp:') else {'source':url,'sourceOnDemand':True} for camera,url in [('stream0',url) for url in sources.values()]}}

def main(identity):
    local_root();checked_uuid(identity)
    if not sys.stdin.isatty():raise ValueError('interactive_local_terminal_required')
    spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    row=next(r for r in spec['installations'] if r['installationId']==identity)
    source=row['sources'][0]
    target=ROOT/identity/'relay.json'
    if source['protocol']=='rtmp_push':
        # The authorizer has already approved the WAN origin address in inventory.
        # The password is entered only on the operator's local TTY; it never
        # appears in argv, shell history, API requests, or this printed receipt.
        path=Path(__file__).with_name('rtmp-push-preflight.py')
        module_spec=importlib.util.spec_from_file_location('monitoria_cloud_rtmp_preflight',path)
        if not module_spec or not module_spec.loader:raise ValueError('push_config_generator_missing')
        module=importlib.util.module_from_spec(module_spec);module_spec.loader.exec_module(module)
        username='monpush_'+secrets.token_hex(6)
        password=getpass.getpass('Publisher password (32-128 alphanumeric/_/-, hidden): ')
        config=module.build_media_config(
            mode='staged-ip-allowlisted-rtmp',
            publisher_user=username,publisher_secret=password,
            publisher_ip=source['address'],slot=row['networkSlot'])
        if target.exists():atomic(target.with_suffix('.previous'),target.read_text())
        atomic(target,json.dumps(config,sort_keys=True)+'\n')
        print('Configured private RTMP receiver for this installation. No service activated.')
        print('Publisher username (not a password):',username)
        print('Use the confirmed password locally in the Mibo URL: '
              'rtmp://45.231.133.85:'+str(source['port'])+'/stream0?user='+username+'&pass=<LOCAL_PASSWORD>')
        return
    sources={source['sourceId']:pinned_url(getpass.getpass('Authorized source URL (hidden, VM-local only): '),source)}
    if target.exists():atomic(target.with_suffix('.previous'),target.read_text())
    atomic(target,json.dumps(media_config(sources),sort_keys=True)+'\n')
    print('Local relay configuration saved. Restart only this installation after verification.')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--installation',required=True);args=parser.parse_args()
    try:main(args.installation)
    except (ValueError,OSError,KeyError,StopIteration):print('Source rejected; check authorization, public DNS and pinned manifest. No source was logged.',file=sys.stderr);sys.exit(1)
