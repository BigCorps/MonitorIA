#!/usr/bin/env python3
"""Private CI driver. Public runner may expose ONLY the explicit three-file APK package."""
import base64, hashlib, json, os, pathlib, re, shutil, subprocess, sys, tempfile, xml.etree.ElementTree as ET, zipfile
ROOT=pathlib.Path(__file__).resolve().parents[2]
APP=ROOT/'android-agent'
PACKAGE='cam.monitoria.agent.privatepilot'
SOURCE='BigCorps/MonitorIA'
DEST='BigCorps/MonitorIA-Downloads'
SECRETS=('MONITORIA_ANDROID_SIGNING_STORE_B64','MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_ALIAS','MONITORIA_ANDROID_KEY_PASSWORD')
MANIFEST_FIELDS=frozenset(('package','versionCode','versionName','certificateSha256','sha256','contractVersion','channel','sourceCommit','filename','workflowRun','workflowCommit','tests','physicalSK210Validated','changesProductionConfiguration'))
PUBLIC_FAILURES={
 'persistent certificate binding':'Configure the existing MONITORIA_ANDROID_CERT_SHA256 fingerprint; no replacement key is generated.',
 'signing continuity':'Existing Android certificate differs from the expected fingerprint. Reuse the original signing key.',
 'existing Android package needs authenticated baseline review':'Existing Android APK lacks a verified baseline manifest. Review its original package/certificate before building.',
 'existing preview: reuse, do not rebuild':'A preview for this source already exists. Reuse it instead of rebuilding.',
 'versionCode must advance after an existing APK':'The fixed source versionCode does not advance the existing Android package.',
 'source must be private':'Restore private source visibility before checkout/build.',
 'source identity':'The checkout does not match the fixed source SHA.',
 'release-sign':'Android signing failed. Check the existing keystore, alias and passwords; never substitute a new key.',
 'release-verify':'APK signature/package/certificate verification failed. No publication.',
 'keystore base64':'MONITORIA_ANDROID_SIGNING_STORE_B64 is not a valid encoding of the existing keystore.'
}
class GateError(Exception):pass

PUBLIC_GATES=frozenset(('unknown','source','jvm','android_permission','android_device','android_upgrade_seed','android_upgrade_verify','android_boot','node','postgres','licenses','ci_driver','bindings','sdk','unsigned','key_decode','zipalign','sign','verify','verify_tests','package','complete'))
PUBLIC_FACTS=frozenset(('observed','expected','passed','failed','skipped'))
def checkpoint(gate,**facts):
    if gate not in PUBLIC_GATES or not set(facts)<=PUBLIC_FACTS or not all(v is None or (type(v) is int and 0<=v<=1000000) for v in facts.values()):raise GateError('invalid public diagnostic')
    folder=os.environ.get('RUNNER_TEMP')
    if not folder:return
    target=pathlib.Path(folder)/'android-preview-status.json'
    # Contains only fixed gate IDs and bounded counts, never child output/error text.
    data={'gate':gate,'state':'running',**facts}
    with open(target,'w') as f:os.chmod(target,0o600);json.dump(data,f)
def failed_checkpoint():
    folder=os.environ.get('RUNNER_TEMP')
    if not folder:return
    target=pathlib.Path(folder)/'android-preview-status.json'
    try:
        data=json.loads(target.read_text())
        require(data.get('gate') in PUBLIC_GATES and set(data)<=PUBLIC_FACTS|{'gate','state'} and all(v is None or (type(v) is int and 0<=v<=1000000) for k,v in data.items() if k in PUBLIC_FACTS),'invalid public diagnostic')
    except Exception:data={'gate':'unknown'}
    data['state']='failed'
    with open(target,'w') as f:os.chmod(target,0o600);json.dump(data,f)
