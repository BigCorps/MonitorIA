#!/usr/bin/env python3
"""Reject unsigned/debug/unexpected certificates. No signing material is accepted by this verifier."""
import hashlib,json,os,pathlib,re,subprocess,sys
apk=pathlib.Path(sys.argv[1]).resolve()
channel=os.environ.get('MONITORIA_ANDROID_RELEASE_CHANNEL','pdv')
if channel not in ('pdv','conventional'):raise SystemExit('Unknown Android release channel')
expected_package='cam.monitoria.agent' if channel=='conventional' else 'cam.monitoria.agent.privatepilot'
expected=os.environ.get('EXPECTED_CERT_SHA256','').replace(':','').strip().lower()
if not re.fullmatch('[a-f0-9]{64}',expected):raise SystemExit('Persistent certificate fingerprint must be provisioned before release verification')
sdk=pathlib.Path(os.environ.get('ANDROID_HOME') or os.environ.get('ANDROID_SDK_ROOT') or '')
if not sdk.is_dir():raise SystemExit('Android SDK missing')
# The emulator action installs newer Build Tools independently. SDK37 changes
# apksigner's certificate labels, so never select an ambient 'latest' verifier.
# Signing and verification share the same reviewed, pinned SDK version.
tools=sdk/'build-tools/35.0.0'
if not all((tools/name).is_file() for name in ('apksigner','aapt')):raise SystemExit('Pinned Build Tools 35.0.0 missing; no fallback to another SDK')
def execute(*args):return subprocess.check_output([str(a) for a in args],text=True,stderr=subprocess.STDOUT)
certificate=execute(tools/'apksigner','verify','--verbose','--print-certs',apk)
match=re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)',certificate)
if not match or match.group(1).lower()!=expected:raise SystemExit('Unexpected release certificate')
if not re.search(r'^Number of signers: 1$',certificate,re.M):raise SystemExit('Exactly one release signer required')
# With minSdk 33 the default verifier selects v3; v2=false then means unused,
# not absent. Verify v2 cryptographically in its own API range as well.
if not re.search(r'Verified using v3(?:\.1)? scheme.*: true',certificate):raise SystemExit('APK runtime v3 signature required')
v2=execute(tools/'apksigner','verify','--verbose','--print-certs','--min-sdk-version','24','--max-sdk-version','27',apk)
v2_cert=re.search(r'Signer #1 certificate SHA-256 digest: ([a-fA-F0-9]+)',v2)
if not re.search(r'Verified using v2 scheme.*: true',v2) or not v2_cert or v2_cert.group(1).lower()!=expected or not re.search(r'^Number of signers: 1$',v2,re.M):raise SystemExit('APK v2 cryptographic signature required')
badging=execute(tools/'aapt','dump','badging',apk)
package=re.search(r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'",badging)
if not package or package.group(1)!=expected_package or 'application-debuggable' in badging:raise SystemExit('Wrong package or debuggable build')
report={'sourceCommit':execute('git','rev-parse','HEAD').strip(),'package':package.group(1),'versionCode':int(package.group(2)),'versionName':package.group(3),'certificateSha256':expected,'sha256':hashlib.sha256(apk.read_bytes()).hexdigest(),'bytes':apk.stat().st_size,'distribution':'private GitHub authenticated draft release only' if channel=='pdv' else 'conventional release candidate','physicalSK210Validated':False}
(apk.parent/'VERIFIED-RELEASE.json').write_text(json.dumps(report,indent=2)+'\n')
print(json.dumps(report,indent=2))
