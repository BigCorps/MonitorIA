"""Local service bootstrap policy. Written once by the trusted provisioning
process under the same service account, never by an untrusted UI.
Remote enrollment/activation orchestration and ACL enforcement remain pending.
"""
from datetime import datetime
from control import Scope, exact, integer
from pilot_policy import activation
from windows_vault import scope_dict

def save_policy(vault, scope, branch, activated_at, base_url):
    if vault.identity()[0]!=scope:
        raise ValueError("policy_scope_mismatch")
    integer(branch,1,2147483647)
    start=activation(activated_at)
    if base_url not in ("https://monitoria.cam","https://www.monitoria.cam","https://vip.monitoria.cam"):
        raise ValueError("invalid_backend")
    vault._write("pilot.bin",dict(scope=scope_dict(scope),branch=branch,
        activatedAt=start.isoformat(),baseUrl=base_url),new=True)

def load_policy(vault):
    data=vault._read("pilot.bin")
    exact(data,("scope","branch","activatedAt","baseUrl"))
    if Scope.parse(data["scope"])!=vault.identity()[0]:
        raise ValueError("policy_scope_mismatch")
    branch=integer(data["branch"],1,2147483647)
    start=activation(datetime.fromisoformat(data["activatedAt"]))
    if data["baseUrl"] not in ("https://monitoria.cam","https://www.monitoria.cam","https://vip.monitoria.cam"):
        raise ValueError("invalid_backend")
    return branch,start,data["baseUrl"]