def status():
    data={'gate':'unknown','state':'unavailable'}
    try:
        path=pathlib.Path(os.environ['RUNNER_TEMP'])/'android-preview-status.json'
        if path.is_symlink() or path.stat().st_size>4096:raise ValueError()
        candidate=json.loads(path.read_text())
        if candidate.get('gate') not in PUBLIC_GATES or candidate.get('state') not in ('running','failed') or not set(candidate)<=PUBLIC_FACTS|{'gate','state'} or not all(v is None or (type(v) is int and 0<=v<=1000000) for k,v in candidate.items() if k in PUBLIC_FACTS):raise ValueError()
        data=candidate
    except Exception:pass
    print(json.dumps(data,sort_keys=True))

def observed_count(text,pattern):
    match=re.search(pattern,text,re.M)
    return min(int(match.group(1)),1000000) if match else None

def require(ok,reason):
    if not ok:raise GateError(reason)
def digest(path):
    with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def private_dir():
    p=pathlib.Path(os.environ['RUNNER_TEMP'])/'android-preview-private';require(not p.is_symlink(),'private diagnostics directory');p.mkdir(mode=0o700,exist_ok=True);p.chmod(0o700);return p
def out_dir():return pathlib.Path(os.environ['RUNNER_TEMP'])/'android-preview-out'
def run(stage,args,cwd=ROOT,env=None):
    env=(env or os.environ).copy()
    for name in ('GITHUB_ENV','GITHUB_OUTPUT','GITHUB_PATH','GITHUB_STEP_SUMMARY','ACTIONS_STEP_DEBUG','ACTIONS_RUNNER_DEBUG'):env.pop(name,None)
    with open(private_dir()/(stage+'.log'),'wb') as log:
        result=subprocess.run(args,cwd=cwd,env=env,stdout=log,stderr=subprocess.STDOUT)
    require(result.returncode==0,stage)
def api(repo,path='',token=None,method='GET',body=None):
    require(repo in (SOURCE,DEST),'repository allowlist')
    env=os.environ.copy()
    for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN'):env.pop(name,None)
    env['GH_TOKEN']=token or os.environ['PUBLIC_TOKEN']
    args=['gh','api','repos/'+repo+('/'+path if path else ''),'--method',method]
    if body is not None:args+=['--input','-']
    result=subprocess.run(args,input=json.dumps(body).encode() if body is not None else None,env=env,capture_output=True)
    require(result.returncode==0,'GitHub operation; no retry')
    return json.loads(result.stdout)
def head():
    sha=os.environ.get('MONITORIA_SOURCE_SHA','')
    require(re.fullmatch('[a-f0-9]{40}',sha) is not None,'source SHA')
    result=subprocess.run(['git','rev-parse','HEAD'],cwd=ROOT,capture_output=True,text=True)
    require(result.returncode==0 and result.stdout.strip()==sha,'source identity')
    return sha
def cert():
    value=os.environ.get('EXPECTED_CERT_SHA256','').replace(':','').strip().lower()
    require(re.fullmatch('[a-f0-9]{64}',value) is not None,'persistent certificate binding')
    return value
def baseline(releases,expected_cert,planned_version,source_sha,fetch_manifest):
    for release in releases:
        apks=[a for a in release.get('assets',[]) if a['name'].lower().endswith('.apk')]
        if not apks:continue
        manifests=[a for a in release['assets'] if a['name']=='android-preview-manifest.json']
        require(len(apks)==1 and len(manifests)==1,'existing Android package needs authenticated baseline review')
        m=fetch_manifest(manifests[0])
        require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE,'baseline package')
        require(m.get('certificateSha256')==expected_cert,'signing continuity')
        require(apks[0].get('digest')=='sha256:'+str(m.get('sha256','')),'baseline digest')
        require(m.get('sourceCommit')!=source_sha,'existing preview: reuse, do not rebuild')
        require(type(m.get('versionCode')) is int and 0<m['versionCode']<planned_version,'versionCode must advance after an existing APK')
def public_env():
    env=os.environ.copy()
    for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN'):env.pop(name,None)
    env['GH_TOKEN']=os.environ['PUBLIC_TOKEN']
    return env

