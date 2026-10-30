#!/usr/bin/env python3
"""Check GitHub release server-side digests and exact downloaded bytes."""
import hashlib,json,pathlib,subprocess,sys
root,repo,*tags=sys.argv[1:]
names={"MonitorIA-Setup.exe","MonitorIA-Store-Setup.exe","monitoria-agent-linux-x64.tar.gz","monitoria-agent-linux-arm64.tar.gz"}
assets={}
for tag in tags:
  obj=json.loads(subprocess.check_output(["gh","api",f"repos/{repo}/releases/tags/{tag}"],text=True))
  if obj["tag_name"]!=tag or obj["draft"]:raise RuntimeError("Invalid tag/release")
  for a in obj["assets"]:
    if a["name"] in names:
      digest=a.get("digest","")
      if a["name"] in assets or not digest.startswith("sha256:"):raise RuntimeError("Duplicate/no digest")
      assets[a["name"]]=digest[7:]
if set(assets)!=names:raise RuntimeError("Missing asset: "+str(names-set(assets)))
for name in sorted(names):
  h=hashlib.sha256()
  with open(pathlib.Path(root,name),"rb") as f:
    for chunk in iter(lambda:f.read(1048576),b""):h.update(chunk)
  if h.hexdigest()!=assets[name]:raise RuntimeError("GitHub SHA mismatch for "+name)
  print("Verified",name,h.hexdigest())
