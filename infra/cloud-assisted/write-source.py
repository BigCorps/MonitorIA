#!/usr/bin/env python3
"""Prompt hidden local source URLs; pin numeric upstreams; never print credentials."""
import argparse,getpass,json,re,socket,sys,secrets
from pathlib import Path
from urllib.parse import urlsplit,urlunsplit
from cloudctl import ROOT,atomic,checked_uuid,local_root,public_v4,validate
PUBLIC_HOST='45.231.133.85'  # Dedicated DataVirtua pilot only.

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

def validated_publish_path(value):
    # Intelbras Mibo native RTMP mode: live/liveStream_<device>_0_0.
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+){1,3}',value) or len(value)>160:
        raise ValueError('invalid_publisher_path')
    return value

def push_media_config(source, path, slot):
    # Native Mibo mode does not support a configurable publisher password.
    # Restrict both at nft ingress and MediaMTX authorization by IPv4 and path.
    if source.get('ingestMode')!='push_rtmp' or source.get('protocol')!='rtmp':raise ValueError('not_push_source')
    path=validated_publish_path(path)
    if type(slot)!=int or not 1<=slot<=200:raise ValueError('invalid_slot')
    return {'logLevel':'error','logDestinations':['stdout'],'api':False,'metrics':False,'pprof':False,
        'playback':False,'rtsp':True,'rtspAddress':'10.253.0.1:8554','rtspTransports':['tcp'],
        'rtmp':True,'rtmpEncryption':'no','rtmpAddress':f'10.254.{slot}.2:1935',
        'hls':False,'webrtc':False,'srt':False,'moq':False,
        'authMethod':'internal','authInternalUsers':[
            {'user':'any','ips':[source['address']+'/32'],
             'permissions':[{'action':'publish','path':path}]},
            {'user':'any','ips':['127.0.0.1','10.253.0.1'],
             'permissions':[{'action':'read','path':path}]}],
        'paths':{path:{'source':'publisher','overridePublisher':False}}}

def push_link_media_config(source, path, slot):
    """MediaMTX exact-path capability: no anonymous fallback, no camera IP dependency."""
    if source.get('ingestMode')!='push_rtmp_link' or source.get('protocol')!='rtmp':
        raise ValueError('not_link_source')
    if not re.fullmatch(r'live/[A-Za-z0-9_-]{43}',path):
        raise ValueError('invalid_link_capability')
    if type(slot)!=int or not 1<=slot<=200:raise ValueError('invalid_slot')
    return {
        'logLevel':'error','logDestinations':['stdout'],
        'api':False,'metrics':False,'pprof':False,'playback':False,
        'rtsp':True,'rtspAddress':'10.253.0.1:8554','rtspTransports':['tcp'],
        'rtmp':True,'rtmpEncryption':'no','rtmpAddress':f'10.254.{slot}.2:1935',
        'hls':False,'webrtc':False,'srt':False,'moq':False,
        'authMethod':'internal','authInternalUsers':[
            {'user':'any','ips':[],'permissions':[{'action':'publish','path':path}]},
            {'user':'any','ips':['127.0.0.1','10.253.0.1'],
             'permissions':[{'action':'read','path':path}]},
        ],
        'paths':{path:{'source':'publisher','overridePublisher':False}}
    }

def print_link(source, config):
    candidates=[path for path, settings in config.get('paths',{}).items()
                if settings.get('source')=='publisher' and re.fullmatch(r'live/[A-Za-z0-9_-]{43}',path)]
    if source.get('ingestMode')!='push_rtmp_link' or len(candidates)!=1:
        raise ValueError('link_not_available')
    if not sys.stdout.isatty():raise ValueError('local_tty_required_to_display_secret')
    print('ONE-TIME CAMERA URL (sensitive; do not paste in chat or logs):')
    print(f"rtmp://{PUBLIC_HOST}:{source['ingressPort']}/{candidates[0]}")

def main(identity, show_link=False, rotate=False):
    local_root();checked_uuid(identity)
    if not sys.stdin.isatty():raise ValueError('interactive_local_terminal_required')
    if show_link and rotate:raise ValueError('conflicting_options')
    spec=validate(json.loads((ROOT/'inventory.json').read_text()))
    row=next(r for r in spec['installations'] if r['installationId']==identity)
    source=row['sources'][0]
    target=ROOT/identity/'relay.json'
    if show_link:
        if not target.is_file():raise ValueError('link_not_available')
        print_link(source,json.loads(target.read_text()))
        return
    if source.get('ingestMode')=='push_rtmp_link':
        if target.exists() and not rotate:raise ValueError('existing_link_requires_explicit_rotate')
        path='live/'+secrets.token_urlsafe(32)
        config=push_link_media_config(source,path,row['networkSlot'])
    elif source.get('ingestMode')=='push_rtmp':
        path=getpass.getpass('Native Mibo path, e.g. live/liveStream_... (hidden): ')
        config=push_media_config(source,path,row['networkSlot'])
    else:
        sources={s['sourceId']:pinned_url(getpass.getpass('Authorized source URL (hidden, VM-local only): '),s) for s in row['sources']}
        config=media_config(sources)
    if target.exists():atomic(target.with_suffix('.previous'),target.read_text())
    atomic(target,json.dumps(config,sort_keys=True)+'\n')
    print('Local relay configuration saved. Restart only this installation after verification.')
    if source.get('ingestMode')=='push_rtmp_link':
        print_link(source,config)
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--installation',required=True)
    parser.add_argument('--show-link',action='store_true');parser.add_argument('--rotate',action='store_true')
    args=parser.parse_args()
    try:main(args.installation,args.show_link,args.rotate)
    except (ValueError,OSError,KeyError,StopIteration):print('Source rejected; check authorization, public DNS and pinned manifest. No source was logged.',file=sys.stderr);sys.exit(1)
