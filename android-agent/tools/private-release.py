#!/usr/bin/env python3
"""Publish verified APKs only to an authenticated PRIVATE draft release; never overwrite assets."""
import hashlib,json,os,pathlib,re,subprocess,sys,urllib.parse

def api(path,method='GET',data=None):
    args=['gh','api',path,'--method',method]
    if data is not None:args+=['--input','-']
    return json.loads(subprocess.check_output(args,input=json.dumps(data).encode() if data is not None else None))

def publish(apk):
    apk=pathlib.Path(apk).resolve();report_path=apk.parent/'VERIFIED-RELEASE.json'
    report=json.loads(report_path.read_text());sha=report['sourceCommit']
    if not re.fullmatch('[a-f0-9]{40}',sha):raise ValueError('Invalid source SHA')
    head=subprocess.check_output(['git','rev-parse','HEAD'],text=True).strip()
    if head!=sha or report.get('package')!='cam.monitoria.agent.privatepilot' or report.get('sha256')!=hashlib.sha256(apk.read_bytes()).hexdigest():raise ValueError('Verified release does not match source or APK')
    if not re.fullmatch('[a-f0-9]{64}',report.get('certificateSha256','')):raise ValueError('Missing verified certificate')
    repo=os.environ['GH_REPO']
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+',repo):raise ValueError('Invalid repository')
    if api(f'repos/{repo}').get('private') is not True:raise ValueError('Private repository required')
    tag=f'android-private-{int(report["versionCode"])}-{sha}'
    refs=api(f'repos/{repo}/git/matching-refs/tags/{tag}')
    ref=next((x for x in refs if x['ref']=='refs/tags/'+tag),None)
    if ref is None:
        ref=api(f'repos/{repo}/git/refs','POST',{'ref':'refs/tags/'+tag,'sha':sha})
    obj=ref['object']
    for _ in range(5):
        if obj['type']=='commit':break
        if obj['type']!='tag':raise ValueError('Unsupported tag target')
        obj=api(f'repos/{repo}/git/tags/{obj["sha"]}')['object']
    if obj['type']!='commit' or obj['sha']!=sha:raise ValueError('Tag does not resolve to verified source commit')
    # Fetch exact tag; distinguish a missing release from permissions/network errors.
    releases=api(f'repos/{repo}/releases?per_page=100')
    existing=next((x for x in releases if x['tag_name']==tag),None)
    if existing and (not existing['draft'] or existing['target_commitish']!=sha):raise ValueError('Existing release identity/draft mismatch')
    release=existing or api(f'repos/{repo}/releases','POST',{'tag_name':tag,'target_commitish':sha,'name':f'MonitorIA Android private {report["versionName"]} ({sha[:12]})','draft':True,'prerelease':True,'body':'Private accompanied pilot. Not physically validated on SK210/PDV. No production activation. Source: '+sha})
    urls=[]
    for path in (apk,report_path):
        assets=api(f'repos/{repo}/releases/{release["id"]}/assets')
        asset=next((x for x in assets if x['name']==path.name),None)
        if asset is None:
            # gh refuses duplicate names by default. Never use --clobber.
            subprocess.run(['gh','release','upload',tag,str(path),'--repo',repo],check=True,stdout=subprocess.DEVNULL)
            assets=api(f'repos/{repo}/releases/{release["id"]}/assets')
            asset=next(x for x in assets if x['name']==path.name)
        downloaded=subprocess.check_output(['gh','api',f'repos/{repo}/releases/assets/{asset["id"]}','-H','Accept: application/octet-stream'])
        if hashlib.sha256(downloaded).digest()!=hashlib.sha256(path.read_bytes()).digest():raise ValueError('Uploaded asset hash mismatch; manual investigation required, no overwrite')
        url=asset['browser_download_url'];parsed=urllib.parse.urlparse(url)
        if parsed.scheme!='https' or parsed.netloc!='github.com' or not parsed.path.startswith('/'+repo+'/releases/download/'):raise ValueError('Unexpected download origin')
        urls.append(url)
    result={'release':release['html_url'],'downloads':urls,'sha256':report['sha256'],'certificateSha256':report['certificateSha256'],'sourceCommit':sha,'private':True,'draft':True}
    print(json.dumps(result,indent=2))
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as out:out.write('## Private APK (authenticated access)\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    return result

if __name__=='__main__':publish(sys.argv[1])