def fetch_asset(asset,folder,repo=DEST):
    require(isinstance(asset.get('id'),int) and 0<asset.get('size',0)<=64*1024*1024,'asset size')
    name=asset['name'];require(pathlib.Path(name).name==name and not name.startswith('.'),'asset name')
    env=public_env()
    path=folder/name
    with open(path,'xb') as output,open(private_dir()/'download.log','ab') as log:
        result=subprocess.run(['gh','api',f'repos/{repo}/releases/assets/{asset["id"]}','-H','Accept: application/octet-stream'],env=env,stdout=output,stderr=log)
    require(result.returncode==0 and path.stat().st_size==asset['size'] and asset.get('digest')=='sha256:'+digest(path),'asset roundtrip')
    return path

def preflight():
    checkpoint('source')
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must be private')
    require(api(DEST).get('private') is False,'expected public Downloads destination')
    releases=api(DEST,'releases?per_page=100')
    require(len(releases)<100,'release history must be fully inventoried')
    def manifest(asset):
        require(asset.get('size',0)<64*1024,'baseline manifest size')
        folder=pathlib.Path(tempfile.mkdtemp(prefix='baseline-',dir=private_dir()))
        return json.loads(fetch_asset(asset,folder).read_text())
    baseline(releases,cert(),int(os.environ['EXPECTED_VERSION_CODE']),sha,manifest)
    checkpoint('ci_driver',expected=41)
    run('preview-driver-tests',['python3','android-agent/tools/test-downloads-preview.py'])

def validate():
    head()
    run('dependencies',['npm','ci'])
    run('node-interop',['node','--import','tsx','--test','--test-reporter=tap','test/android-private-agent.test.ts','test/android-private-agent-http.test.ts','test/android-pdv-temporal.test.ts'])
    run('android-gates',['bash','gradlew','--no-daemon',':app:assembleDebug',':app:assembleDebugAndroidTest',':app:assembleRelease',':app:lintDebug',':app:testDebugUnitTest',':app:licenseInventory'],APP)
    run('licenses',['python3','tools/license-audit.py'],APP)
    run('postgres',['python3','android-agent/tools/test-postgres.py'])
    run('postgres-pdv',['python3','android-agent/tools/test-pdv-postgres.py'])
def instrumented():
    head();run('instrumented',['timeout','480','bash','android-agent/tools/instrumented.sh'])
