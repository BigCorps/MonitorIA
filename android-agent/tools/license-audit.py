#!/usr/bin/env python3
"""Inventory resolved release artifacts + original LICENSE/NOTICE texts, failing unknown licenses.
Never scans application/device secrets. Gradle cache is dependency input, not project source.
"""
from pathlib import Path
import hashlib,json,xml.etree.ElementTree as ET,zipfile
root=Path(__file__).resolve().parents[1]
cache=Path.home()/'.gradle/caches/modules-2/files-2.1'
out=root/'app/build/reports/licenses';out.mkdir(parents=True,exist_ok=True)
def pom_licenses(pom,depth=0):
    if depth>6:return []
    node=ET.parse(pom).getroot()
    # Published POMs may be namespaced or namespace-free (Bouncy Castle).
    for element in node.iter():element.tag=element.tag.split('}')[-1]
    result=[{'name':el.findtext('name',''),'url':el.findtext('url','')} for el in node.findall('licenses/license')]
    parent=node.find('parent')
    if not result and parent is not None:
        parts=[parent.findtext(k,'') for k in ('groupId','artifactId','version')]
        for inherited in (cache/parts[0]/parts[1]/parts[2]).glob('*/*.pom'):result += pom_licenses(inherited,depth+1)
    return result
rows=[];missing=[]
for line in (root/'app/build/reports/release-components.tsv').read_text().splitlines():
    group,name,version,filename=line.split('\t');artifact=Path(filename)
    poms=list((cache/group/name/version).glob('*/*.pom'));licenses=[]
    for pom in poms:licenses += pom_licenses(pom)
    if not licenses:missing.append(f'{group}:{name}:{version}')
    allowed=all(any(x in lic['name'].lower() for x in ['apache','mit','bsd','public domain','bouncy castle','eclipse public license','cddl','unicode']) for lic in licenses)
    if licenses and not allowed:missing.append(f'license review required {group}:{name}:{version} {licenses}')
    texts=[]
    with zipfile.ZipFile(artifact) as z:
        for member in z.namelist():
            if any(Path(member).name.upper().startswith(token) for token in ['LICENSE','NOTICE','COPYING']) and not member.endswith('/') and not member.endswith('.class'):
                content=z.read(member)
                if len(content)>150_000:continue
                dest=f'{group}.{name}.{version}.{len(texts)}.txt';(out/dest).write_bytes(content);texts.append(dest)
    rows.append({'module':f'{group}:{name}:{version}','sha256':hashlib.sha256(artifact.read_bytes()).hexdigest(),'licenses':licenses,'notices':texts})
(out/'inventory.json').write_text(json.dumps({'dependencies':rows,'unresolved_license_review':missing},indent=2)+'\n')
print(f'{len(rows)} release dependencies inventoried; {len(missing)} need license review')
if missing:
    print('\n'.join(missing));raise SystemExit(1)

if not missing:
    notices=['MonitorIA private Android Agent — third-party notices', 'Generated from pinned releaseRuntimeClasspath. Ed25519 RFC fixture is test-only.', (root/'licenses/Apache-2.0.txt').read_text(), (root/'licenses/bouncycastle-1.83-LICENSE.html').read_text()]
    for row in rows:
        notices += ['\n'+row['module'], 'SHA-256: '+row['sha256']]
        notices += [lic['name']+' — '+lic['url'] for lic in row['licenses']]
        notices += [(out/name).read_text(errors='replace') for name in row['notices']]
    dest=root/'app/src/main/assets/THIRD-PARTY-NOTICES.txt';dest.parent.mkdir(parents=True,exist_ok=True)
    dest.write_text('\n'.join(notices)+'\n')
