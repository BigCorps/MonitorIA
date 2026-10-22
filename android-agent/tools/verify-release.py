#!/usr/bin/env python3
"""Reject unsigned/debug/unexpected certificates. No signing material is accepted by this verifier."""
import hashlib,json,os,pathlib,re,subprocess,sys
apk=pathlib.Path(sys.argv[1]).resolve()
expected=os.environ.get('EXPECTED_CERT_SHA256','').replace(':','').strip().lower()
if not re.fullmatch('[a-f0-9]{64}',expected):raise SystemExit('Persistent certificate fingerprint must be provisioned before release verification')
sdk=pathlib.Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or '')
if not sdk.is_dir():raise SystemExit('Android SDK missing')
builds=sorted((p for p in (sdk/'build-tools').iterdir() if re.fullmatch(r'\d+\.\d+\.\d+',p.name)),key=lambda p:tuple(map(int,p.name.split('.'))))
tools=builds[-1]
def execute(*args):return subprocess.check_output([str(a) for a in args],text=True,stderr=subprocess.STDOUT)
certificate=execute(tools/'apksigner','verify','--verbose','--print-certs',apk)
match=re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)',certificate)
if not match or match.group(1).lower()!=expected:raise SystemExit('Unexpected release certificate')
if not re.search(r'Verified using v2 scheme.*: true',certificate):raise SystemExit('APK v2 signature required')
badging=execute(tools/'aapt','dump','badging',apk)
package=re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",badging)
if not package or package.group(1)!='cam.monitoria.agent.privatepilot' or 'application-debuggable' in badging:raise SystemExit('Wrong package or debuggable build')
report={'sourceCommit':execute('git','rev-parse','HEAD').strip(),'package':package.group(1),'versionCode':int(package.group(2)),'versionName':package.group(3),'certificateSha256':expected,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),'bytes':apk.stat().st_size,'distribution':'private GitHub authenticated draft release only','physicalSK210Validated':False}
(apk.parent/'VERIFIED-RELEASE.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