def summary():
    checkpoint('jvm',expected=43)
    suites=list((APP/'app/build/test-results/testDebugUnitTest').glob('TEST-*.xml'));require(bool(suites),'JVM reports')
    total=0
    for path in suites:
        r=ET.parse(path).getroot();require(all(int(r.get(k,'0'))==0 for k in ('failures','errors','skipped')),'JVM failures');total+=int(r.get('tests','0'))
    checkpoint('jvm',observed=total,expected=43)
    require(total==43,'JVM count')
    device=0
    for name,count in [('permission-denied',1),('device',24),('remote-support',1),('upgrade-seed',1),('upgrade-verify',1),('boot',1)]:
        gate={'permission-denied':'android_permission','device':'android_device','remote-support':'android_device','upgrade-seed':'android_upgrade_seed','upgrade-verify':'android_upgrade_verify','boot':'android_boot'}[name]
        checkpoint(gate,expected=count)
        text=(APP/f'app/build/reports/instrumented/{name}.txt').read_text()
        checkpoint(gate,observed=observed_count(text,r'OK \((\d+) tests?\)'),expected=count)
        require(re.search(rf'OK \({count} tests?\)',text) and not re.search(r'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed|shortMsg=',text),'instrumentation report')
        device+=count
    checkpoint('node',expected=22)
    node=(private_dir()/'node-interop.log').read_text()
    checkpoint('node',observed=observed_count(node,r'^# tests (\d+)def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
),expected=22,passed=observed_count(node,r'^# pass (\d+)def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
),failed=observed_count(node,r'^# fail (\d+)def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
),skipped=observed_count(node,r'^# skipped (\d+)def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
))
    require(re.search(r'^# tests 22def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,node,re.M) and re.search(r'^# pass 22def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,node,re.M) and re.search(r'^# fail 0def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,node,re.M) and re.search(r'^# skipped 0def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,node,re.M),'Node interop report')
    checkpoint('postgres',expected=41)
    pg=(private_dir()/'postgres.log').read_text()
    checkpoint('postgres',observed=observed_count(pg,r'Ran (\d+) tests'),expected=24)
    require(re.search(r'Ran 24 tests',pg) and re.search(r'^OKdef check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,pg,re.M) and 'skipped=' not in pg,'PostgreSQL report')
    pg_pdv=(private_dir()/'postgres-pdv.log').read_text()
    require(re.search(r'Ran 17 tests',pg_pdv) and re.search(r'^OKdef check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,pg_pdv,re.M) and 'skipped=' not in pg_pdv,'PostgreSQL temporal report')
    checkpoint('postgres',observed=41,expected=41)
    checkpoint('licenses',expected=21)
    licenses=(private_dir()/'licenses.log').read_text()
    checkpoint('licenses',observed=observed_count(licenses,r'(\d+) release dependencies inventoried'),expected=21,failed=observed_count(licenses,r'; (\d+) need license review'))
    require('21 release dependencies inventoried; 0 need license review' in licenses,'license report')
    checkpoint('ci_driver',expected=41)
    driver=(private_dir()/'preview-driver-tests.log').read_text()
    checkpoint('ci_driver',observed=observed_count(driver,r'Ran (\d+) tests'),expected=41)
    require(re.search(r'Ran 41 tests',driver) and re.search(r'^OKdef check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
,driver,re.M) and 'skipped=' not in driver,'CI driver report')
    return {'ciDriverUnit':41,'jvm':total,'nodeInteropAndAuth':22,'postgres17_6Synthetic':41,'android13Synthetic':device,'releaseLicenses':21}
def check_apk_contents(apk):
    with zipfile.ZipFile(apk) as z:
        for name in z.namelist():
            lower=name.lower()
            require(not lower.endswith(('.kt','.java','.ts','.tsx','.py','.js','.mjs','.cjs','.c','.cpp','.h','.sh','.map','.jks','.p12','.keystore','.log')) and not any(x in lower for x in ('.env','local.properties','node-pop-v1','androidtest/')),'unexpected source/config/secret/test file in APK')
def package(apk,report,tests):
    sha=head();require(report.get('sourceCommit')==sha and report.get('package')==PACKAGE,'verified APK identity')
    require(report.get('certificateSha256')==cert() and report.get('sha256')==digest(apk),'verified APK certificate/hash')
    require(report.get('versionCode')==int(os.environ['EXPECTED_VERSION_CODE']),'versionCode')
    version=report.get('versionName','');require(re.fullmatch('[A-Za-z0-9._-]{1,48}',version),'version name')
    check_apk_contents(apk);folder=out_dir();folder.mkdir(mode=0o700,exist_ok=False)
    name=f'MonitorIA-Android-Preview-{version}-{sha[:12]}.apk';shutil.copyfile(apk,folder/name)
    manifest={k:report[k] for k in ('package','versionCode','versionName','certificateSha256','sha256')}
    manifest.update(contractVersion=1,channel='android-sk210-preview',sourceCommit=sha,filename=name,workflowRun=os.environ['GITHUB_RUN_ID'],workflowCommit=os.environ['GITHUB_SHA'],tests=tests,physicalSK210Validated=False,changesProductionConfiguration=False)
    (folder/'android-preview-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    sums=''.join(f'{digest(p)}  {p.name}\n' for p in sorted(folder.iterdir()))
    (folder/'SHA256SUMS.txt').write_text(sums)
    return manifest

def sign():
    checkpoint('source');head();tests=summary();checkpoint('bindings');cert();require(all(os.environ.get(k) for k in SECRETS),'persistent signing bindings')
    checkpoint('sdk')
    tools=pathlib.Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT','')))/'build-tools/35.0.0'
    require((tools/'apksigner').is_file() and (tools/'zipalign').is_file(),'pinned Android signing tools')
    checkpoint('unsigned')
    unsigned=APP/'app/build/outputs/apk/release/app-release-unsigned.apk'
    require(unsigned.is_file(),'unsigned release from validated build')
    key=private_dir()/'persistent-signing.p12'
    try:
        checkpoint('key_decode')
        try:encoded=base64.b64decode(os.environ[SECRETS[0]],validate=True)
        except Exception:raise GateError('keystore base64') from None
        with open(key,'xb') as f:os.chmod(key,0o600);f.write(encoded)
        # Dependency/build scripts never receive signing material. Only the pinned SDK signer does.
        clean=os.environ.copy()
        for name in (*SECRETS,'SOURCE_TOKEN','PUBLIC_TOKEN','GH_TOKEN'):clean.pop(name,None)
        aligned=private_dir()/'aligned.apk'
        checkpoint('zipalign')
        run('release-align',[str(tools/'zipalign'),'-f','-P','16','4',str(unsigned),str(aligned)],env=clean)
        signer=clean.copy()
        for name in ('MONITORIA_ANDROID_STORE_PASSWORD','MONITORIA_ANDROID_KEY_PASSWORD'):signer[name]=os.environ[name]
        apk=APP/'app/build/outputs/apk/release/app-release.apk'
        checkpoint('sign')
        run('release-sign',[str(tools/'apksigner'),'sign','--ks',str(key),'--ks-key-alias',os.environ['MONITORIA_ANDROID_KEY_ALIAS'],'--ks-pass','env:MONITORIA_ANDROID_STORE_PASSWORD','--key-pass','env:MONITORIA_ANDROID_KEY_PASSWORD','--v1-signing-enabled','false','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',str(apk),str(aligned)],env=signer)
        checkpoint('verify')
        run('release-verify',['python3','tools/verify-release.py',str(apk)],APP,clean)
        checkpoint('verify_tests')
        run('release-verifier-tests',['python3','tools/test-verify-release.py',str(apk)],APP,clean)
        checkpoint('package')
        package(apk,json.loads((apk.parent/'VERIFIED-RELEASE.json').read_text()),tests)
        checkpoint('complete')
    finally:key.unlink(missing_ok=True)
def inventory(folder,manifest):
    require(set(manifest)==MANIFEST_FIELDS,'manifest field allowlist')
    names={manifest['filename'],'android-preview-manifest.json','SHA256SUMS.txt'}
    require({p.name for p in folder.iterdir()}==names and all(p.is_file() and not p.is_symlink() for p in folder.iterdir()),'three-file asset allowlist')
    require(digest(folder/manifest['filename'])==manifest['sha256'],'APK hash before publication')
    sums=''.join(f'{digest(folder/n)}  {n}\n' for n in sorted(names-{'SHA256SUMS.txt'}))
    require((folder/'SHA256SUMS.txt').read_text()==sums,'checksums')
    return names

def publish():
    sha=head();require(os.environ.get('GITHUB_REPOSITORY')==DEST and os.environ.get('GITHUB_EVENT_NAME')=='workflow_dispatch' and os.environ.get('GITHUB_REF')=='refs/heads/main','manual destination only')
    require(api(SOURCE,token=os.environ['SOURCE_TOKEN']).get('private') is True,'source must remain private')
    require(api(DEST).get('private') is False,'public Downloads destination')
    folder=out_dir();m=json.loads((folder/'android-preview-manifest.json').read_text());names=inventory(folder,m)
    require(m['sourceCommit']==sha and m['certificateSha256']==cert(),'publication identity')
    require(m.get('contractVersion')==1 and m.get('channel')=='android-sk210-preview' and m.get('package')==PACKAGE and m.get('physicalSK210Validated') is False and m.get('changesProductionConfiguration') is False and m.get('tests')==summary(),'publication contract/tests')
    verify_folder=pathlib.Path(tempfile.mkdtemp(prefix='verify-',dir=private_dir()))
    verify_apk=verify_folder/m['filename'];shutil.copyfile(folder/m['filename'],verify_apk)
    run('publish-signature-verify',['python3','tools/verify-release.py',str(verify_apk)],APP)
    verified=json.loads((verify_folder/'VERIFIED-RELEASE.json').read_text())
    require(all(verified.get(k)==m.get(k) for k in ('sourceCommit','package','versionCode','versionName','certificateSha256','sha256')),'publication signature identity')

    tag=f'android-preview-{sha[:12]}-{os.environ["GITHUB_RUN_ID"]}'
    releases=api(DEST,'releases?per_page=100');require(len(releases)<100 and not any(r['tag_name']==tag for r in releases),'existing tag: no overwrite/rebuild')
    latest=api(DEST,'releases/latest')['tag_name']
    # Create the public tag explicitly: never let an existing tag override target_commitish.
    api(DEST,'git/refs',method='POST',body={'ref':'refs/tags/'+tag,'sha':os.environ['GITHUB_SHA']})
    require(api(DEST,'git/ref/tags/'+tag)['object']['sha']==os.environ['GITHUB_SHA'],'public tag identity')
    release=api(DEST,'releases',method='POST',body={'tag_name':tag,'target_commitish':os.environ['GITHUB_SHA'],'name':f'MonitorIA Android SK210 — prévia {m["versionName"]}','draft':True,'prerelease':True,'make_latest':'false','body':f'Prévia Android separada para piloto acompanhado. Fonte: {sha}. Pacote: {PACKAGE}. Homologação física SK210/PDV pendente; não ativa backend. Baixe APK, manifesto e checksums. Não desinstale para atualizar enquanto houver fila. Não altera Windows/Linux, Store ou versão padrão.'})
    for name in sorted(names):run('upload-'+name,['gh','release','upload',tag,str(folder/name),'--repo',DEST],env=public_env())
    saved=api(DEST,f'releases/{release["id"]}');require(saved.get('draft') is True and saved.get('prerelease') is True and {a['name'] for a in saved['assets']}==names,'draft/asset allowlist')
    roundtrip=pathlib.Path(tempfile.mkdtemp(prefix='roundtrip-',dir=private_dir()))
    for asset in saved['assets']:
        downloaded=fetch_asset(asset,roundtrip)
        require(digest(downloaded)==digest(folder/asset['name']),'published bytes')
    api(DEST,f'releases/{release["id"]}',method='PATCH',body={'draft':False,'prerelease':True,'make_latest':'false'})
    require(api(DEST,'releases/latest')['tag_name']==latest,'default release changed unexpectedly')
    final=api(DEST,f'releases/{release["id"]}')
    require(final.get('draft') is False and final.get('prerelease') is True and {a['name'] for a in final['assets']}==names,'final published assets')
    result={'preview':final['html_url'],'downloads':{a['name']:a['browser_download_url'] for a in final['assets']},'sourceCommit':sha,'package':PACKAGE,'version':m['versionName'],'sha256':m['sha256'],'certificateSha256':m['certificateSha256'],'tests':m['tests'],'physicalSK210Validated':False}
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview\n```json\n'+json.dumps(result,indent=2)+'\n```\n')
    print(json.dumps(result,indent=2))

def main(argv):
    try:
        require(len(argv)==1 and argv[0] in ('preflight','validate','instrumented','sign','publish','status'),'mode')
        globals()[argv[0]]()
    except Exception as error:
        try:failed_checkpoint()
        except Exception:pass
        reason=PUBLIC_FAILURES.get(str(error),'Android preview gate failed. No automatic retry, key generation or overwrite. Private diagnostics were not published.') if isinstance(error,GateError) else 'Android preview gate failed; private diagnostic details were not published.'
        print(reason,file=sys.stderr)
        if os.environ.get('GITHUB_STEP_SUMMARY'):
            with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:f.write('## Android preview stopped\n'+reason+'\n')
        return 1
    return 0
if __name__=='__main__':sys.exit(main(sys.argv[1:]))
