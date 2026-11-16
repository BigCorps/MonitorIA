#!/usr/bin/env python3
"""Prompt hidden local source URLs; pin numeric upstreams; never print credentials."""
import argparse,getpass,json,re,socket,sys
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
    # Frozen 1.0.5 discovers its generic /stream0 path; manualRtspUrl arrived later.
    # Exactly one pull upstream: no aliases opening duplicate camera sessions.
    return {'logLevel':'error','logDestinations':['stdout'],'api':False,'metrics':False,'pprof':False,'playback':False,
        'rtsp':True,'rtspAddress':'10.253.0.1:8554','rtspTransports':['tcp'],'rtmp':False,'hls':False,'webrtc':False,'srt':False,'moq':False,
        'paths':{camera:{'source':url,'sourceOnDemand':True,'rtspTransport':'tcp'} if url.startswith('rtsp:') else {'source':url,'sourceOnDemand':True} for camera,url in [('stream0',url) for url in sources.values()]}}

def push_media_config(source, publisher_password, slot):
    # Plain RTMP: per-installation password + fixed publisher IP ACL, never public/anonymous.
    # The password is entered only at a hidden local prompt and never reaches the manifest.
    if source.get('ingestMode')!='push_rtmp' or source.get('protocol')!='rtmp':raise ValueError('not_push_source')
    if not isinstance(publisher_password,str) or not re.fullmatch(r'[A-Za-z0-9_-]{32,128}',publisher_password):
        raise ValueError('random_publisher_password_required')
    if type(slot)!=int or not 1<=slot<=200:raise ValueError('invalid_slot')
    return {'logLevel':'error','logDestinations':['stdout'],'api':False,'metrics':False,'pprof':False,
        'playback':False,'rtsp':True,'rtspAddress':'10.253.0.1:8554','rtspTransports':['tcp'],
        'rtmp':True,'rtmpEncryption':'no','rtmpAddress':f'10.254.{slot}.2:1935',
        'hls':False,'webrtc':False,'srt':False,'moq':False,
        'authMethod':'internal','authInternalUsers':[
            {'user':'publisher','pass':publisher_password,'ips':[source['address']+'/32'],
             'permissions':[{'action':'publish','path':'stream0'}]},
            {'user':'any','ips':['127.0.0.1','10.253.0.1'],
             'permissions':[{'action':'read','path':'stream0'}]}],
        'paths':{'stream0':{'source':'publisher','overridePublisher':False}}}

def main(identity):
    local_root();checked_uuid(identity)
    if not sys.stdin.isatty():raise ValueError('interactive_local_terminal_required')
    spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    row=next(r for r in spec['installations'] if r['installationId']==identity)
    source=row['sources'][0]
    if source.get('ingestMode')=='push_rtmp':
        # Never enable plaintext video ingress through an unattended/scripted run.
        if input('Plain RTMP is NOT encrypted. Type AUTHORIZE_PLAINTEXT_PILOT to proceed: ').strip()!='AUTHORIZE_PLAINTEXT_PILOT':
            raise ValueError('explicit_pilot_acknowledgment_required')
        secret=getpass.getpass('Unique random 32-128 character publisher password (hidden): ')
        config=push_media_config(source,secret,row['networkSlot'])
    else:
        sources={s['sourceId']:pinned_url(getpass.getpass('Authorized source URL (hidden, VM-local only): '),s) for s in row['sources']}
        config=media_config(sources)
    target=ROOT/identity/'relay.json'
    if target.exists():atomic(target.with_suffix('.previous'),target.read_text())
    atomic(target,json.dumps(config,sort_keys=True)+'\n')
    print('Local relay configuration saved. Restart only this installation after verification.')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--installation',required=True);args=parser.parse_args()
    try:main(args.installation)
    except (ValueError,OSError,KeyError,StopIteration):print('Source rejected; check authorization, public DNS and pinned manifest. No source was logged.',file=sys.stderr);sys.exit(1)
